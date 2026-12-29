import picomatch from "picomatch";

export type ExcludeMatcher = (relativePath: string) => boolean;

/**
 * Builds a matcher from glob patterns, evaluated against POSIX paths relative to `local-dir`.
 * Dotfiles are matched like any other file.
 */
export function createExcludeMatcher(patterns: readonly string[]): ExcludeMatcher {
  const cleaned = patterns.map((pattern) => pattern.trim()).filter((pattern) => pattern !== "");
  if (cleaned.length === 0) return () => false;
  const isMatch = picomatch(cleaned, { dot: true });
  return (relativePath) => isMatch(relativePath);
}
