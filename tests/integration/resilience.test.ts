import net from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupLocalFolders,
  inputsFor,
  localFolder,
  remoteTree,
  removeRemoteDir,
  run,
  server,
  serverAvailable,
  uniqueServerDir,
  withoutState,
} from "./helpers";

/**
 * A TCP proxy in front of the FTP control connection that can cut a connection at a chosen
 * moment, the way a flaky network or an overloaded shared host does.
 */
async function flakyProxy(shouldCut: (command: string, connection: number) => boolean) {
  let connections = 0;
  const sockets = new Set<net.Socket>();
  const proxy = net.createServer((client) => {
    const connection = ++connections;
    const upstream = net.connect(server.port, server.host);
    sockets.add(client).add(upstream);
    client.on("data", (chunk) => {
      if (shouldCut(chunk.toString("latin1"), connection)) {
        client.destroy();
        upstream.destroy();
        return;
      }
      upstream.write(chunk);
    });
    upstream.on("data", (chunk) => client.write(chunk));
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("close", closeBoth).on("error", closeBoth);
    upstream.on("close", closeBoth).on("error", closeBoth);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    port: (proxy.address() as net.AddressInfo).port,
    connections: () => connections,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => proxy.close(resolve));
    },
  };
}

const FILES = { "a.txt": "a", "b.txt": "b", "c.txt": "c", "d/e.txt": "e" };

// Plain FTP on purpose: the proxy has to read the commands to know when to cut.
describe.skipIf(!serverAvailable)("when the connection drops mid-deployment", () => {
  let serverDir: string;
  let proxy: Awaited<ReturnType<typeof flakyProxy>> | undefined;

  beforeEach(() => {
    serverDir = uniqueServerDir();
  });

  afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
    await removeRemoteDir(serverDir);
  });

  afterAll(cleanupLocalFolders);

  it("reconnects and finishes the deployment", async () => {
    let stors = 0;
    proxy = await flakyProxy((command, connection) => {
      if (connection !== 1 || !command.startsWith("STOR ")) return false;
      return ++stors === 2;
    });
    const local = await localFolder(FILES);

    const { result, warnings } = await run(
      inputsFor(local, serverDir, {
        server: "127.0.0.1",
        port: proxy.port,
        protocol: "ftp",
        tlsCa: undefined,
        retries: 2,
      }),
    );

    expect(proxy.connections()).toBe(2);
    expect(warnings.join("\n")).toMatch(/Reconnecting and retrying/);
    expect(result.uploaded.sort()).toEqual(["a.txt", "b.txt", "c.txt", "d/e.txt"]);
    expect(withoutState(await remoteTree(serverDir))).toEqual({
      "a.txt": "a",
      "b.txt": "b",
      "c.txt": "c",
      "d/": null,
      "d/e.txt": "e",
    });
  });

  it("saves its progress when it has to give up, so the next run resumes", async () => {
    // Every attempt to upload c.txt kills the connection; everything else goes through.
    proxy = await flakyProxy((command) => command.startsWith("STOR c.txt"));
    const local = await localFolder(FILES);
    const flaky = inputsFor(local, serverDir, {
      server: "127.0.0.1",
      port: proxy.port,
      protocol: "ftp",
      tlsCa: undefined,
      retries: 1,
    });

    await expect(run(flaky)).rejects.toThrow();
    await proxy.close();
    proxy = undefined;

    // a.txt and b.txt made it, and the state file says so: a healthy run uploads only the rest.
    const { result } = await run(inputsFor(local, serverDir));
    expect(result.firstDeploy).toBe(false);
    expect(result.uploaded.sort()).toEqual(["c.txt", "d/e.txt"]);
    expect(result.unchanged).toBe(2);
    expect(withoutState(await remoteTree(serverDir))).toEqual({
      "a.txt": "a",
      "b.txt": "b",
      "c.txt": "c",
      "d/": null,
      "d/e.txt": "e",
    });
  });
});
