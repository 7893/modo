# Contributing to MODO

Thanks for helping improve MODO. Contributions should remain reproducible without
requiring access to the maintainers' infrastructure.

## Development principles

- Never commit credentials, production addresses, tunnel identifiers, or private
  node inventories.
- Keep every first-party source file at or below 400 physical lines. Generated
  output and vendored dependencies are exempt.
- Keep Oracle MySQL HeatWave integration behind environment configuration.
- Unit tests must not connect to real nodes, databases, or Cloudflare accounts.
- Preserve unrelated worktree changes and document behavior changes.

## Local setup

Local ingest bridge:

```bash
cd bridge
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
pytest -v tests/
```

The Python test suite uses mocks and fixtures. A local MySQL installation is not
required.

Edge Worker:

```bash
cd edge-app
pnpm install --frozen-lockfile
cp .dev.vars.example .dev.vars
pnpm run cf-typegen
pnpm run typecheck
pnpm test
pnpm exec wrangler deploy --dry-run
```

Do not edit `worker-configuration.d.ts`; it is generated and ignored.

## Node configuration

Copy `bridge/config/nodes.json.example` to `bridge/config/nodes.json`, then
replace the sample entries with nodes you control. The local file is ignored by
Git.

## Pull requests

Before opening a pull request:

1. Run `python scripts/check_source_file_lines.py`.
2. Run `sh -n collector/vm-metrics-linux.sh collector/vm-metrics-freebsd.sh`.
3. Run the Python bridge test suite (`pytest -v tests/`).
4. Run `pnpm run cf-typegen`, `pnpm run typecheck`, `pnpm test`, and Wrangler dry run.
5. Confirm `git diff --check` is clean and review the diff for secrets or environment-specific identifiers.

Keep pull requests focused and explain any schema or operational changes.
