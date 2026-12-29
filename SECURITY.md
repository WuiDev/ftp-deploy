# Security policy

## Supported versions

Security fixes are released for the latest version only.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: **Security → Report a vulnerability** on this repository
(<https://github.com/WuiDev/ftp-deploy/security/advisories/new>).

Include what you found, how to reproduce it and the version of the action. You should get a first
answer within a week.

## Scope

This action receives FTP credentials and writes to remote servers. Reports are especially welcome
about anything that could:

- expose the password or the content of `state-key`, in logs or elsewhere;
- make the action upload or delete files outside `server-dir`;
- make the action delete files it did not deploy;
- weaken TLS verification when it is not explicitly disabled.
