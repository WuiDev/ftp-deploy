import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ExcludeMatcher } from "./exclude";
import { isSafeRelativePath } from "./paths";

export interface LocalFile {
  /** POSIX path relative to the scanned directory. */
  path: string;
  absolutePath: string;
  size: number;
  sha256: string;
}

export async function hashFile(absolutePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(absolutePath)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Lists and hashes every file to deploy. Symbolic links are followed; a directory is never
 * visited twice, which also protects against link cycles.
 */
export async function scanLocal(
  root: string,
  isExcluded: ExcludeMatcher,
): Promise<Map<string, LocalFile>> {
  const files = new Map<string, LocalFile>();
  const visited = new Set<string>();

  async function walk(absoluteDir: string, relativeDir: string): Promise<void> {
    const real = await realpath(absoluteDir);
    if (visited.has(real)) return;
    visited.add(real);

    const entries = await readdir(absoluteDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      if (isExcluded(relativePath)) continue;

      const absolutePath = join(absoluteDir, entry.name);
      const stats = await stat(absolutePath).catch(() => null);
      if (stats === null) continue; // Dangling symbolic link.

      if (stats.isDirectory()) {
        await walk(absolutePath, relativePath);
      } else if (stats.isFile()) {
        if (!isSafeRelativePath(relativePath)) {
          throw new Error(
            `Cannot deploy "${relativePath}": file names containing backslashes or control characters are not supported. Rename the file or add it to "exclude".`,
          );
        }
        files.set(relativePath, {
          path: relativePath,
          absolutePath,
          size: stats.size,
          sha256: await hashFile(absolutePath),
        });
      }
    }
  }

  await walk(root, "");
  return files;
}
