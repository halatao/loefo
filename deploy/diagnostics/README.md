# Hosted Loefo diagnostics

The public collector accepts `POST https://loefo-diagnostics.ondrej-halata.workers.dev/v1/diagnostics`. It runs as the `loefo-diagnostics` Cloudflare Worker. Its sole binding, `DB`, targets the dedicated `loefo-diagnostics` D1 database. Fresh Browser and Desktop installations enable reporting by default from 0.6.10. [Client settings and opt-out](../../docs/diagnostic-reports.md#control-diagnostic-reporting)

## Operate the collector

Run the local SQLite, HTTP and signed-token tests with Node 22.13 or later.

```sh
node --test deploy/diagnostics/worker.test.mjs
```

In the publisher's Cloudflare account, apply `schema.sql` to the dedicated D1 database before the first upload. The script is idempotent. Upload `worker.mjs` as an ES module with the D1 binding named `DB`, compatibility date `2025-11-17`, and Worker observability disabled. Enable the Worker's `workers.dev` subdomain, disable version preview URLs, and configure the hourly cron `17 * * * *`. For an update, preserve the database and binding. A separate account needs its own Worker URL. [Cloudflare Worker upload API](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/) · [D1 batch semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

The Worker validates each 1 KiB request against the public six-field schema. SQLite commits the ID, count and metadata together. One UUID reused with identical fields receives 204 and one reused with different fields receives 409. It accepts up to 600 valid-schema submissions per minute and retains at most 100,000 batches. Thirty-day-old batches disappear from active summaries immediately and the hourly job removes them from the table. Cloudflare also applies its own platform quotas, security processing and D1 backup retention. There is no request body logging in the Worker.

## Connect the GitHub workflow

The private endpoints require a GitHub Actions OIDC bearer token with the audience `loefo-diagnostics`. The Worker verifies the signature against the GitHub issuer and checks the immutable repository and owner IDs, workflow path, branch, event and token lifetime. It accepts `.github/workflows/diagnostics.yml` in `halatao/loefo` on `refs/heads/main`. Give the trusted workflow `id-token: write`. Grant `issues: write` only to its publishing job. The GitHub App installation token stays in GitHub Actions. [GitHub Actions OIDC reference](https://docs.github.com/en/actions/reference/security/oidc)

* `GET /v1/triage?version=x.y.z` returns the occurrence count and latest receipt timestamp for the acknowledged desktop sequence failure. The `due` flag includes production cooldowns and pending publication lookups, allowing a scheduled job to skip downloading and building a fixture when there is no work.
* `POST /v1/triage/claim` takes the version, a 64-digit lowercase SHA-256 build fingerprint, and an optional scope. It returns a lease bound to the workflow run and attempt, an existing issue number, or an instruction to wait or reconcile an ambiguous publication.
* `POST /v1/triage/result` accepts a result from the owner of the lease. A GitHub create requires a successful transition to `posting` first. A crash or lost GitHub acknowledgement permits a marker lookup after an hour. Recording an existing issue number completes delivery.

Scheduled and manually dispatched runs use the production scope. A manual or main-branch push acceptance run may use the isolated `acceptance` scope only for version `0.6.7`. Test and production issue markers and their persistent delivery records are independent. Healthy builds require both a day of cooldown and a new signal before another reproduction. The Worker restricts each scope to one publishing state shared across workflow runs.
