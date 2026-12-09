# Rules and business policies from the command line

A rule change goes through four commands: read what a run is scored against,
replay the candidate against recorded traffic before enforcing it, run the
policy's fixtures, and push the reviewed documents to the workspace. The README
summarises them under
[Rules and business policies](../README.md#rules-and-business-policies); this
page is the reference — scopes, file layout, exit codes and the CI snippets.

## Inspecting rules (`vericto rules`)

See what a `check` run is actually scored against, without opening the
dashboard — useful when a CI failure only shows a rule code and you want the
full picture (name, severity, resolved action, AST condition):

```bash
vericto rules list                 # every active + inactive rule in the workspace
vericto rules list --active-only   # skip disabled rules
vericto rules show VERICTO-001     # full detail, including the AST condition
vericto rules list --format json   # machine-readable, for scripting
```

Both are read-only and use the same `ci_dryrun:execute`-scoped API key as
`check` — no extra scope or setup needed. Neither spends the monthly CLI
check allowance.

## Simulating a rule change (`vericto rules simulate`)

Before you enforce a new or tightened rule, replay up to the last 30 days of the
workspace's recorded traffic with it and see which legitimate flows it would
have blocked. Nothing runs against your database and nothing is blocked; the
backend decrypts and evaluates the recorded queries and returns masked samples
only.

```yaml
# .vericto/rules/orders.yaml
rules:
  - name: protect-orders-delete
    code: CUSTOM-004          # omit for a new rule
    severity: high
    dialect: postgres
    ast_condition_yaml: |
      rule: protect-orders-delete
      node_type: DeleteStmt
      condition:
        relation: "shop_order"
standard:
  - code: VERICTO-050
    severity: high
```

```bash
vericto rules simulate .vericto/rules/orders.yaml --days 30 --fail-on-break 0
vericto rules simulate rules.yaml --strict           # Inconclusive fails too
vericto rules simulate rules.yaml --format json      # the API response, for PR comments
```

It needs an API key with the **`rules:simulate`** scope (create it in the
dashboard; it is never a default), on Builder or above. Exit codes: `0` Pass or
Warn, `1` Fail (more legitimate flows would break than `--fail-on-break`; with
`--strict`, also Inconclusive), `2` bad file or rejected candidate, `3` key,
scope or plan, `4` backend (also another simulation already running, or
`--wait`, default `15m`, running out). The file may also be JSON with the same
keys.

In GitHub Actions, on the PRs that change rule files:

```yaml
- name: Simulate changed rule files against 30 days of production
  env:
    VERICTO_API_KEY: ${{ secrets.VERICTO_SIMULATE_KEY }}   # scope rules:simulate
  run: |
    for f in $(git diff --name-only origin/${{ github.base_ref }}... -- .vericto/rules/); do
      npx -y @vericto/vericto-cli rules simulate "$f" --days 30 --fail-on-break 0
    done
```

(`fetch-depth: 0` on checkout is needed for the diff.)

## Testing business policies (`vericto rules test`)

Business policies are custom rules written as policy documents, one YAML file
each, kept in the repository and reviewed like code. Their fixtures (a SQL
statement plus the expected outcome) run in the Vericto backend's evaluator,
the same one that enforces the policy; nothing is evaluated on your machine.

```text
.vericto/policies/no-bulk-refunds.yaml         a policy document (its own `tests:` run too)
.vericto/policies/tests/no-bulk-refunds.yaml   more fixtures for it (optional)
```

```bash
vericto rules test                                     # every .vericto/policies/*.yaml|*.yml
vericto rules test .vericto/policies/no-bulk-refunds.yaml other/policies/
vericto rules test --dialect mysql                     # for fixtures that name no dialect
vericto rules test --format json                       # the API response, for scripting
```

Paths are files or directories (a directory contributes its `*.yaml`/`*.yml`
files, not its subdirectories). The fixtures of `<dir>/<name>.yaml` are read
from `<dir>/tests/<name>.yaml` (or `.yml`) and sent with it. In a directory, a
fixtures file with no document of the same name, or two documents with the same
name (`a.yaml` and `a.yml`), is an error, so fixtures never silently stop
running. Run it from the repository root; the paths in the report are relative
to it.

For each document the report shows the checker's errors and warnings (with the
key and offset), then every fixture: `PASS`, `FAIL` with the expected and the
actual outcome (and their reasons), or `SKIP` with the reason (a fixture that
needs a later phase). The `--dialect` default follows `check`: the flag, then
`default_dialect` in `.vericto.toml`, then the user config, then `postgres`.

It uses the same `ci_dryrun:execute` API key as `check` and does **not** spend
the monthly CLI check allowance (the endpoint has its own rate limit; a `429`
is retried after its `Retry-After`). One run takes at most 50 documents, 500
fixtures and 64 KiB per document or fixtures file; a larger run is refused
before anything is sent (split the paths over several runs).

Exit codes: `0` every fixture passed (skipped ones do not fail the run), `1` a
fixture failed or a document is invalid, `2` bad paths, a run over the limits or
a request the backend refused, `3` key or scope (also: business policy tests
are not enabled for the workspace), `4` backend or network.

## Applying business policies (`vericto policies apply`)

Push the repository's policy documents to the workspace, typically from the CI
job of the main branch after the PR that changed them was reviewed:

```bash
vericto policies apply --dry-run      # validate and show what would change; writes nothing
vericto policies apply                # every .vericto/policies/*.yaml|*.yml
vericto policies apply .vericto/policies/no-bulk-refunds.yaml --format json
```

Each document is sent with its path in the repository (relative to the root,
`/` separators), so run it from the repository root; a file outside it is
refused. The backend matches policies to the workspace's custom rules by name
(the document's `rule:` key) and applies all of them or none: if any document
is invalid, it lists the errors per document (with the checker's key and
offset) and nothing is written. On success it prints, per policy, `created`,
`updated` or `unchanged`, the rule code and the version. It never deletes a
policy, even one whose file was removed; disable or delete those in the
dashboard. Fixtures files in `tests/` are not policies and are not sent.

It needs an API key with the **`policies:write`** scope (granted on the API
keys page, never a default) whose creator is an admin or owner of the
workspace; a critical policy or a change that loosens one (`exempt`, `mode:
monitor`) needs the owner.

Exit codes: `0` applied (or, with `--dry-run`, valid), `1` a document is
invalid (nothing was written), `2` bad paths or a request the backend refused,
`3` key, scope or role (also: business policies are not enabled for the
workspace), `4` backend or network. After a `4` without `--dry-run` the CLI
cannot know whether the write happened; the request is idempotent, so run it
again.

```yaml
# GitHub Actions: test on every PR, apply on main
- name: Test business policies
  env:
    VERICTO_API_KEY: ${{ secrets.VERICTO_API_KEY }}            # scope ci_dryrun:execute
  run: npx -y @vericto/vericto-cli rules test
- name: Apply business policies
  if: github.ref == 'refs/heads/main'
  env:
    VERICTO_API_KEY: ${{ secrets.VERICTO_POLICIES_KEY }}       # scope policies:write
  run: npx -y @vericto/vericto-cli policies apply
```
