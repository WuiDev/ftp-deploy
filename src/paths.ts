// Remote paths are always POSIX-style and relative to the deploy directory.

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * A path is safe when it can only ever designate something inside the deploy directory and
 * cannot smuggle extra FTP commands: relative, no "." or ".." segment, no backslash, no control
 * character. Paths read back from the server-side state file go through this check too, so a
 * tampered state file cannot make the action delete files outside the deploy directory.
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.startsWith("/") || path.endsWith("/")) return false;
  if (path.includes("\\") || CONTROL_CHARACTERS.test(path)) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** "a/b/c.txt" -> ["a", "a/b"] */
export function parentDirectories(path: string): string[] {
  const segments = path.split("/");
  const parents: string[] = [];
  for (let i = 1; i < segments.length; i++) {
    parents.push(segments.slice(0, i).join("/"));
  }
  return parents;
}

export function depth(path: string): number {
  return path.split("/").length;
}

/** Every directory that has to exist for the given files to exist. */
export function directoriesOf(files: Iterable<string>): Set<string> {
  const directories = new Set<string>();
  for (const file of files) {
    for (const parent of parentDirectories(file)) directories.add(parent);
  }
  return directories;
}

export const shallowestFirst = (a: string, b: string): number =>
  depth(a) - depth(b) || a.localeCompare(b);

export const deepestFirst = (a: string, b: string): number =>
  depth(b) - depth(a) || a.localeCompare(b);
