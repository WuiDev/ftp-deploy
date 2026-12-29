import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { Client, type FileInfo } from "basic-ftp";
import { type DeployResult, deploy } from "../../src/deploy";
import { DEFAULT_EXCLUDE, DEFAULT_STATE_FILE, type Inputs } from "../../src/inputs";
import type { Logger } from "../../src/logger";

// The server started by scripts/ftp-test-server.sh. Override with FTP_TEST_* to use another one.
export const server = {
  host: process.env.FTP_TEST_HOST ?? "localhost",
  port: Number(process.env.FTP_TEST_PORT ?? 2121),
  user: process.env.FTP_TEST_USER ?? "deploy",
  password: process.env.FTP_TEST_PASSWORD ?? "deploy-password",
  caFile: resolve(process.env.FTP_TEST_CA ?? ".tmp/ftp-server/cert.pem"),
};

export const serverCa = (): string => readFileSync(server.caFile, "utf8");

export const serverAvailable = existsSync(server.caFile);

const temporaryDirectories: string[] = [];

/** Creates a local folder holding the given files (path -> content). */
export async function localFolder(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ftp-deploy-it-"));
  temporaryDirectories.push(root);
  await writeLocal(root, files);
  return root;
}

export async function writeLocal(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

export async function removeLocal(root: string, ...paths: string[]): Promise<void> {
  for (const path of paths) await rm(join(root, path), { recursive: true, force: true });
}

export async function cleanupLocalFolders(): Promise<void> {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
}

/** A fresh, unique destination folder on the server. */
export const uniqueServerDir = (): string => `it-${randomBytes(6).toString("hex")}/`;

export function inputsFor(
  localDir: string,
  serverDir: string,
  extra: Partial<Inputs> = {},
): Inputs {
  return {
    server: server.host,
    port: server.port,
    username: server.user,
    password: server.password,
    protocol: "ftps",
    localDir,
    serverDir,
    exclude: DEFAULT_EXCLUDE,
    deleteRemoved: true,
    dryRun: false,
    force: false,
    stateFile: DEFAULT_STATE_FILE,
    stateKey: undefined,
    tlsVerify: true,
    tlsServername: undefined,
    tlsCa: serverCa(),
    timeoutSeconds: 15,
    retries: 1,
    ...extra,
  };
}

export interface Run {
  result: DeployResult;
  log: string[];
  warnings: string[];
}

export async function run(inputs: Inputs): Promise<Run> {
  const log: string[] = [];
  const warnings: string[] = [];
  const logger: Logger = {
    info: (message) => log.push(message),
    warning: (message) => warnings.push(message),
    debug: () => undefined,
  };
  return { result: await deploy(inputs, logger), log, warnings };
}

/** Independent FTP client, used to prepare the server and to check what the action did. */
async function withClient<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client(15_000);
  try {
    await client.access({
      host: server.host,
      port: server.port,
      user: server.user,
      password: server.password,
      secure: true,
      secureOptions: { ca: [serverCa()] },
    });
    return await work(client);
  } finally {
    client.close();
  }
}

async function download(client: Client, path: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  await client.downloadTo(sink, path);
  return Buffer.concat(chunks);
}

/** Everything under a server folder: file path -> content, directories as "path/" -> null. */
export async function remoteTree(serverDir: string): Promise<Record<string, string | null>> {
  return withClient(async (client) => {
    const tree: Record<string, string | null> = {};
    const root = `/${serverDir.replace(/\/+$/, "")}`;
    async function walk(directory: string, prefix: string): Promise<void> {
      // Listing by path is unreliable when the path contains spaces: enter the directory.
      await client.cd(directory);
      const entries: FileInfo[] = await client.list();
      for (const entry of entries) {
        if (entry.name === "." || entry.name === "..") continue;
        if (entry.isDirectory) {
          tree[`${prefix}${entry.name}/`] = null;
          await walk(`${directory}/${entry.name}`, `${prefix}${entry.name}/`);
        } else {
          tree[`${prefix}${entry.name}`] = (
            await download(client, `${directory}/${entry.name}`)
          ).toString("utf8");
        }
      }
    }
    await walk(root, "");
    return Object.fromEntries(Object.entries(tree).sort(([a], [b]) => a.localeCompare(b)));
  });
}

/** Puts files on the server behind the action's back. */
export async function seedRemote(serverDir: string, files: Record<string, string>): Promise<void> {
  await withClient(async (client) => {
    const root = `/${serverDir.replace(/\/+$/, "")}`;
    for (const [path, content] of Object.entries(files)) {
      await client.ensureDir(dirname(`${root}/${path}`));
      await client.cd("/");
      await client.uploadFrom(Readable.from([Buffer.from(content)]), `${root}/${path}`);
    }
  });
}

export async function removeRemote(serverDir: string, path: string): Promise<void> {
  await withClient(async (client) => {
    await client.remove(`/${serverDir.replace(/\/+$/, "")}/${path}`);
  });
}

export async function removeRemoteDir(serverDir: string): Promise<void> {
  await withClient(async (client) => {
    await client.removeDir(`/${serverDir.replace(/\/+$/, "")}`).catch(() => undefined);
  });
}

/** The deployed files only, without the state file. */
export function withoutState(tree: Record<string, string | null>): Record<string, string | null> {
  const { [DEFAULT_STATE_FILE]: _state, ...rest } = tree;
  return rest;
}
