import tls from "node:tls";
import { describe, expect, it } from "vitest";
import { readInputs } from "../../src/inputs";
import { buildTlsOptions, splitPemCertificates } from "../../src/tls";

const inputs = (extra: Record<string, string> = {}) =>
  readInputs(
    (name) => ({ server: "ftp.example.com", username: "u", password: "p", ...extra })[name] ?? "",
  );

const PEM = (body: string) => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;

describe("buildTlsOptions", () => {
  it("verifies certificates by default, with the default trust store", () => {
    const options = buildTlsOptions(inputs());
    expect(options).toMatchObject({ rejectUnauthorized: true, minVersion: "TLSv1.2" });
    expect(options?.ca).toBeUndefined();
    expect(options?.servername).toBeUndefined();
  });

  it("is absent for plain FTP", () => {
    expect(buildTlsOptions(inputs({ protocol: "ftp" }))).toBeUndefined();
  });

  it("checks the certificate against tls-servername when given", () => {
    expect(buildTlsOptions(inputs({ "tls-servername": "host.example.net" }))?.servername).toBe(
      "host.example.net",
    );
  });

  it("adds tls-ca to the default trust store instead of replacing it", () => {
    const ca = buildTlsOptions(inputs({ "tls-ca": `${PEM("AAA")}\nnoise\n${PEM("BBB")}` }))?.ca;
    expect(Array.isArray(ca)).toBe(true);
    const list = ca as string[];
    expect(list.length).toBeGreaterThanOrEqual(tls.rootCertificates.length + 2);
    expect(list.slice(-2)).toEqual([PEM("AAA"), PEM("BBB")]);
  });

  it("rejects a tls-ca without any certificate", () => {
    expect(() => buildTlsOptions(inputs({ "tls-ca": "not a certificate" }))).toThrow(/tls-ca/);
  });

  it("only disables verification when asked explicitly", () => {
    expect(buildTlsOptions(inputs({ "tls-verify": "false" }))?.rejectUnauthorized).toBe(false);
  });
});

describe("splitPemCertificates", () => {
  it("extracts each certificate block", () => {
    expect(splitPemCertificates(`${PEM("A")}${PEM("B")}`)).toEqual([PEM("A"), PEM("B")]);
    expect(splitPemCertificates("")).toEqual([]);
  });
});
