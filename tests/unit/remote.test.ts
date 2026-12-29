import type { Client } from "basic-ftp";
import { FTPError } from "basic-ftp";
import { describe, expect, it, vi } from "vitest";
import { silentLogger } from "../../src/logger";
import { isRetryable, Remote, type RemoteSettings } from "../../src/remote";

const ftpError = (code: number, message = "error"): FTPError =>
  new FTPError({ code, message: `${code} ${message}` });

const socketError = (code: string): Error => Object.assign(new Error(code), { code });

const settings: RemoteSettings = {
  host: "ftp.example.com",
  port: 21,
  user: "bob",
  password: "secret",
  secure: true,
  secureOptions: { rejectUnauthorized: true },
  serverDir: "site/",
  createServerDir: true,
  timeoutMs: 1000,
  retries: 2,
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  const client = {
    closed: false,
    ftp: { verbose: false, log: () => undefined },
    access: vi.fn(async (..._args: unknown[]) => undefined),
    ensureDir: vi.fn(async () => undefined),
    cd: vi.fn(async (..._args: unknown[]) => undefined),
    pwd: vi.fn(async () => "/home/bob/site"),
    size: vi.fn(async () => 1),
    send: vi.fn(async () => undefined),
    protectWhitespace: vi.fn(async (path: string) => path),
    uploadFrom: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    removeEmptyDir: vi.fn(async () => undefined),
    rename: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    downloadTo: vi.fn(async () => undefined),
    close: vi.fn(() => {
      client.closed = true;
    }),
    ...overrides,
  };
  return client;
}

function remoteWith(
  clients: ReturnType<typeof fakeClient>[],
  custom: Partial<RemoteSettings> = {},
) {
  const queue = [...clients];
  const sleep = vi.fn(async (_ms: number) => undefined);
  const remote = new Remote({ ...settings, ...custom }, silentLogger, sleep, () => {
    const next = queue.shift();
    if (!next) throw new Error("no more fake clients");
    return next as unknown as Client;
  });
  return { remote, sleep };
}

describe("isRetryable", () => {
  it("retries transient FTP replies and dropped connections", () => {
    expect(isRetryable(ftpError(421))).toBe(true);
    expect(isRetryable(ftpError(425))).toBe(true);
    expect(isRetryable(socketError("ECONNRESET"))).toBe(true);
    expect(isRetryable(new Error("Timeout (control socket)"))).toBe(true);
    expect(isRetryable(new Error("Server sent FIN packet unexpectedly, closing connection."))).toBe(
      true,
    );
    expect(isRetryable(new Error("Client is closed because read ECONNRESET (data socket)"))).toBe(
      true,
    );
  });

  it("does not retry what will fail again", () => {
    expect(isRetryable(ftpError(530, "Login incorrect"))).toBe(false);
    expect(isRetryable(ftpError(550))).toBe(false);
    expect(isRetryable(socketError("ERR_TLS_CERT_ALTNAME_INVALID"))).toBe(false);
    expect(isRetryable(socketError("UNABLE_TO_VERIFY_LEAF_SIGNATURE"))).toBe(false);
    expect(isRetryable(socketError("ENOTFOUND"))).toBe(false);
    expect(isRetryable(socketError("ENOENT"))).toBe(false);
  });
});

describe("Remote", () => {
  it("connects once, into server-dir, and never shares its TLS options object", async () => {
    const client = fakeClient();
    const { remote } = remoteWith([client]);
    await remote.connect();
    await remote.upload("/tmp/a", "a.txt");

    expect(client.access).toHaveBeenCalledTimes(1);
    const options = client.access.mock.calls[0]?.[0] as { secureOptions: object };
    expect(options.secureOptions).toEqual(settings.secureOptions);
    expect(options.secureOptions).not.toBe(settings.secureOptions);
    expect(client.ensureDir).toHaveBeenCalledWith("site/");
    expect(client.uploadFrom).toHaveBeenCalledWith("/tmp/a", "a.txt");
  });

  it("reconnects and retries after a dropped connection, with a growing delay", async () => {
    const first = fakeClient({
      uploadFrom: vi.fn(async () => {
        throw socketError("ECONNRESET");
      }),
    });
    const second = fakeClient({
      uploadFrom: vi.fn(async () => {
        throw new Error("Timeout (data socket)");
      }),
    });
    const third = fakeClient();
    const { remote, sleep } = remoteWith([first, second, third]);

    await remote.upload("/tmp/a", "a.txt");

    expect(first.close).toHaveBeenCalled();
    expect(third.uploadFrom).toHaveBeenCalledTimes(1);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 2000]);
  });

  it("gives up after the configured number of retries", async () => {
    const failing = () =>
      fakeClient({
        uploadFrom: vi.fn(async () => {
          throw socketError("ECONNRESET");
        }),
      });
    const { remote } = remoteWith([failing(), failing(), failing(), failing()]);
    await expect(remote.upload("/tmp/a", "a.txt")).rejects.toThrow("ECONNRESET");
  });

  it("fails immediately on a wrong password", async () => {
    const client = fakeClient({
      access: vi.fn(async () => {
        throw ftpError(530, "Login authentication failed");
      }),
    });
    const { remote, sleep } = remoteWith([client]);
    await expect(remote.connect()).rejects.toThrow(/530/);
    expect(sleep).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalled();
  });

  it("reports a missing file as null without opening a data connection", async () => {
    const client = fakeClient({
      size: vi.fn(async () => {
        throw ftpError(550, "No such file");
      }),
      downloadTo: vi.fn(),
    });
    const { remote } = remoteWith([client]);
    expect(await remote.readFile(".state", 1000)).toBeNull();
    expect(client.downloadTo).not.toHaveBeenCalled();
  });

  it("falls back to a directory listing when the server has no SIZE command", async () => {
    const client = fakeClient({
      size: vi.fn(async () => {
        throw ftpError(502, "Command not implemented");
      }),
      list: vi.fn(async () => [{ name: "a.txt", isFile: true, size: 42 }]),
    });
    const { remote } = remoteWith([client]);
    expect(await remote.fileSize("dir/a.txt")).toBe(42);
    expect(client.cd.mock.calls).toEqual([["/home/bob/site/dir"], ["/home/bob/site"]]);
    expect(await remote.fileSize("dir/missing.txt")).toBeNull();
  });

  it("treats an existing directory as success and a real failure as an error", async () => {
    const existing = fakeClient({
      send: vi.fn(async () => {
        throw ftpError(550, "File exists");
      }),
    });
    const { remote } = remoteWith([existing]);
    expect(await remote.makeDirectory("css")).toBe("exists");
    expect(existing.cd.mock.calls).toEqual([["/home/bob/site/css"], ["/home/bob/site"]]);

    const denied = fakeClient({
      send: vi.fn(async () => {
        throw ftpError(550, "Permission denied");
      }),
      cd: vi.fn(async (path: string) => {
        if (path.endsWith("/css")) throw ftpError(550, "No such directory");
      }),
    });
    await expect(remoteWith([denied]).remote.makeDirectory("css")).rejects.toThrow(
      /Permission denied/,
    );
  });

  it("accepts deleting a file that is already gone, but not a refused deletion", async () => {
    const gone = fakeClient({
      remove: vi.fn(async () => {
        throw ftpError(550, "No such file");
      }),
      size: vi.fn(async () => {
        throw ftpError(550, "No such file");
      }),
    });
    expect(await remoteWith([gone]).remote.remove("a.txt")).toBe("missing");

    const refused = fakeClient({
      remove: vi.fn(async () => {
        throw ftpError(550, "Permission denied");
      }),
      size: vi.fn(async () => 10),
    });
    await expect(remoteWith([refused]).remote.remove("a.txt")).rejects.toThrow(/Permission denied/);
  });

  it("never removes a directory that still has content", async () => {
    const client = fakeClient({
      removeEmptyDir: vi.fn(async () => {
        throw ftpError(550, "Directory not empty");
      }),
    });
    expect(await remoteWith([client]).remote.removeDirectoryIfEmpty("old")).toBe(false);
  });

  it("does not create server-dir during a dry run", async () => {
    const client = fakeClient({
      cd: vi.fn(async () => {
        throw ftpError(550, "No such directory");
      }),
    });
    const { remote } = remoteWith([client], { createServerDir: false });
    await remote.connect();
    expect(client.ensureDir).not.toHaveBeenCalled();
    expect(remote.serverDirMissing).toBe(true);
    expect(await remote.readFile(".state", 1000)).toBeNull();
  });
});
