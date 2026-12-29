import { Readable, Writable } from "node:stream";
import type { ConnectionOptions } from "node:tls";
import { Client, FTPError } from "basic-ftp";
import type { Logger } from "./logger";

export interface RemoteSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  secure: boolean | "implicit";
  secureOptions: ConnectionOptions | undefined;
  serverDir: string;
  /** Create `serverDir` when it does not exist. Off for dry runs. */
  createServerDir: boolean;
  timeoutMs: number;
  retries: number;
}

const RETRYABLE_SOCKET_CODES = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
]);

// Connection losses that basic-ftp reports as plain errors, without an error code.
const RETRYABLE_MESSAGE =
  /timeout|client is closed|socket hang up|FIN packet unexpectedly|ECONNRESET|EPIPE/i;

/** 5xx replies are the server saying "no": retrying will not help. */
export function isPermanentFtpError(error: unknown): error is FTPError {
  return error instanceof FTPError && error.code >= 500;
}

/**
 * Worth a reconnect-and-retry: 4xx replies (transient by definition) and dropped or stalled
 * connections. Certificate errors, authentication failures and local file errors are not.
 */
export function isRetryable(error: unknown): boolean {
  if (error instanceof FTPError) return error.code >= 400 && error.code < 500;
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  if (typeof code === "string") return RETRYABLE_SOCKET_CODES.has(code);
  return RETRYABLE_MESSAGE.test(error.message);
}

const isRootDir = (dir: string): boolean => dir === "" || dir === "." || dir === "./";

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One FTP session rooted at `serverDir`. Every operation takes a path relative to that directory
 * and transparently reconnects and retries when the connection drops.
 */
export class Remote {
  private client: Client | null = null;
  private baseDir = "/";
  /** Dry run only: `serverDir` does not exist yet, so the server holds nothing for us. */
  serverDirMissing = false;

  constructor(
    private readonly settings: RemoteSettings,
    private readonly log: Logger,
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep,
    private readonly createClient: (timeoutMs: number) => Client = (timeoutMs) =>
      new Client(timeoutMs),
  ) {}

  async connect(): Promise<void> {
    await this.run("Connecting", async () => undefined);
  }

  close(): void {
    this.client?.close();
    this.client = null;
  }

  private async open(): Promise<Client> {
    const { settings } = this;
    const client = this.createClient(settings.timeoutMs);
    client.ftp.verbose = true;
    client.ftp.log = (message) => this.log.debug(message);
    try {
      await client.access({
        host: settings.host,
        port: settings.port,
        user: settings.user,
        password: settings.password,
        secure: settings.secure,
        // basic-ftp mutates the object it is given: hand it a copy.
        secureOptions: settings.secureOptions ? { ...settings.secureOptions } : undefined,
      });
      if (!isRootDir(settings.serverDir)) {
        if (settings.createServerDir) {
          await client.ensureDir(settings.serverDir);
        } else {
          try {
            await client.cd(settings.serverDir);
          } catch (error) {
            if (!isPermanentFtpError(error)) throw error;
            this.serverDirMissing = true;
          }
        }
      }
      this.baseDir = await client.pwd();
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  private async run<T>(description: string, operation: (client: Client) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        if (this.client === null || this.client.closed) this.client = await this.open();
        return await operation(this.client);
      } catch (error) {
        if (!isRetryable(error) || attempt >= this.settings.retries) throw error;
        const delayMs = Math.min(1000 * 2 ** attempt, 15_000);
        const reason = error instanceof Error ? error.message : String(error);
        this.log.warning(
          `${description} failed (${reason}). Reconnecting and retrying in ${delayMs / 1000}s (${attempt + 1}/${this.settings.retries}).`,
        );
        this.close();
        await this.sleep(delayMs);
      }
    }
  }

  private absolute(path: string): string {
    return `${this.baseDir.endsWith("/") ? this.baseDir : `${this.baseDir}/`}${path}`;
  }

  /**
   * Size of a remote file, or `null` if it does not exist. Uses the control connection only:
   * asking for a missing file over a data connection makes some servers reset the session.
   */
  private async sizeOf(client: Client, path: string): Promise<number | null> {
    try {
      return await client.size(path);
    } catch (error) {
      if (!(error instanceof FTPError)) throw error;
      if (error.code === 550) return null;
      if (error.code !== 500 && error.code !== 502 && error.code !== 504) throw error;
    }
    // The server does not implement SIZE: look the file up in its directory listing.
    const slash = path.lastIndexOf("/");
    const directory = slash === -1 ? "" : path.slice(0, slash);
    const name = path.slice(slash + 1);
    try {
      // Listing by path is unreliable when the path contains spaces: enter the directory.
      if (directory !== "") await client.cd(this.absolute(directory));
      const entries = await client.list();
      const entry = entries.find((candidate) => candidate.name === name && candidate.isFile);
      return entry ? entry.size : null;
    } catch (error) {
      if (isPermanentFtpError(error)) return null;
      throw error;
    } finally {
      if (directory !== "") await client.cd(this.baseDir);
    }
  }

  async fileSize(path: string): Promise<number | null> {
    if (this.serverDirMissing) return null;
    return this.run(`Checking "${path}"`, (client) => this.sizeOf(client, path));
  }

  /** Downloads a small file into memory. Returns `null` if it does not exist. */
  async readFile(path: string, maxBytes: number): Promise<Buffer | null> {
    if (this.serverDirMissing) return null;
    return this.run(`Reading "${path}"`, async (client) => {
      const size = await this.sizeOf(client, path);
      if (size === null) return null;
      if (size > maxBytes) {
        throw new Error(`Remote file "${path}" is unexpectedly large (${size} bytes).`);
      }
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          chunks.push(chunk);
          callback();
        },
      });
      try {
        await client.downloadTo(sink, path);
      } catch (error) {
        if (error instanceof FTPError && error.code === 550) return null;
        throw error;
      }
      return Buffer.concat(chunks);
    });
  }

  /** Writes a small file through a temporary name, so readers never see a partial file. */
  async writeFile(path: string, content: Buffer): Promise<void> {
    const temporary = `${path}.tmp`;
    await this.run(`Writing "${path}"`, async (client) => {
      await client.uploadFrom(Readable.from([content]), temporary);
      try {
        await client.rename(temporary, path);
      } catch (error) {
        if (!isPermanentFtpError(error)) throw error;
        // Some servers refuse to rename onto an existing file.
        await client.remove(path, true);
        await client.rename(temporary, path);
      }
    });
  }

  /** Creates one directory level. Its parent must already exist. */
  async makeDirectory(path: string): Promise<"created" | "exists"> {
    return this.run(`Creating directory "${path}"`, async (client) => {
      try {
        await client.send(`MKD ${await client.protectWhitespace(path)}`);
        return "created";
      } catch (error) {
        if (!isPermanentFtpError(error)) throw error;
        // FTP has no "already exists" reply code: find out by entering the directory.
        try {
          await client.cd(this.absolute(path));
        } catch {
          throw error;
        } finally {
          await client.cd(this.baseDir);
        }
        return "exists";
      }
    });
  }

  async upload(localPath: string, path: string): Promise<void> {
    await this.run(`Uploading "${path}"`, async (client) => {
      await client.uploadFrom(localPath, path);
    });
  }

  /** Deletes a file. A file that is already gone is not an error. */
  async remove(path: string): Promise<"deleted" | "missing"> {
    return this.run(`Deleting "${path}"`, async (client) => {
      try {
        await client.remove(path);
        return "deleted";
      } catch (error) {
        if (!isPermanentFtpError(error)) throw error;
        if ((await this.sizeOf(client, path)) === null) return "missing";
        throw error;
      }
    });
  }

  /** Removes a directory only if it is empty; anything left inside is not ours to delete. */
  async removeDirectoryIfEmpty(path: string): Promise<boolean> {
    return this.run(`Removing directory "${path}"`, async (client) => {
      try {
        await client.removeEmptyDir(path);
        return true;
      } catch (error) {
        if (isPermanentFtpError(error)) return false;
        throw error;
      }
    });
  }
}
