import { describe, expect, it } from "vitest";
import { DEFAULT_EXCLUDE, DEFAULT_STATE_FILE, readInputs } from "../../src/inputs";

const reader = (values: Record<string, string>) => (name: string) => values[name] ?? "";
const base = { server: "ftp.example.com", username: "bob", password: "secret" };

describe("readInputs", () => {
  it("applies secure defaults", () => {
    const inputs = readInputs(reader(base));
    expect(inputs).toMatchObject({
      protocol: "ftps",
      port: 21,
      localDir: "./",
      serverDir: "./",
      deleteRemoved: true,
      dryRun: false,
      force: false,
      tlsVerify: true,
      stateFile: DEFAULT_STATE_FILE,
      stateKey: undefined,
      timeoutSeconds: 30,
      retries: 3,
    });
    expect(inputs.exclude).toEqual(DEFAULT_EXCLUDE);
  });

  it("requires server, username and password to be named", () => {
    expect(() => readInputs(reader({ ...base, server: " " }))).toThrow(/"server" is required/);
    expect(() => readInputs(reader({ ...base, username: "" }))).toThrow(/"username" is required/);
  });

  it("keeps the password byte for byte", () => {
    expect(readInputs(reader({ ...base, password: "  p w  " })).password).toBe("  p w  ");
  });

  it("accepts a URL-like server but refuses paths and credentials", () => {
    expect(readInputs(reader({ ...base, server: "ftp://ftp.example.com/" })).server).toBe(
      "ftp.example.com",
    );
    expect(() => readInputs(reader({ ...base, server: "ftp.example.com/www" }))).toThrow(
      /host name/,
    );
    expect(() => readInputs(reader({ ...base, server: "bob@ftp.example.com" }))).toThrow(
      /host name/,
    );
  });

  it("defaults the port from the protocol", () => {
    expect(readInputs(reader({ ...base, protocol: "ftps-implicit" })).port).toBe(990);
    expect(readInputs(reader({ ...base, protocol: "ftps-legacy" })).protocol).toBe("ftps-implicit");
    expect(readInputs(reader({ ...base, protocol: "FTP", port: "2121" }))).toMatchObject({
      protocol: "ftp",
      port: 2121,
    });
    expect(() => readInputs(reader({ ...base, protocol: "sftp" }))).toThrow(/"protocol"/);
  });

  it("validates booleans and numbers instead of guessing", () => {
    expect(() => readInputs(reader({ ...base, "dry-run": "yes" }))).toThrow(/"dry-run"/);
    expect(() => readInputs(reader({ ...base, port: "0" }))).toThrow(/"port"/);
    expect(() => readInputs(reader({ ...base, retries: "1.5" }))).toThrow(/"retries"/);
    expect(readInputs(reader({ ...base, delete: "FALSE", retries: "0" }))).toMatchObject({
      deleteRemoved: false,
      retries: 0,
    });
  });

  it("parses exclude as one pattern per line, with comments", () => {
    const inputs = readInputs(reader({ ...base, exclude: "drafts/**\n\n# notes\n  *.map  \r\n" }));
    expect(inputs.exclude).toEqual(["drafts/**", "*.map"]);
  });

  it("keeps the state file inside server-dir", () => {
    expect(() => readInputs(reader({ ...base, "state-file": "../state.json" }))).toThrow(
      /state-file/,
    );
    expect(readInputs(reader({ ...base, "state-file": ".state" })).stateFile).toBe(".state");
  });
});
