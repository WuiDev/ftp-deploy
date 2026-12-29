export type Protocol = "ftp" | "ftps" | "ftps-implicit";

export interface Inputs {
  server: string;
  port: number;
  username: string;
  password: string;
  protocol: Protocol;
  localDir: string;
  serverDir: string;
  exclude: string[];
  deleteRemoved: boolean;
  dryRun: boolean;
  force: boolean;
  stateFile: string;
  stateKey: string | undefined;
  tlsVerify: boolean;
  tlsServername: string | undefined;
  tlsCa: string | undefined;
  timeoutSeconds: number;
  retries: number;
}

export const DEFAULT_STATE_FILE = ".ht-ftp-deploy-state.json";

export const DEFAULT_EXCLUDE = ["**/.git*", "**/.git*/**", "**/node_modules/**", "**/.DS_Store"];

/** Reads one raw input value; returns "" when the input is not set. */
export type InputReader = (name: string) => string;

function required(read: InputReader, name: string): string {
  const value = read(name).trim();
  if (value === "") throw new Error(`Input "${name}" is required.`);
  return value;
}

function optional(read: InputReader, name: string): string | undefined {
  const value = read(name).trim();
  return value === "" ? undefined : value;
}

function boolean(read: InputReader, name: string, fallback: boolean): boolean {
  const value = read(name).trim().toLowerCase();
  if (value === "") return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`Input "${name}" must be "true" or "false", got "${read(name)}".`);
}

function integer(
  read: InputReader,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = read(name).trim();
  if (raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Input "${name}" must be an integer between ${min} and ${max}, got "${raw}".`);
  }
  return value;
}

function parseServer(raw: string): string {
  const server = raw.replace(/^ftps?:\/\//i, "").replace(/\/+$/, "");
  if (/[\s/@]/.test(server)) {
    throw new Error(
      'Input "server" must be a host name or an IP address only (no path, no credentials). Use "port" and "server-dir" for the rest.',
    );
  }
  return server;
}

function parseProtocol(raw: string | undefined): Protocol {
  const protocol = (raw ?? "ftps").toLowerCase();
  // "ftps-legacy" is the name other FTP actions use for implicit TLS.
  if (protocol === "ftps-legacy") return "ftps-implicit";
  if (protocol === "ftp" || protocol === "ftps" || protocol === "ftps-implicit") return protocol;
  throw new Error(`Input "protocol" must be "ftps", "ftps-implicit" or "ftp", got "${raw}".`);
}

function parseStateFile(raw: string | undefined): string {
  const name = raw ?? DEFAULT_STATE_FILE;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
  if (/[/\\\u0000-\u001f\u007f]/.test(name) || name === "." || name === "..") {
    throw new Error('Input "state-file" must be a plain file name, stored inside "server-dir".');
  }
  return name;
}

export function readInputs(read: InputReader): Inputs {
  const protocol = parseProtocol(optional(read, "protocol"));
  const excludeRaw = read("exclude");
  const exclude =
    excludeRaw.trim() === ""
      ? DEFAULT_EXCLUDE
      : excludeRaw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== "" && !line.startsWith("#"));

  return {
    server: parseServer(required(read, "server")),
    port: integer(read, "port", protocol === "ftps-implicit" ? 990 : 21, 1, 65535),
    username: required(read, "username"),
    // Passwords may legitimately start or end with spaces: not trimmed.
    password: read("password"),
    protocol,
    localDir: optional(read, "local-dir") ?? "./",
    serverDir: optional(read, "server-dir") ?? "./",
    exclude,
    deleteRemoved: boolean(read, "delete", true),
    dryRun: boolean(read, "dry-run", false),
    force: boolean(read, "force", false),
    stateFile: parseStateFile(optional(read, "state-file")),
    stateKey: optional(read, "state-key"),
    tlsVerify: boolean(read, "tls-verify", true),
    tlsServername: optional(read, "tls-servername"),
    tlsCa: optional(read, "tls-ca"),
    timeoutSeconds: integer(read, "timeout", 30, 1, 3600),
    retries: integer(read, "retries", 3, 0, 20),
  };
}
