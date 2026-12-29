# FTP Deploy

[![CI](https://github.com/WuiDev/ftp-deploy/actions/workflows/ci.yml/badge.svg)](https://github.com/WuiDev/ftp-deploy/actions/workflows/ci.yml)
[![CodeQL](https://github.com/WuiDev/ftp-deploy/actions/workflows/codeql.yml/badge.svg)](https://github.com/WuiDev/ftp-deploy/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A GitHub Action that deploys a folder to an FTP or FTPS server: shared hosting, a NAS, anything
that only speaks FTP.

- **Incremental.** Only new and changed files are uploaded; files you removed are deleted.
- **Safe on a server that already has content.** The action only ever deletes files that it
  deployed itself. Uploads, user content and hosting-provider folders are never touched.
- **TLS verified by default**, with targeted fixes for the certificate problems shared hosts
  usually have, so you do not have to turn verification off.
- **Resilient.** Dropped connections are retried; a deployment that fails halfway resumes where
  it stopped on the next run.
- **Predictable.** A dry-run mode, a job summary listing every change, and outputs you can use
  in later steps.

> [!NOTE]
> Version 0.x: the inputs may still change before 1.0. Pin an exact version.

## Usage

```yaml
name: Deploy
on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      - uses: WuiDev/ftp-deploy@v0.1.1
        with:
          server: ${{ secrets.FTP_SERVER }}
          username: ${{ secrets.FTP_USERNAME }}
          password: ${{ secrets.FTP_PASSWORD }}
          local-dir: ./dist/
          server-dir: public_html/
```

Run it once with `dry-run: true` to see what would happen before letting it change anything.

## Inputs

| Input            | Default                          | Description                                                                                 |
| ---------------- | -------------------------------- | ------------------------------------------------------------------------------------------- |
| `server`         | _required_                       | Host name or IP address of the FTP server.                                                  |
| `username`       | _required_                       | FTP user name.                                                                              |
| `password`       | _required_                       | FTP password. Always pass it from a secret.                                                 |
| `port`           | `21` (`990` for `ftps-implicit`) | Server port.                                                                                |
| `protocol`       | `ftps`                           | `ftps` (explicit TLS), `ftps-implicit`, or `ftp` (unencrypted, discouraged).                |
| `local-dir`      | `./`                             | Folder to deploy, relative to the workspace.                                                |
| `server-dir`     | `./`                             | Destination folder on the server. Created if missing.                                       |
| `exclude`        | see below                        | Glob patterns to leave out, one per line, relative to `local-dir`.                          |
| `delete`         | `true`                           | Delete from the server the files deployed by a previous run that are gone from `local-dir`. |
| `dry-run`        | `false`                          | Only report what would be uploaded and deleted.                                             |
| `force`          | `false`                          | Upload every file again, even when unchanged.                                               |
| `state-file`     | `.ht-ftp-deploy-state.json`      | Name of the file, stored in `server-dir`, that records what was deployed.                   |
| `state-key`      |                                  | Secret used to encrypt the state file.                                                      |
| `tls-verify`     | `true`                           | Verify the server certificate.                                                              |
| `tls-servername` |                                  | Host name the certificate is issued for, when it differs from `server`.                     |
| `tls-ca`         |                                  | Extra trusted certificates (PEM): missing intermediates or a self-signed certificate.       |
| `timeout`        | `30`                             | Seconds without network activity before a connection is considered lost.                    |
| `retries`        | `3`                              | Reconnect-and-retry attempts after a dropped connection or a transient server error.        |

Default `exclude` (setting the input replaces the list):

```
**/.git*
**/.git*/**
**/node_modules/**
**/.DS_Store
```

## Outputs

| Output         | Description                                                              |
| -------------- | ------------------------------------------------------------------------ |
| `changed`      | `true` if anything was (or, in a dry run, would be) uploaded or deleted. |
| `first-deploy` | `true` if no deployment state was found on the server.                   |
| `uploaded`     | Number of files uploaded.                                                |
| `deleted`      | Number of files deleted.                                                 |
| `unchanged`    | Number of files already up to date.                                      |

## How it works

FTP has no reliable way to ask a server for the checksum of a file. So after each deployment the
action writes a small **state file** in `server-dir`, listing the path, size and SHA-256 of every
file it deployed. On the next run it compares your local files with that list:

| Local file | In the state file | Action                          |
| ---------- | ----------------- | ------------------------------- |
| present    | absent            | upload                          |
| present    | different hash    | upload                          |
| present    | same hash         | nothing                         |
| absent     | present           | delete (unless `delete: false`) |
| absent     | absent            | **nothing, ever**               |

The last line is the important one. A file that is on the server but not in the state file was
not put there by this action, so it is never deleted: not on the first deployment, not later.
Directories are removed only when they are empty.

### First deployment on a server that already has files

When there is no state file, every local file is uploaded (overwriting files of the same name)
and nothing is deleted. From then on, the action manages exactly the files it uploaded.

### When things go wrong

- A lost connection or a transient `4xx` reply triggers a reconnection and a retry, up to
  `retries` times. Wrong passwords and certificate errors fail immediately.
- If the deployment still fails halfway, the state file is saved with what was done so far. The
  next run uploads only what is missing.
- If the state file is unreadable (corrupted, or replaced by something else), it is ignored with
  a warning and the run behaves like a first deployment: everything is uploaded, nothing deleted.
- Deploying an empty `local-dir` is refused. It is almost always a wrong path or a failed build,
  and it would otherwise delete the whole site.

## TLS

The connection uses explicit FTPS by default and the server certificate is verified like a
browser would. On shared hosting this often fails for one of two reasons, and neither requires
disabling verification.

**The certificate is issued for another name.** You connect to `ftp.example.com`, but the
certificate belongs to the hosting provider's machine, for example `server42.host.net`. The error
message lists the names the certificate is valid for. Set:

```yaml
tls-servername: server42.host.net
```

**The server does not send its intermediate certificates.** The error is
`unable to verify the first certificate`. Give the missing certificates to the action:

```yaml
tls-ca: ${{ vars.FTP_INTERMEDIATE_CA }}
```

`tls-ca` must hold **every** certificate missing between the server certificate and a root that
Node.js already trusts: usually one intermediate, sometimes also a cross-signed root. If the error
becomes `unable to get issuer certificate`, one more certificate is missing: repeat the step below
on the certificate you just added.

To find a missing certificate, read the "CA Issuers" address from the certificate below it and
download it:

```sh
openssl s_client -connect ftp.example.com:21 -starttls ftp </dev/null 2>/dev/null \
  | openssl x509 -noout -text | grep 'CA Issuers'
curl -s http://…/issuer.crt | openssl x509 -inform DER -outform PEM > issuer.pem
openssl x509 -in issuer.pem -noout -text | grep 'CA Issuers'   # next one up, if any
```

Certificate authorities such as Let's Encrypt issue from several intermediates and may switch
at any renewal: add all the intermediates of the same family to stay ahead of it.

Certificates are public: a repository _variable_ is fine, it does not need to be a secret.
`tls-ca` also accepts a self-signed certificate, for a NAS or a development server.

`tls-verify: false` exists as a last resort. The connection is still encrypted, but nothing
proves you are talking to your server, so a network attacker could capture the password.

## The state file

The state file lists the paths of your deployed files. If `server-dir` is served on the web, that
list could be downloaded by anyone who guesses its name, which matters if some of your pages are
meant to be unlisted.

- The default name starts with `.ht`. Apache-compatible servers, which is what most shared hosts
  run, refuse to serve such files in their default configuration. Check yours:
  `curl -I https://example.com/.ht-ftp-deploy-state.json` should answer `403`.
- On nginx, add `location ~ /\.ht { deny all; }` if it is not already there.
- Or set `state-key` to a long random secret: the state file is then encrypted (AES-256-GCM, key
  derived with scrypt) and reveals nothing. Use a dedicated secret, not the FTP password. If you
  lose the key, delete the state file from the server; the next run redeploys everything.

## Security

- The action runs with your FTP password. Pin it to a full commit SHA, or at least to an exact
  version, and let Dependabot propose updates:

  ```yaml
  - uses: WuiDev/ftp-deploy@<full commit SHA> # v0.1.1
  ```

- The bundle in `dist/` is checked in CI to be exactly what the sources build, and each release
  carries a build provenance attestation:
  `gh attestation verify dist/index.cjs --repo WuiDev/ftp-deploy`.
- Paths read back from the state file are validated before use, so a tampered state file cannot
  make the action delete anything outside `server-dir`.
- Passwords are never written to the log, including in debug mode.

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Coming from SamKirkland/FTP-Deploy-Action

Most inputs keep the same name and meaning: `server`, `username`, `password`, `port`,
`protocol`, `local-dir`, `server-dir`, `exclude`, `dry-run`.

| There                           | Here                                                            |
| ------------------------------- | --------------------------------------------------------------- |
| `protocol: ftps-legacy`         | `protocol: ftps-implicit` (`ftps-legacy` is still accepted)     |
| `state-name`                    | `state-file`                                                    |
| `security: loose` (the default) | certificates are verified by default; see [TLS](#tls)           |
| `timeout` in milliseconds       | `timeout` in seconds                                            |
| `log-level: verbose`            | re-run the job with debug logging enabled                       |
| `dangerous-clean-slate`         | not available: the action never deletes files it did not deploy |

The state file format is different. The first run with this action does not find its own state
and behaves like a first deployment: every file is uploaded again and nothing is deleted. You can
then remove the old `.ftp-deploy-sync-state.json` from the server.

## Limitations

- FTP and FTPS only. SFTP is a different protocol and is not supported.
- One connection, files sent one after the other.
- Empty directories are not deployed.
- File names containing backslashes or control characters are refused.

## Development

```sh
npm ci
npm run all                         # lint, type-check, unit tests, build
./scripts/ftp-test-server.sh start  # pure-ftpd with TLS in Docker, on 127.0.0.1:2121
npm run test:integration
./scripts/ftp-test-server.sh stop
```

`dist/` is committed: run `npm run build` and commit the result whenever `src/` or a runtime
dependency changes. CI fails if it is out of date.

## License

[MIT](LICENSE). Built on [basic-ftp](https://github.com/patrickjuchli/basic-ftp).
