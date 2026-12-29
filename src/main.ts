import * as core from "@actions/core";
import { type DeployResult, deploy } from "./deploy";
import { readInputs } from "./inputs";
import type { Logger } from "./logger";

const logger: Logger = {
  info: (message) => core.info(message),
  warning: (message) => core.warning(message),
  debug: (message) => core.debug(message),
};

/** Turns the usual failures into something the user can act on. */
function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? "";

  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") {
    return `${message}\nThe server certificate is valid for another host name than the one in "server". Set "tls-servername" to the name the certificate is issued for (shown above), or use that name as "server".`;
  }
  if (code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || code === "UNABLE_TO_GET_ISSUER_CERT_LOCALLY") {
    return `${message}\nThe server did not send its full certificate chain. Put the missing intermediate certificate(s), in PEM format, in the "tls-ca" input.`;
  }
  if (code === "UNABLE_TO_GET_ISSUER_CERT") {
    return `${message}\nThe certificate chain is still incomplete: "tls-ca" must contain every certificate between the server certificate and a root that Node.js trusts. Add the issuer of the last certificate you provided (often a cross-signed root).`;
  }
  if (code === "DEPTH_ZERO_SELF_SIGNED_CERT" || code === "SELF_SIGNED_CERT_IN_CHAIN") {
    return `${message}\nThe server uses a self-signed certificate. Put that certificate, in PEM format, in the "tls-ca" input to trust it.`;
  }
  if (code === "CERT_HAS_EXPIRED") {
    return `${message}\nThe server certificate has expired: this has to be fixed on the server.`;
  }
  if (code === "ENOTFOUND") {
    return `${message}\nThe host name in "server" could not be resolved.`;
  }
  if (/^530\b/.test(message)) {
    return `${message}\nThe server rejected the user name or the password.`;
  }
  return message;
}

async function writeSummary(result: DeployResult): Promise<void> {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const title = result.dryRun ? "FTP deploy (dry run)" : "FTP deploy";
  const verb = result.dryRun ? "would be" : "";
  core.summary.addHeading(title, 3).addTable([
    [
      { data: `Uploaded ${verb}`.trim(), header: true },
      { data: `Deleted ${verb}`.trim(), header: true },
      { data: "Unchanged", header: true },
    ],
    [String(result.uploaded.length), String(result.deleted.length), String(result.unchanged)],
  ]);
  const changes = [
    ...result.uploaded.map((path) => `+ ${path}`),
    ...result.deleted.map((path) => `- ${path}`),
  ];
  if (changes.length > 0) {
    const shown = changes.slice(0, 200);
    if (changes.length > shown.length) shown.push(`… and ${changes.length - shown.length} more`);
    core.summary.addCodeBlock(shown.join("\n"), "diff");
  }
  await core.summary.write();
}

async function run(): Promise<void> {
  try {
    const inputs = readInputs((name) => core.getInput(name, { trimWhitespace: false }));
    if (inputs.password !== "") core.setSecret(inputs.password);
    if (inputs.stateKey !== undefined) core.setSecret(inputs.stateKey);

    const result = await deploy(inputs, logger);

    core.setOutput("changed", String(result.changed));
    core.setOutput("first-deploy", String(result.firstDeploy));
    core.setOutput("uploaded", String(result.uploaded.length));
    core.setOutput("deleted", String(result.deleted.length));
    core.setOutput("unchanged", String(result.unchanged));
    await writeSummary(result);
  } catch (error) {
    core.setFailed(explain(error));
  }
}

void run();
