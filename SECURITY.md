# Security Policy

## Supported version

Security fixes target the current `main` branch until versioned releases define
a broader support policy.

## Reporting a vulnerability

Do not open a public issue for suspected vulnerabilities or exposed
credentials. Use the repository's private GitHub Security Advisory reporting
channel and include:

- the affected component and revision;
- reproduction steps or a minimal proof of concept;
- expected impact;
- any suggested mitigation.

Do not include live credentials, private keys, production hostnames, or complete
node inventories in the report. Treat any discovered credential as compromised.

## Secret handling

MODO expects secrets to be injected at runtime:

- bridge database and bearer token settings belong in an ignored `.env` or
  `bridge/.ingest_token` on the aggregator host;
- node region inventories belong in an ignored `bridge/config/nodes.json`;
- local Worker overrides belong in an ignored `edge-app/.dev.vars`;
- production Worker credentials and Hyperdrive bindings are managed in
  Cloudflare and CI secret storage.

Only placeholder values belong in example files. Never commit database
passwords, bearer tokens, SSH keys, tunnel credentials, or production IP
inventories.

## Deployment boundary

Database writes stay strictly inside the private network: `bridge/src/ingest_server.py`
listens only on `127.0.0.1` and requires a bearer token from Vector. The public
Cloudflare Worker connects through Cloudflare Hyperdrive using a strictly
read-only (`SELECT` only) MySQL account and never accepts write requests.

Automated tests must use mocks or disposable infrastructure owned by the person
running the test. Project tests must never connect to a production environment.

## If a secret is committed

1. Revoke or rotate it immediately.
2. Remove it from the current tree.
3. Rewrite or replace the affected Git history before public distribution.
4. Review forks, CI logs, artifacts, and deployment systems for exposure.
5. Document the incident without copying the secret value.
