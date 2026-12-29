import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { isSafeRelativePath } from "./paths";

export interface FileRecord {
  size: number;
  sha256: string;
}

/** What the action deployed last time. Stored on the server, next to the deployed files. */
export interface State {
  version: 1;
  generatedAt: string;
  files: Record<string, FileRecord>;
}

/** The state file exists but cannot be used. `recoverable` means "safe to treat as absent". */
export class StateError extends Error {
  readonly recoverable: boolean;

  constructor(message: string, recoverable: boolean) {
    super(message);
    this.name = "StateError";
    this.recoverable = recoverable;
  }
}

interface EncryptedEnvelope {
  version: 1;
  encrypted: {
    cipher: "aes-256-gcm";
    kdf: "scrypt";
    salt: string;
    iv: string;
    tag: string;
    data: string;
  };
}

const SCRYPT_OPTIONS = { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 } as const;

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32, SCRYPT_OPTIONS);
}

export function emptyState(): State {
  return { version: 1, generatedAt: new Date(0).toISOString(), files: {} };
}

/** Serializes the state, encrypting it when a key is provided. */
export function serializeState(state: State, key?: string): Buffer {
  const sorted: State = {
    version: 1,
    generatedAt: state.generatedAt,
    files: Object.fromEntries(Object.entries(state.files).sort(([a], [b]) => a.localeCompare(b))),
  };
  const plaintext = Buffer.from(JSON.stringify(sorted, null, 2), "utf8");
  if (key === undefined) return plaintext;

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(key, salt), iv);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope: EncryptedEnvelope = {
    version: 1,
    encrypted: {
      cipher: "aes-256-gcm",
      kdf: "scrypt",
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      data: data.toString("base64"),
    },
  };
  return Buffer.from(JSON.stringify(envelope), "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decrypt(envelope: Record<string, unknown>, key: string): unknown {
  const { cipher, kdf, salt, iv, tag, data } = envelope;
  if (
    cipher !== "aes-256-gcm" ||
    kdf !== "scrypt" ||
    typeof salt !== "string" ||
    typeof iv !== "string" ||
    typeof tag !== "string" ||
    typeof data !== "string"
  ) {
    throw new StateError(
      "The state file uses an encryption format this version cannot read.",
      false,
    );
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      deriveKey(key, Buffer.from(salt, "base64")),
      Buffer.from(iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(data, "base64")),
      decipher.final(),
    ]);
    return JSON.parse(plaintext.toString("utf8"));
  } catch {
    throw new StateError(
      'The state file could not be decrypted: "state-key" does not match the key it was written with.',
      false,
    );
  }
}

/**
 * Parses a state file downloaded from the server. Its content is not trusted: every path is
 * validated, so that a tampered file cannot point the action outside the deploy directory.
 */
export function parseState(content: Buffer, key?: string): State {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.toString("utf8"));
  } catch {
    throw new StateError("The state file is not valid JSON.", true);
  }
  if (!isRecord(parsed)) throw new StateError("The state file has an unexpected structure.", true);

  if (isRecord(parsed.encrypted)) {
    if (key === undefined) {
      throw new StateError('The state file is encrypted but no "state-key" was provided.', false);
    }
    parsed = decrypt(parsed.encrypted, key);
    if (!isRecord(parsed))
      throw new StateError("The state file has an unexpected structure.", true);
  }

  if (parsed.version !== 1) {
    throw new StateError(
      `The state file has version ${JSON.stringify(parsed.version)}, which this version of the action does not support.`,
      false,
    );
  }
  if (!isRecord(parsed.files)) {
    throw new StateError("The state file has an unexpected structure.", true);
  }

  const files: Record<string, FileRecord> = {};
  for (const [path, record] of Object.entries(parsed.files)) {
    if (!isSafeRelativePath(path)) {
      throw new StateError(`The state file lists an unsafe path: ${JSON.stringify(path)}.`, true);
    }
    if (!isRecord(record) || typeof record.size !== "number" || typeof record.sha256 !== "string") {
      throw new StateError(`The state file has an invalid entry for "${path}".`, true);
    }
    files[path] = { size: record.size, sha256: record.sha256 };
  }

  return {
    version: 1,
    generatedAt:
      typeof parsed.generatedAt === "string" ? parsed.generatedAt : new Date(0).toISOString(),
    files,
  };
}
