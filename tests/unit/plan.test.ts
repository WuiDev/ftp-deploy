import { describe, expect, it } from "vitest";
import { computePlan, hasChanges, type PlanInput } from "../../src/plan";
import type { FileRecord, State } from "../../src/state";

const file = (content: string): FileRecord => ({ size: content.length, sha256: `hash-${content}` });

const files = (entries: Record<string, string>): Map<string, FileRecord> =>
  new Map(Object.entries(entries).map(([path, content]) => [path, file(content)]));

const stateOf = (entries: Record<string, string>): State => ({
  version: 1,
  generatedAt: "2026-01-01T00:00:00.000Z",
  files: Object.fromEntries(
    Object.entries(entries).map(([path, content]) => [path, file(content)]),
  ),
});

const plan = (input: Partial<PlanInput> & Pick<PlanInput, "local" | "previous">) =>
  computePlan({ isExcluded: () => false, deleteRemoved: true, force: false, ...input });

describe("first deployment", () => {
  const result = plan({ local: files({ "index.html": "a", "css/site.css": "b" }), previous: null });

  it("uploads everything and creates every directory", () => {
    expect(result.firstDeploy).toBe(true);
    expect(result.uploads.map((upload) => upload.path)).toEqual(["css/site.css", "index.html"]);
    expect(result.uploads.every((upload) => upload.reason === "first-deploy")).toBe(true);
    expect(result.createDirs).toEqual(["css"]);
  });

  it("never deletes anything: nothing on the server is known to be ours", () => {
    expect(result.deleteFiles).toEqual([]);
    expect(result.removeDirs).toEqual([]);
  });
});

describe("incremental deployment", () => {
  const previous = stateOf({ "index.html": "a", "old/gone.html": "x", "css/site.css": "b" });

  it("uploads only new and changed files", () => {
    const result = plan({
      local: files({ "index.html": "a2", "css/site.css": "b", "new/page.html": "n" }),
      previous,
    });
    expect(result.uploads).toEqual([
      { path: "index.html", reason: "changed" },
      { path: "new/page.html", reason: "new" },
    ]);
    expect(result.unchanged).toEqual(["css/site.css"]);
    expect(result.createDirs).toEqual(["new"]);
  });

  it("deletes files it deployed before, then their now-useless directories", () => {
    const result = plan({ local: files({ "index.html": "a", "css/site.css": "b" }), previous });
    expect(result.deleteFiles).toEqual(["old/gone.html"]);
    expect(result.removeDirs).toEqual(["old"]);
    expect(result.deleteFirst).toBe(false);
  });

  it("reports no change when nothing differs", () => {
    const result = plan({
      local: files({ "index.html": "a", "old/gone.html": "x", "css/site.css": "b" }),
      previous,
    });
    expect(hasChanges(result)).toBe(false);
    expect(result.createDirs).toEqual([]);
  });

  it("detects a change in content even when the size is identical", () => {
    const result = plan({
      local: new Map([["a.txt", { size: 1, sha256: "new" }]]),
      previous: { version: 1, generatedAt: "", files: { "a.txt": { size: 1, sha256: "old" } } },
    });
    expect(result.uploads).toEqual([{ path: "a.txt", reason: "changed" }]);
  });

  it("removes nested directories deepest first", () => {
    const result = plan({
      local: files({ "index.html": "a" }),
      previous: stateOf({ "index.html": "a", "a/b/c/deep.txt": "d" }),
    });
    expect(result.removeDirs).toEqual(["a/b/c", "a/b", "a"]);
  });
});

describe("delete: false", () => {
  const result = plan({
    local: files({ "index.html": "a" }),
    previous: stateOf({ "index.html": "a", "old/gone.html": "x" }),
    deleteRemoved: false,
  });

  it("leaves removed files on the server but keeps tracking them", () => {
    expect(result.deleteFiles).toEqual([]);
    expect(result.removeDirs).toEqual([]);
    expect(result.kept).toEqual(["old/gone.html"]);
    expect(hasChanges(result)).toBe(false);
  });
});

describe("exclusions", () => {
  it("stops tracking a deployed file that is now excluded, without deleting it", () => {
    const result = plan({
      local: files({ "index.html": "a" }),
      previous: stateOf({ "index.html": "a", "private/notes.txt": "x", "private/other.txt": "y" }),
      isExcluded: (path) => path === "private/notes.txt",
    });
    expect(result.untracked).toEqual(["private/notes.txt"]);
    expect(result.deleteFiles).toEqual(["private/other.txt"]);
    // The directory still holds the excluded file.
    expect(result.removeDirs).toEqual([]);
    expect(hasChanges(result)).toBe(true);
  });
});

describe("force", () => {
  it("uploads unchanged files again and still deletes removed ones", () => {
    const result = plan({
      local: files({ "index.html": "a", "css/site.css": "b" }),
      previous: stateOf({ "index.html": "a", "css/site.css": "b", "gone.txt": "x" }),
      force: true,
    });
    expect(result.uploads.map((upload) => upload.reason)).toEqual(["forced", "forced"]);
    expect(result.createDirs).toEqual(["css"]);
    expect(result.deleteFiles).toEqual(["gone.txt"]);
  });
});

describe("a path changing type", () => {
  it("deletes first when a file becomes a directory", () => {
    const result = plan({
      local: files({ "docs/index.html": "a" }),
      previous: stateOf({ docs: "plain file" }),
    });
    expect(result.deleteFiles).toEqual(["docs"]);
    expect(result.deleteFirst).toBe(true);
  });

  it("deletes first when a directory becomes a file", () => {
    const result = plan({
      local: files({ docs: "plain file" }),
      previous: stateOf({ "docs/index.html": "a" }),
    });
    expect(result.removeDirs).toEqual(["docs"]);
    expect(result.deleteFirst).toBe(true);
  });
});
