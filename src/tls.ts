import tls from "node:tls";
import type { Inputs } from "./inputs";

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

export function splitPemCertificates(pem: string): string[] {
  return pem.match(PEM_CERTIFICATE) ?? [];
}

function defaultCertificateAuthorities(): string[] {
  // Honours NODE_EXTRA_CA_CERTS and --use-system-ca, unlike the static `tls.rootCertificates`.
  return typeof tls.getCACertificates === "function"
    ? tls.getCACertificates("default")
    : [...tls.rootCertificates];
}

/**
 * TLS options for the control and data connections. Verification is on by default; the two
 * escape hatches below fix the usual shared-hosting problems without turning it off:
 *  - `tls-servername`: the certificate is issued for another name than the FTP host name;
 *  - `tls-ca`: the server does not send its intermediate certificates, or is self-signed.
 */
export function buildTlsOptions(inputs: Inputs): tls.ConnectionOptions | undefined {
  if (inputs.protocol === "ftp") return undefined;

  const options: tls.ConnectionOptions = {
    rejectUnauthorized: inputs.tlsVerify,
    minVersion: "TLSv1.2",
  };
  if (inputs.tlsServername !== undefined) options.servername = inputs.tlsServername;
  if (inputs.tlsCa !== undefined) {
    const extra = splitPemCertificates(inputs.tlsCa);
    if (extra.length === 0) {
      throw new Error('Input "tls-ca" does not contain any PEM certificate.');
    }
    // Added to the default trust store, not replacing it.
    options.ca = [...defaultCertificateAuthorities(), ...extra];
  }
  return options;
}
