import { describe, expect, it } from "vitest";
import { parseState, type State, StateError, serializeState } from "../../src/state";

const state: State = {
  version: 1,
  generatedAt: "2026-01-01T00:00:00.000Z",
  files: {
    "b/page.html": { size: 12, sha256: "bb" },
    "a.txt": { size: 3, sha256: "aa" },
  },
};

function expectStateError(run: () => unknown, recoverable: boolean): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(StateError);
    expect((error as StateError).recoverable).toBe(recoverable);
    return;
  }
  throw new Error("expected a StateError");
}

describe("plain state", () => {
  it("round-trips", () => {
    expect(parseState(serializeState(state))).toEqual(state);
  });

  it("is written with sorted paths, for stable diffs", () => {
    const text = serializeState(state).toString("utf8");
    expect(text.indexOf("a.txt")).toBeLessThan(text.indexOf("b/page.html"));
  });

  it("is still readable when a key is configured later", () => {
    expect(parseState(serializeState(state), "key")).toEqual(state);
  });
});

describe("encrypted state", () => {
  it("round-trips and hides the file names", () => {
    const encrypted = serializeState(state, "correct horse");
    expect(encrypted.toString("utf8")).not.toContain("page.html");
    expect(parseState(encrypted, "correct horse")).toEqual(state);
  });

  it("produces a different ciphertext every time", () => {
    expect(serializeState(state, "k").equals(serializeState(state, "k"))).toBe(false);
  });

  it("refuses a wrong key, a missing key and a tampered file, without falling back", () => {
    const encrypted = serializeState(state, "right");
    expectStateError(() => parseState(encrypted, "wrong"), false);
    expectStateError(() => parseState(encrypted), false);

    const envelope = JSON.parse(encrypted.toString("utf8"));
    const data = Buffer.from(envelope.encrypted.data, "base64");
    data[0] = (data[0] ?? 0) ^ 0xff;
    envelope.encrypted.data = data.toString("base64");
    expectStateError(() => parseState(Buffer.from(JSON.stringify(envelope)), "right"), false);
  });
});

describe("untrusted content", () => {
  const withFiles = (files: unknown): Buffer => Buffer.from(JSON.stringify({ version: 1, files }));

  it.each(["../outside.txt", "/etc/passwd", "a/../../b", "x\r\nDELE y"])(
    "rejects the unsafe path %j",
    (path) =>
      expectStateError(() => parseState(withFiles({ [path]: { size: 1, sha256: "x" } })), true),
  );

  it("treats garbage as recoverable", () => {
    expectStateError(() => parseState(Buffer.from("<html>404</html>")), true);
    expectStateError(() => parseState(Buffer.from("[]")), true);
    expectStateError(() => parseState(withFiles({ "a.txt": { size: "1" } })), true);
  });

  it("refuses a state written by a newer format", () => {
    expectStateError(
      () => parseState(Buffer.from(JSON.stringify({ version: 2, files: {} }))),
      false,
    );
  });
});
