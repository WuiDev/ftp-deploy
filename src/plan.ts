import type { ExcludeMatcher } from "./exclude";
import { deepestFirst, directoriesOf, shallowestFirst } from "./paths";
import type { FileRecord, State } from "./state";

export type UploadReason = "new" | "changed" | "first-deploy" | "forced";

export interface PlannedUpload {
  path: string;
  reason: UploadReason;
}

export interface Plan {
  /** True when no usable state was found on the server. */
  firstDeploy: boolean;
  /** Directories to create, parents first. */
  createDirs: string[];
  uploads: PlannedUpload[];
  /** Files deployed by a previous run and no longer present locally. */
  deleteFiles: string[];
  /** Directories that only existed for deleted files, deepest first. Removed only if empty. */
  removeDirs: string[];
  /** Previously deployed files that stay on the server and stay tracked (`delete: false`). */
  kept: string[];
  /** Previously deployed files that now match `exclude`: left alone and no longer tracked. */
  untracked: string[];
  unchanged: string[];
  /**
   * A path changed from file to directory or the other way round, so deletions must run
   * before uploads.
   */
  deleteFirst: boolean;
}

export interface PlanInput {
  local: ReadonlyMap<string, FileRecord>;
  /** `null` when the server has no usable state: nothing on the server is considered ours. */
  previous: State | null;
  isExcluded: ExcludeMatcher;
  deleteRemoved: boolean;
  force: boolean;
}

/**
 * Decides what to do, without touching the network. The one rule that must never break: a file
 * is deleted only if a previous run of this action deployed it.
 */
export function computePlan(input: PlanInput): Plan {
  const { local, previous, isExcluded, deleteRemoved, force } = input;
  const firstDeploy = previous === null;
  const previousFiles = previous?.files ?? {};

  const uploads: PlannedUpload[] = [];
  const unchanged: string[] = [];
  for (const [path, file] of local) {
    const before = previousFiles[path];
    if (before === undefined) {
      uploads.push({ path, reason: firstDeploy ? "first-deploy" : "new" });
    } else if (before.sha256 !== file.sha256 || before.size !== file.size) {
      uploads.push({ path, reason: "changed" });
    } else if (force) {
      uploads.push({ path, reason: "forced" });
    } else {
      unchanged.push(path);
    }
  }

  const deleteFiles: string[] = [];
  const kept: string[] = [];
  const untracked: string[] = [];
  for (const path of Object.keys(previousFiles)) {
    if (local.has(path)) continue;
    if (isExcluded(path)) untracked.push(path);
    else if (deleteRemoved) deleteFiles.push(path);
    else kept.push(path);
  }

  const localDirs = directoriesOf(local.keys());
  const previousDirs = directoriesOf(Object.keys(previousFiles));
  // Directories that still hold files we are leaving on the server must not be removed.
  const retainedDirs = directoriesOf([...kept, ...untracked]);

  // On a first deploy or a forced one, every directory is (re)checked: the server may differ
  // from what the state says.
  const createDirs = [...localDirs]
    .filter((dir) => firstDeploy || force || !previousDirs.has(dir))
    .sort(shallowestFirst);

  const removeDirs = deleteRemoved
    ? [...previousDirs]
        .filter((dir) => !localDirs.has(dir) && !retainedDirs.has(dir))
        .sort(deepestFirst)
    : [];

  const deleteFirst =
    deleteFiles.some((path) => localDirs.has(path)) || removeDirs.some((dir) => local.has(dir));

  return {
    firstDeploy,
    createDirs,
    uploads: uploads.sort((a, b) => a.path.localeCompare(b.path)),
    deleteFiles: deleteFiles.sort(),
    removeDirs,
    kept: kept.sort(),
    untracked: untracked.sort(),
    unchanged: unchanged.sort(),
    deleteFirst,
  };
}

export function hasChanges(plan: Plan): boolean {
  return (
    plan.uploads.length > 0 ||
    plan.deleteFiles.length > 0 ||
    plan.untracked.length > 0 ||
    plan.firstDeploy
  );
}
