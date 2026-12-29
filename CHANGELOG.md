# Changelog

All notable changes to this project are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## 0.1.1

- Clearer error and documentation when `tls-ca` is missing part of the certificate chain.

## 0.1.0

First public version.

- Incremental FTP / FTPS deployment driven by a state file stored on the server.
- Never deletes a file it did not deploy; adopts servers that already hold content.
- TLS verification on by default, with `tls-servername` and `tls-ca` for hosts whose certificate
  is issued for another name or sent without its intermediates.
- Reconnects and retries on dropped connections; saves its progress when a deployment fails.
- Optional encryption of the state file (`state-key`).
- `dry-run`, `force`, `delete`, job summary and outputs.
