import { describe, expect, it } from "vitest";
import { directoriesOf, isSafeRelativePath, parentDirectories } from "../../src/paths";

describe("isSafeRelativePath", () => {
  it.each(["index.html", "a/b/c.txt", ".htaccess", "with space/été.txt", " leading-space"])(
    "accepts %j",
    (path) => expect(isSafeRelativePath(path)).toBe(true),
  );

  it.each([
    "",
    "/etc/passwd",
    "../secret",
    "a/../../b",
    "a/./b",
    "a//b",
    "a/",
    "a\\b",
    "a\r\nDELE x",
    "a\u0000b",
  ])("rejects %j", (path) => expect(isSafeRelativePath(path)).toBe(false));
});

describe("directories", () => {
  it("lists parents, shallowest first", () => {
    expect(parentDirectories("a/b/c.txt")).toEqual(["a", "a/b"]);
    expect(parentDirectories("c.txt")).toEqual([]);
  });

  it("collects every directory needed by a set of files", () => {
    expect([...directoriesOf(["a/b/c.txt", "a/d.txt", "e.txt"])].sort()).toEqual(["a", "a/b"]);
  });
});
