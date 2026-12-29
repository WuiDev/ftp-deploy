import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_STATE_FILE } from "../../src/inputs";
import { parseState } from "../../src/state";
import {
  cleanupLocalFolders,
  inputsFor,
  localFolder,
  remoteTree,
  removeLocal,
  removeRemote,
  removeRemoteDir,
  run,
  seedRemote,
  server,
  serverAvailable,
  uniqueServerDir,
  withoutState,
  writeLocal,
} from "./helpers";

const SITE = {
  "index.html": "<h1>home</h1>",
  ".htaccess": "Options -Indexes",
  "css/site.css": "body{}",
  "blog/2026/post.html": "<p>post</p>",
  "with space/été.txt": "accents",
};

// Needs the server from scripts/ftp-test-server.sh; skipped when it is not running.
describe.skipIf(!serverAvailable)("deploying to a real FTP server", () => {
  let serverDir: string;

  beforeEach(() => {
    serverDir = uniqueServerDir();
  });

  afterEach(async () => {
    await removeRemoteDir(serverDir);
  });

  afterAll(cleanupLocalFolders);

  it("deploys a folder, creating the destination and nested directories", async () => {
    const local = await localFolder(SITE);

    const { result } = await run(inputsFor(local, serverDir));

    expect(result).toMatchObject({ firstDeploy: true, changed: true, unchanged: 0 });
    expect(result.uploaded).toHaveLength(5);
    expect(withoutState(await remoteTree(serverDir))).toEqual({
      ".htaccess": "Options -Indexes",
      "blog/": null,
      "blog/2026/": null,
      "blog/2026/post.html": "<p>post</p>",
      "css/": null,
      "css/site.css": "body{}",
      "index.html": "<h1>home</h1>",
      "with space/": null,
      "with space/été.txt": "accents",
    });
  });

  it("does nothing when nothing changed", async () => {
    const local = await localFolder(SITE);
    await run(inputsFor(local, serverDir));

    const { result } = await run(inputsFor(local, serverDir));

    expect(result).toMatchObject({ firstDeploy: false, changed: false, unchanged: 5 });
    expect(result.uploaded).toEqual([]);
    expect(result.deleted).toEqual([]);
  });

  it("uploads only what changed and deletes what was removed", async () => {
    const local = await localFolder(SITE);
    await run(inputsFor(local, serverDir));

    await writeLocal(local, { "index.html": "<h1>new home</h1>", "docs/guide.html": "guide" });
    await removeLocal(local, "blog", "css/site.css");
    const { result } = await run(inputsFor(local, serverDir));

    expect(result.uploaded.sort()).toEqual(["docs/guide.html", "index.html"]);
    expect(result.deleted.sort()).toEqual(["blog/2026/post.html", "css/site.css"]);
    expect(withoutState(await remoteTree(serverDir))).toEqual({
      ".htaccess": "Options -Indexes",
      "docs/": null,
      "docs/guide.html": "guide",
      "index.html": "<h1>new home</h1>",
      "with space/": null,
      "with space/été.txt": "accents",
    });
  });

  it("adopts a server that already holds files, without ever deleting them", async () => {
    await seedRemote(serverDir, {
      "index.html": "old version already online",
      "css/site.css": "old css",
      "uploads/photo.jpg": "user content, not in the repository",
      "cgi-bin/keep.txt": "hosting provider file",
    });
    const local = await localFolder(SITE);

    const first = await run(inputsFor(local, serverDir));

    expect(first.result.firstDeploy).toBe(true);
    expect(first.result.deleted).toEqual([]);
    const tree = withoutState(await remoteTree(serverDir));
    expect(tree["index.html"]).toBe("<h1>home</h1>");
    expect(tree["css/site.css"]).toBe("body{}");
    expect(tree["uploads/photo.jpg"]).toBe("user content, not in the repository");
    expect(tree["cgi-bin/keep.txt"]).toBe("hosting provider file");

    // Later deployments still only touch what the action deployed itself.
    await removeLocal(local, "css");
    const second = await run(inputsFor(local, serverDir));
    expect(second.result.deleted).toEqual(["css/site.css"]);
    const after = withoutState(await remoteTree(serverDir));
    expect(after["uploads/photo.jpg"]).toBe("user content, not in the repository");
    expect(after["cgi-bin/keep.txt"]).toBe("hosting provider file");
    expect(after).not.toHaveProperty("css/");
  });

  it("keeps a directory that still contains files it did not deploy", async () => {
    const local = await localFolder({ "index.html": "x", "media/logo.svg": "<svg/>" });
    await run(inputsFor(local, serverDir));
    await seedRemote(serverDir, { "media/uploaded-by-hand.png": "png" });

    await removeLocal(local, "media");
    const { log } = await run(inputsFor(local, serverDir));

    expect(withoutState(await remoteTree(serverDir))).toEqual({
      "index.html": "x",
      "media/": null,
      "media/uploaded-by-hand.png": "png",
    });
    expect(log.join("\n")).toContain("directory media is not empty");
  });

  it("changes nothing during a dry run, and does not even create the destination", async () => {
    const local = await localFolder(SITE);

    const fresh = await run(inputsFor(local, serverDir, { dryRun: true }));
    expect(fresh.result).toMatchObject({ dryRun: true, firstDeploy: true, changed: true });
    expect(fresh.result.uploaded).toHaveLength(5);
    expect(Object.keys(await remoteTree(""))).not.toContain(serverDir);

    await run(inputsFor(local, serverDir));
    const before = await remoteTree(serverDir);
    await writeLocal(local, { "index.html": "changed" });
    await removeLocal(local, "css");
    const { result } = await run(inputsFor(local, serverDir, { dryRun: true }));

    expect(result.uploaded).toEqual(["index.html"]);
    expect(result.deleted).toEqual(["css/site.css"]);
    expect(await remoteTree(serverDir)).toEqual(before);
  });

  it("leaves removed files online with delete: false, and cleans up once enabled", async () => {
    const local = await localFolder(SITE);
    await run(inputsFor(local, serverDir));
    await removeLocal(local, "css");

    const kept = await run(inputsFor(local, serverDir, { deleteRemoved: false }));
    expect(kept.result.deleted).toEqual([]);
    expect((await remoteTree(serverDir))["css/site.css"]).toBe("body{}");

    const cleaned = await run(inputsFor(local, serverDir));
    expect(cleaned.result.deleted).toEqual(["css/site.css"]);
    expect(await remoteTree(serverDir)).not.toHaveProperty("css/site.css");
  });

  it("uploads everything again with force", async () => {
    const local = await localFolder(SITE);
    await run(inputsFor(local, serverDir));
    await seedRemote(serverDir, { "index.html": "tampered on the server" });

    const { result } = await run(inputsFor(local, serverDir, { force: true }));

    expect(result.uploaded).toHaveLength(5);
    expect((await remoteTree(serverDir))["index.html"]).toBe("<h1>home</h1>");
  });

  it("recreates a directory that disappeared from the server", async () => {
    const local = await localFolder({ "index.html": "x", "css/site.css": "v1" });
    await run(inputsFor(local, serverDir));
    await removeRemote(serverDir, "css/site.css");
    await removeRemoteDir(`${serverDir}css`);

    await writeLocal(local, { "css/site.css": "v2" });
    await run(inputsFor(local, serverDir));

    expect((await remoteTree(serverDir))["css/site.css"]).toBe("v2");
  });

  it("handles a file replaced by a directory, and back", async () => {
    const local = await localFolder({ "index.html": "x", docs: "a plain file" });
    await run(inputsFor(local, serverDir));

    await removeLocal(local, "docs");
    await writeLocal(local, { "docs/index.html": "now a directory" });
    await run(inputsFor(local, serverDir));
    expect(withoutState(await remoteTree(serverDir))).toEqual({
      "docs/": null,
      "docs/index.html": "now a directory",
      "index.html": "x",
    });

    await removeLocal(local, "docs");
    await writeLocal(local, { docs: "a plain file again" });
    await run(inputsFor(local, serverDir));
    expect(withoutState(await remoteTree(serverDir))).toEqual({
      docs: "a plain file again",
      "index.html": "x",
    });
  });

  it("never uploads excluded files, and stops tracking files excluded later", async () => {
    const local = await localFolder({
      "index.html": "x",
      ".git/config": "secret",
      ".gitignore": "x",
      "node_modules/pkg/index.js": "x",
      "drafts/wip.html": "draft",
    });
    await run(inputsFor(local, serverDir));
    expect(Object.keys(withoutState(await remoteTree(serverDir)))).toEqual([
      "drafts/",
      "drafts/wip.html",
      "index.html",
    ]);

    const { result } = await run(inputsFor(local, serverDir, { exclude: ["drafts/**"] }));
    expect(result.deleted).toEqual([]);
    expect((await remoteTree(serverDir))["drafts/wip.html"]).toBe("draft");

    // No longer tracked: removing it locally does not delete it from the server either.
    await removeLocal(local, "drafts");
    await run(inputsFor(local, serverDir));
    expect((await remoteTree(serverDir))["drafts/wip.html"]).toBe("draft");
  });

  it("refuses to deploy an empty folder", async () => {
    const local = await localFolder({ "index.html": "x" });
    await run(inputsFor(local, serverDir));
    await removeLocal(local, "index.html");

    await expect(run(inputsFor(local, serverDir))).rejects.toThrow(/contains no file to deploy/);
    expect((await remoteTree(serverDir))["index.html"]).toBe("x");
  });

  describe("state file", () => {
    it("records what was deployed, readable by the next run", async () => {
      const local = await localFolder({ "index.html": "hello", "a/b.txt": "b" });
      await run(inputsFor(local, serverDir));

      const tree = await remoteTree(serverDir);
      const state = parseState(Buffer.from(tree[DEFAULT_STATE_FILE] ?? ""));
      expect(Object.keys(state.files).sort()).toEqual(["a/b.txt", "index.html"]);
      expect(state.files["index.html"]?.size).toBe(5);
      expect(Object.keys(tree)).not.toContain(`${DEFAULT_STATE_FILE}.tmp`);
    });

    it("can be encrypted, so that it reveals no file name", async () => {
      const local = await localFolder({ "secret-page.html": "x" });
      const inputs = inputsFor(local, serverDir, { stateKey: "a long random secret" });
      await run(inputs);

      const raw = (await remoteTree(serverDir))[DEFAULT_STATE_FILE] ?? "";
      expect(raw).toContain("aes-256-gcm");
      expect(raw).not.toContain("secret-page");

      const again = await run(inputs);
      expect(again.result).toMatchObject({ firstDeploy: false, changed: false });

      await expect(run({ ...inputs, stateKey: "another key" })).rejects.toThrow(
        /could not be decrypted/,
      );
      await expect(run({ ...inputs, stateKey: undefined })).rejects.toThrow(/is encrypted/);
    });

    it("recovers from a corrupted state file by redeploying, without deleting anything", async () => {
      const local = await localFolder({ "index.html": "x", "old.html": "old" });
      await run(inputsFor(local, serverDir));
      await seedRemote(serverDir, { [DEFAULT_STATE_FILE]: "<html>not json</html>" });
      await removeLocal(local, "old.html");

      const { result, warnings } = await run(inputsFor(local, serverDir));

      expect(warnings.join("\n")).toContain("not valid JSON");
      expect(result).toMatchObject({ firstDeploy: true, uploaded: ["index.html"], deleted: [] });
      expect((await remoteTree(serverDir))["old.html"]).toBe("old");
    });

    it("ignores a tampered state file that points outside the destination", async () => {
      await seedRemote(serverDir.replace(/\/$/, "-outside/"), { "precious.txt": "do not delete" });
      const local = await localFolder({ "index.html": "x" });
      await run(inputsFor(local, serverDir));
      const outside = `../${serverDir.replace(/\/$/, "-outside")}/precious.txt`;
      await seedRemote(serverDir, {
        [DEFAULT_STATE_FILE]: JSON.stringify({
          version: 1,
          files: { [outside]: { size: 1, sha256: "x" } },
        }),
      });

      const { warnings } = await run(inputsFor(local, serverDir));

      expect(warnings.join("\n")).toContain("unsafe path");
      const outsideDir = serverDir.replace(/\/$/, "-outside/");
      expect((await remoteTree(outsideDir))["precious.txt"]).toBe("do not delete");
      await removeRemoteDir(outsideDir);
    });

    it("can use another name, and never deploys a local file of that name", async () => {
      const local = await localFolder({ "index.html": "x", ".my-state": "local file, ignored" });
      await run(inputsFor(local, serverDir, { stateFile: ".my-state" }));

      const tree = await remoteTree(serverDir);
      expect(Object.keys(tree).sort()).toEqual([".my-state", "index.html"]);
      expect(tree[".my-state"]).toContain('"version": 1');
    });
  });

  describe("TLS", () => {
    it("rejects an untrusted certificate by default", async () => {
      const local = await localFolder({ "index.html": "x" });
      await expect(run(inputsFor(local, serverDir, { tlsCa: undefined }))).rejects.toMatchObject({
        code: "DEPTH_ZERO_SELF_SIGNED_CERT",
      });
    });

    it("rejects a certificate issued for another host name", async () => {
      const local = await localFolder({ "index.html": "x" });
      await expect(run(inputsFor(local, serverDir, { server: "127.0.0.1" }))).rejects.toMatchObject(
        { code: "ERR_TLS_CERT_ALTNAME_INVALID" },
      );
      await expect(
        run(inputsFor(local, serverDir, { tlsServername: "other.example.com" })),
      ).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    });

    it("accepts it when tls-servername names the host the certificate is issued for", async () => {
      const local = await localFolder({ "index.html": "x" });
      const { result } = await run(
        inputsFor(local, serverDir, { server: "127.0.0.1", tlsServername: "localhost" }),
      );
      expect(result.uploaded).toEqual(["index.html"]);
    });

    it("can skip verification when explicitly asked, with a warning", async () => {
      const local = await localFolder({ "index.html": "x" });
      const { result, warnings } = await run(
        inputsFor(local, serverDir, { tlsCa: undefined, tlsVerify: false }),
      );
      expect(result.uploaded).toEqual(["index.html"]);
      expect(warnings.join("\n")).toContain("verification is disabled");
    });
  });

  it("works over plain FTP, with a warning", async () => {
    const local = await localFolder({ "index.html": "x" });
    const { result, warnings } = await run(
      inputsFor(local, serverDir, { protocol: "ftp", tlsCa: undefined }),
    );
    expect(result.uploaded).toEqual(["index.html"]);
    expect(warnings.join("\n")).toContain("unencrypted");
  });

  it("fails clearly on a wrong password, without retrying", async () => {
    const local = await localFolder({ "index.html": "x" });
    const started = Date.now();
    await expect(
      run(inputsFor(local, serverDir, { password: "wrong", retries: 3 })),
    ).rejects.toThrow(/^530/);
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("deploys into the account root when server-dir is ./", async () => {
    const name = `root-${serverDir.replace(/\/$/, "")}.txt`;
    const local = await localFolder({ [name]: "at the root" });
    const stateFile = `.state-${serverDir.replace(/\/$/, "")}`;

    await run(inputsFor(local, "./", { stateFile }));
    const tree = await remoteTree("");
    expect(tree[name]).toBe("at the root");

    // Clean up through the action itself: an empty deployment is refused, so swap the file.
    await removeLocal(local, name);
    await writeLocal(local, { "placeholder.txt": "x" });
    await run(inputsFor(local, "./", { stateFile }));
    expect(await remoteTree("")).not.toHaveProperty(name);
    await removeRemote("", "placeholder.txt");
    await removeRemote("", stateFile);
  });

  it(`talks to ${server.host}:${server.port}`, () => {
    expect(serverAvailable).toBe(true);
  });
});
