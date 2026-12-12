# Reporting failures and wasted operations

## What a maintainer can run locally

The pilot takes a worker's Desktop RPC trace as input. For each complete request and response it checks two signatures. One captures the old case where all keyboard steps were acknowledged and Loefo still returned the generic unknown-outcome error. The other counts possible extra reads following an input. An agent can legitimately inspect a changed window, wait for a page or request a different part of a document. The latter count is evidence for an experiment.

The output contains fixed finding names and aggregate counts. Job identifiers are used locally to correlate events. Raw traces can include information about the user's work and belong on the machine that collected them.

From the repository root, pass the trace to the analyzer and its output to the publisher. This command works offline. It prints the proposed issue or reports that no confirmed error was found.

```sh
node scripts/triage-desktop-trace.mjs /path/to/trace.jsonl | node scripts/publish-diagnostic-issue.mjs
```

In a trusted maintainer job, the same publisher accepts `--publish --confirmed-current-build` after reproduction on the build being maintained. Configure `GITHUB_TOKEN` for the bot's installation and set `LOEFO_ISSUE_BOT_LOGIN` to its GitHub login, including `[bot]`. The publisher checks the identity and looks for its own marker on open and closed issues before filing in the public `halatao/loefo` repository. Serialize publishing jobs for the repository. If a create request loses its response, check the repository before retrying. Historical traces belong in preview mode. The local analyzer and publisher run only when invoked. [Analyzer](../scripts/triage-desktop-trace.mjs) · [Publisher](../scripts/publish-diagnostic-issue.mjs)

## Control diagnostic reporting

New installations of Loefo Browser and Desktop from 0.6.10 send background counts of the events below to the publisher. The installer configures the destination locally. Only a matching operation queues a report. An upgrade from 0.6.9 keeps the previous setting, including the original off state. Reinstalling with the same retained settings also preserves a disabled or custom destination.

To opt out during installation, use `./install.sh codex --no-reporting` on Linux or `.\loefo.exe install --channel preview --no-reporting` on Windows. For a Windows source installation use `-NoReporting` with `scripts/setup.ps1`. After installation, run the command you need as the same OS user who runs Loefo. The change applies to a running host.

```sh
~/.local/bin/loefo-desktop reporting status
~/.local/bin/loefo-desktop reporting disable
~/.local/bin/loefo-desktop reporting enable
```

On Windows use `loefo.exe reporting` with the same arguments. The default destination is `https://loefo-diagnostics.ondrej-halata.workers.dev/v1/diagnostics`. To send to your own service, pass its URL to `reporting enable`. In a Browser source checkout run `npm run build` and use `node scripts/cli.mjs reporting`. Desktop stores the setting for the local OS user. Browser profiles attached to the same native host state directory share its setting. For ephemeral workers, provision the setting on creation or persist the user's state directory. Disabling discards pending batches. A collector may already have accepted a batch in flight.

| Component | Signal sent |
|---|---|
| Desktop | The driver acknowledged every sequence step and the tool still returned a generic unknown outcome. |
| Desktop | Within five seconds of an input, the agent requested another full read of the same focused window and process after the receipt already included one. A second read may still have been useful. |
| Desktop | The driver became unavailable, disconnected or reported an incompatible version. |
| Browser | An active request to the extension failed with a connection, protocol or timeout error. |

The six wire fields are `schemaVersion`, `batchId`, `component`, `version`, `rule` and `count`. Each batch gets a random ID to recognize retries. There is no installation identifier. Text, URLs visited, window titles, screenshots, credentials and model conversations stay out of the report. The client's queue holds up to 32 batches. A running host retries temporary failures with backoff and also resumes queued work at startup. Batches expire after seven days or 24 attempts. Delivery is best effort. [Client](../src/host/reporting-client.ts) · [Privacy notice](privacy.md)

## How reports reach GitHub

The publisher's HTTPS endpoint validates the six fields and commits each batch to Cloudflare D1 before acknowledging it. A GitHub Actions workflow on the repository's main branch authenticates to the collector with a short-lived OpenID Connect token. The collector grants one reproduction job for an eligible signal and remembers the result between workflow runs. The job checks the desktop sequence on Linux and the GitHub Actions App files an issue when the fixture reproduces the error. Transport failures and possible redundant reads contribute to counts for investigation. Consumer installations need no GitHub account or credentials. [Repository workflow](../.github/workflows/diagnostics.yml) · [GitHub Actions App tokens](https://docs.github.com/en/actions/concepts/security/github_token)

The workflow checks current reports hourly. Its `historical_acceptance` mode uses the signed 0.6.7 release. It sends End and Ctrl+Shift+S to Mousepad in an isolated X11 session, checks that the Save As dialog opened, and reads the actual MCP receipt. The current diagnostic client reports that receipt over HTTPS. A second session must reproduce the same error before the App publishes its explicitly labeled acceptance issue. The test verifies the bot-authored issue and checks that another claim returns the same number. Changes to the acceptance workflow or fixture on the main branch also run this check.

## Run a self-hosted collector and issue worker

From the operator's checkout, create a private directory for the SQLite file and run the collector with Node.js 22.13 or later. This example starts a loopback listener on port 4827. To test on that same machine and network namespace, use `http://127.0.0.1:4827/v1/diagnostics` as the client's destination.

```sh
node scripts/diagnostic-collector.mjs serve ./reports.sqlite
```

For remote workers or consumers, expose only `POST /v1/diagnostics` through an HTTPS proxy. Configure its access-log retention separately. The receiving infrastructure sees connection metadata such as an IP address. The collector stores only the fixed fields and receipt time, limits request rate and batch size, and expires records after 30 days. It acknowledges a committed SQLite transaction with HTTP 204. A retry of the same batch leaves the occurrence count unchanged. Inspect grouped counts locally with `node scripts/diagnostic-collector.mjs summary ./reports.sqlite`. Counts describe occurrences, not individual users. [Collector](../scripts/diagnostic-collector.mjs)

The issue worker checks current-version reports against the Desktop build in the maintainer checkout. Supply the trusted local Docker image `worker-desktop:0.2.0`, build the Desktop CLI, and run the worker with access to the same SQLite file. The collector process and consumer installations need no GitHub credentials.

```sh
npm run build:desktop
node scripts/diagnostic-issue-worker.mjs ./reports.sqlite --once
```

Run `--once` on an operator schedule with a fresh GitHub App installation token in `GITHUB_TOKEN` and the matching `LOEFO_ISSUE_BOT_LOGIN`. The app needs Issues write access to `halatao/loefo`. Omitting `--once` starts a loop that checks every minute. Restart it with a fresh token when rotating credentials. Share one persistent database between publishing processes.

Today only the acknowledged-sequence error can create an issue automatically. A matching consumer report triggers a local Linux/Mousepad replay with synthetic Czech text in a network-isolated container. Only an exact reproduction on the matching CLI and fixture build reaches the publisher. A clean replay suppresses posting and the same build waits a day before replaying. Transport failures and possible extra reads remain grouped for investigation. After a lost acknowledgment or an interrupted publication, the worker waits an hour and then looks for its verified bot's marker on open and closed issues. Finding it records the issue number automatically. While a match is missing or GitHub is unavailable, the worker keeps `needs_reconciliation` and retries only the lookup, at most hourly. [Issue worker](../scripts/diagnostic-issue-worker.mjs) · [GitHub App installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)

## Which evidence merits an issue?

| Signal | Evidence to collect | Triage decision |
|---|---|---|
| An acknowledged sequence returns a generic unknown outcome | All requested steps acknowledged, terminal error, no uncertain step. A correctly reported window change after Save As is expected. | Publish after reproducing on the current build. |
| The agent reads immediately after a click | Compare the requested scope and freshness with the receipt. Count successful clicks as the denominator. | Replay the same task with the known receipt and compare the verified result and number of calls. |
| MCP or model operations become slower or more expensive | Compare distributions for the same operation, platform and model with a previous release. Distinguish tool time, model time and waiting for the page. A host that owns a model call can record its actual model and token counts. | File a performance issue when comparable repeated runs reproduce a meaningful regression at the same result quality. |
| The task finishes with a wrong business result | Check a task-specific verifier, for example expected CSV values, or collect voluntary user feedback. | The worker or application owns this finding. The Desktop receipt establishes what input was sent. |
