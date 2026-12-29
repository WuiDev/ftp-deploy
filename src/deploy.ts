import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createExcludeMatcher } from "./exclude";
import type { Inputs } from "./inputs";
import type { Logger } from "./logger";
import { parentDirectories } from "./paths";
import { computePlan, hasChanges, type Plan } from "./plan";
import { isPermanentFtpError, Remote } from "./remote";
import { scanLocal } from "./scan";
import { type FileRecord, parseState, type State, StateError, serializeState } from "./state";
import { buildTlsOptions } from "./tls";

export interface DeployResult {
  dryRun: boolean;
  firstDeploy: boolean;
  changed: boolean;
  uploaded: string[];
  deleted: string[];
  unchanged: number;
  bytesUploaded: number;
  durationMs: number;
}

const MAX_STATE_BYTES = 64 * 1024 * 1024;

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

async function readPreviousState(
  remote: Remote,
  inputs: Inputs,
  log: Logger,
): Promise<State | null> {
  const content = await remote.readFile(inputs.stateFile, MAX_STATE_BYTES);
  if (content === null) return null;
  try {
    return parseState(content, inputs.stateKey);
  } catch (error) {
    if (error instanceof StateError && error.recoverable) {
      log.warning(
        `${error.message} Ignoring it and deploying as if this were the first deployment: every file is uploaded again and nothing is deleted.`,
      );
      return null;
    }
    throw error;
  }
}

function describePlan(plan: Plan, log: Logger): void {
  for (const upload of plan.uploads) log.info(`  upload  ${upload.path}  (${upload.reason})`);
  for (const path of plan.deleteFiles) log.info(`  delete  ${path}`);
  for (const path of plan.untracked)
    log.info(`  keep    ${path}  (now excluded, no longer tracked)`);
}

export async function deploy(inputs: Inputs, log: Logger): Promise<DeployResult> {
  const startedAt = Date.now();

  const localRoot = resolve(inputs.localDir);
  const localStats = await stat(localRoot).catch(() => null);
  if (localStats === null || !localStats.isDirectory()) {
    throw new Error(`"local-dir" is not a directory: ${inputs.localDir}`);
  }

  const matchesExclude = createExcludeMatcher(inputs.exclude);
  // The state file lives in the deploy directory: never upload or delete it as site content.
  const isExcluded = (path: string): boolean => path === inputs.stateFile || matchesExclude(path);

  const local = await scanLocal(localRoot, isExcluded);
  if (local.size === 0) {
    throw new Error(
      `"local-dir" (${inputs.localDir}) contains no file to deploy. Refusing to continue: this is almost always a wrong path or a failed build, and it would delete the deployed site.`,
    );
  }
  log.info(`Local: ${plural(local.size, "file")} in ${inputs.localDir}`);

  if (inputs.protocol === "ftp") {
    log.warning(
      'Using plain FTP: the password and the files travel unencrypted. Use protocol "ftps" if the server supports it.',
    );
  } else if (!inputs.tlsVerify) {
    log.warning(
      'TLS certificate verification is disabled ("tls-verify: false"): the connection is encrypted but the server is not authenticated. Prefer "tls-servername" or "tls-ca".',
    );
  }

  const remote = new Remote(
    {
      host: inputs.server,
      port: inputs.port,
      user: inputs.username,
      password: inputs.password,
      secure: inputs.protocol === "ftp" ? false : inputs.protocol === "ftps" ? true : "implicit",
      secureOptions: buildTlsOptions(inputs),
      serverDir: inputs.serverDir,
      createServerDir: !inputs.dryRun,
      timeoutMs: inputs.timeoutSeconds * 1000,
      retries: inputs.retries,
    },
    log,
  );

  try {
    await remote.connect();
    log.info(`Connected to ${inputs.server}:${inputs.port} (${inputs.protocol})`);

    const previous = await readPreviousState(remote, inputs, log);
    const plan = computePlan({
      local,
      previous,
      isExcluded,
      deleteRemoved: inputs.deleteRemoved,
      force: inputs.force,
    });

    if (plan.firstDeploy) {
      log.info(
        "No deployment state found on the server: first deployment. Every file is uploaded; files already on the server that are not part of this deployment are left untouched.",
      );
    }
    log.info(
      `Plan: ${plural(plan.uploads.length, "upload")}, ${plural(plan.deleteFiles.length, "deletion")}, ${plural(plan.unchanged.length, "unchanged file")}`,
    );
    describePlan(plan, log);

    const result: DeployResult = {
      dryRun: inputs.dryRun,
      firstDeploy: plan.firstDeploy,
      changed: hasChanges(plan),
      uploaded: [],
      deleted: [],
      unchanged: plan.unchanged.length,
      bytesUploaded: 0,
      durationMs: 0,
    };

    if (inputs.dryRun) {
      log.info("Dry run: nothing was changed on the server.");
      result.uploaded = plan.uploads.map((upload) => upload.path);
      result.deleted = plan.deleteFiles;
      result.durationMs = Date.now() - startedAt;
      return result;
    }
    if (!result.changed) {
      log.info("Already up to date.");
      result.durationMs = Date.now() - startedAt;
      return result;
    }

    // What is known to be on the server right now. Updated after every successful operation
    // and saved even when the deployment fails halfway, so that the next run resumes instead
    // of starting over, and never loses track of a file it uploaded.
    const tracked: Record<string, FileRecord> = { ...(previous?.files ?? {}) };
    for (const path of plan.untracked) delete tracked[path];
    let dirty = plan.untracked.length > 0 || plan.firstDeploy;

    const saveState = async (): Promise<void> => {
      const state: State = { version: 1, generatedAt: new Date().toISOString(), files: tracked };
      await remote.writeFile(inputs.stateFile, serializeState(state, inputs.stateKey));
      dirty = false;
    };

    const uploadAll = async (): Promise<void> => {
      for (const dir of plan.createDirs) await remote.makeDirectory(dir);
      let index = 0;
      for (const { path } of plan.uploads) {
        const file = local.get(path);
        if (file === undefined) continue;
        index++;
        log.info(`[${index}/${plan.uploads.length}] uploading ${path} (${formatBytes(file.size)})`);
        try {
          await remote.upload(file.absolutePath, path);
        } catch (error) {
          if (!isPermanentFtpError(error)) throw error;
          // The directory may have been removed from the server behind our back.
          for (const dir of parentDirectories(path)) await remote.makeDirectory(dir);
          await remote.upload(file.absolutePath, path);
        }
        tracked[path] = { size: file.size, sha256: file.sha256 };
        dirty = true;
        result.uploaded.push(path);
        result.bytesUploaded += file.size;
      }
    };

    const deleteAll = async (): Promise<void> => {
      for (const path of plan.deleteFiles) {
        log.info(`deleting ${path}`);
        await remote.remove(path);
        delete tracked[path];
        dirty = true;
        result.deleted.push(path);
      }
      for (const dir of plan.removeDirs) {
        if (!(await remote.removeDirectoryIfEmpty(dir))) {
          log.info(`directory ${dir} is not empty on the server: left in place`);
        }
      }
    };

    try {
      if (plan.deleteFirst) {
        await deleteAll();
        await uploadAll();
      } else {
        // Uploads first: the site never references a file that is not there yet.
        await uploadAll();
        await deleteAll();
      }
      await saveState();
    } catch (error) {
      if (dirty) {
        await saveState().catch((saveError: unknown) => {
          log.warning(
            `Could not save the deployment state after the failure: ${saveError instanceof Error ? saveError.message : String(saveError)}`,
          );
        });
      }
      throw error;
    }

    result.durationMs = Date.now() - startedAt;
    log.info(
      `Done: ${plural(result.uploaded.length, "file")} uploaded (${formatBytes(result.bytesUploaded)}), ${plural(result.deleted.length, "file")} deleted, in ${(result.durationMs / 1000).toFixed(1)}s.`,
    );
    return result;
  } finally {
    remote.close();
  }
}
