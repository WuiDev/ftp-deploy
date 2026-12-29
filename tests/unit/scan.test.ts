import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createExcludeMatcher } from "../../src/exclude";
import { scanLocal } from "../../src/scan";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ftp-deploy-scan-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), content);
}

describe("scanLocal", () => {
  it("lists files with POSIX paths, sizes and SHA-256 hashes", async () => {
    await write("index.html", "hello");
    await write("css/site.css", "body{}");
    await write(".htaccess", "");
    await mkdir(join(root, "empty-dir"));

    const files = await scanLocal(root, () => false);

    expect([...files.keys()].sort()).toEqual([".htaccess", "css/site.css", "index.html"]);
    expect(files.get("index.html")).toMatchObject({
      size: 5,
      sha256: createHash("sha256").update("hello").digest("hex"),
      absolutePath: join(root, "index.html"),
    });
    expect(files.get(".htaccess")?.size).toBe(0);
  });

  it("skips excluded files and does not enter excluded directories", async () => {
    await write("index.html", "x");
    await write("node_modules/pkg/index.js", "x");
    await write("notes.md", "x");

    const files = await scanLocal(root, createExcludeMatcher(["**/node_modules/**", "*.md"]));

    expect([...files.keys()]).toEqual(["index.html"]);
  });

  it.skipIf(process.platform === "win32")("follows symbolic links without looping", async () => {
    await write("real/file.txt", "x");
    await symlink(join(root, "real"), join(root, "alias"));
    await symlink(root, join(root, "real", "loop"));
    await symlink(join(root, "nowhere"), join(root, "dangling"));

    const files = await scanLocal(root, () => false);

    // The directory is deployed once, under the first name it is reached by.
    expect([...files.keys()]).toEqual(["alias/file.txt"]);
  });

  it.skipIf(process.platform === "win32")(
    "refuses file names that could be misread by an FTP server",
    async () => {
      await write("bad\nname.txt", "x").catch(() => undefined);
      await expect(scanLocal(root, () => false)).rejects.toThrow(/control characters/);
    },
  );
});
