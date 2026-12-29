import { describe, expect, it } from "vitest";
import { createExcludeMatcher } from "../../src/exclude";
import { DEFAULT_EXCLUDE } from "../../src/inputs";

describe("default exclusions", () => {
  const isExcluded = createExcludeMatcher(DEFAULT_EXCLUDE);

  it.each([
    ".git/config",
    ".gitignore",
    "sub/.gitkeep",
    ".github/workflows/ci.yml",
    "node_modules/x/index.js",
    "app/node_modules/x/index.js",
    ".DS_Store",
    "img/.DS_Store",
  ])("excludes %s", (path) => expect(isExcluded(path)).toBe(true));

  it.each(["index.html", ".htaccess", "legit/file.txt", "my.git.notes/readme.md", ".well-known/x"])(
    "keeps %s",
    (path) => expect(isExcluded(path)).toBe(false),
  );

  it("prunes excluded directories themselves", () => {
    expect(isExcluded("node_modules")).toBe(true);
    expect(isExcluded(".git")).toBe(true);
  });
});

describe("custom patterns", () => {
  it("ignores blank patterns and matches nothing when empty", () => {
    expect(createExcludeMatcher(["", "  "])("anything")).toBe(false);
  });

  it("matches relative to the deployed folder", () => {
    const isExcluded = createExcludeMatcher(["drafts/**", "*.map"]);
    expect(isExcluded("drafts/a/b.html")).toBe(true);
    expect(isExcluded("app.js.map")).toBe(true);
    expect(isExcluded("js/app.js.map")).toBe(false);
  });
});
