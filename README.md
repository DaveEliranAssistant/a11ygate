# A11yGate

A11yGate turns axe-core JSON (for example from `@axe-core/playwright` in CI) into an accessibility regression gate and an EU Accessibility Act evidence report.

The gate fails only on **new** violations compared with a baseline. Fixed and still-open findings are reported. The default impact threshold is `serious`, so `serious` and `critical` fail the gate. `moderate` and `minor` do not.

The scan tool runs in the browser at [https://a11ygate.vercel.app](https://a11ygate.vercel.app). There is no account, no payment, and scan files are not uploaded. The waitlist is the only form that sends data to the server, and only after consent. The same diff and gate power the CLI and the GitHub Action in this repository. The CLI on npm is `@qe-atlas/a11ygate@0.1.0`. Newer features are on `main`, not yet on npm. The Action is published as `DaveEliranAssistant/a11ygate-action@v1`. The waitlist does not gate the CLI, the Action, or the browser demo.

**Informational only. Not legal advice. Not a certification of EAA compliance.** Automated checks cover only part of WCAG; this is evidence, not certification.

Contents: [5-minute quickstart](#5-minute-quickstart) · [Add the gate to your CI](#add-the-gate-to-your-ci) · [Features](#features) · [CI matrix](#ci-matrix) · [Troubleshooting](#troubleshooting) · [What A11yGate does not do](#what-a11ygate-does-not-do) · [Pilot](#pilot) · [Known limits](docs/known-limits.md) · [Docs index](docs/README.md) · [Reference](#web-app)

Every code block in this README is included from a file that a test runs or checks; [`tests/readme-docs.test.ts`](tests/readme-docs.test.ts) fails on drift.

## 5-minute quickstart

You need Node 20 or newer. Clone this repository, run `npm install` and `npm run cli:build`, then run the commands in [`examples/quickstart/quickstart.sh`](examples/quickstart/quickstart.sh) from the repository root. They gate the synthetic Demo Shop scan (`fixtures/`, marked `_fixture: SYNTHETIC`, not a real audit). `npm test` executes each line and checks the exit code in its comment.

<!-- include:examples/quickstart/quickstart.sh -->
```sh
# A11yGate 5-minute quickstart. Run from a checkout of this repository after `npm install`.
# tests/readme-docs.test.ts executes every line of this file and checks each "# exit N" comment.
# Automated testing only. Not a WCAG audit, certification or legal advice.

# 1. Gate the synthetic Demo Shop scan against its baseline: 2 new, 3 fixed, 5 still open, FAIL.
npx a11ygate --current fixtures/demo-shop-current.json --baseline fixtures/demo-shop-baseline.json # exit 1

# 2. Only critical findings fail at --threshold critical, so the new serious finding no longer fails.
npx a11ygate --current fixtures/demo-shop-current.json --baseline fixtures/demo-shop-baseline.json --threshold critical # exit 0

# 3. Write the current results as the next baseline. The exit code is still the gate's result.
mkdir -p a11y
npx a11ygate --current fixtures/demo-shop-current.json --baseline fixtures/demo-shop-baseline.json --update-baseline a11y/baseline.json --markdown a11y/summary.md # exit 1

# 4. Gate the same scan against the new baseline: nothing is new, PASS.
npx a11ygate --current fixtures/demo-shop-current.json --baseline a11y/baseline.json # exit 0
```

These axe-JSON gate commands also work with the published `0.1.0` CLI. Next, point `--current` at your own axe JSON. One way to produce it is a Playwright test with `@axe-core/playwright` that writes one file per page (see [Produce axe JSON](#produce-axe-json)).

## Add the gate to your CI

npm `latest` still serves `0.1.0`, which supports the axe-JSON gate above. The `init` and `doctor` commands need the pilot build because `0.2.0` is not published to npm.

1. In your project root, verify the commit-pinned `0.2.0` tarball you received with `shasum -a 256 -c SHA256SUMS`. Use the install command in the accompanying `INSTALL.md` to install the local `.tgz` and its Playwright dependencies, then run `npx playwright install chromium`. See [pilot quickstart step 1](docs/pilot/quickstart.md#1-install-the-tarball-you-received-5-minutes). Eliran prepares the bundle with `npm run pilot:bundle` from a reviewed commit. See the [owner runbook](docs/pilot/owner-runbook.md#3-kickoff).
2. From your project root, run the command for your CI in an interactive terminal. Append `--pilot` to generate the pilot kickoff files and success criteria.
   - `npx --no-install a11ygate init --target github` ([GitHub Actions guide](docs/integrations/github-action.md))
   - `npx --no-install a11ygate init --target jenkins` ([Jenkins guide](docs/integrations/jenkins.md))
   - `npx --no-install a11ygate init --target gitlab` ([GitLab guide](integrations/gitlab/README.md))
   - `npx --no-install a11ygate init --target azure-devops` ([Azure DevOps guide](docs/integrations/azure-devops.md))
3. Run `npx --no-install a11ygate doctor` to check the setup. Keep the tarball available at the path recorded in your lockfile so CI can install it.

Automated testing only. Not a WCAG audit, certification or legal advice.

## Features

Merged on `main`. npm serves 0.1.0; 0.2.0 and the features listed under "Unreleased" in the [CHANGELOG](packages/cli/CHANGELOG.md#unreleased) are not published to npm (see the [upgrade notes](packages/cli/CHANGELOG.md#upgrade-notes)). Everything beyond the axe-only gate and scan is opt-in. Recorded gaps for each feature are in [known limits](docs/known-limits.md); the [docs index](docs/README.md) lists every guide.

- **Regression gate** for axe-core JSON (`a11ygate ci`, the default command): fails only on new findings at or above the threshold; JSON, Markdown, JUnit, SARIF and GitLab Code Quality output.
- **Live-site scan** (`a11ygate scan <url>`): headless Chromium with axe-core by default, HTML report v2, crawler budgets, sitemap, include/exclude globs and robots.txt ([CLI reference](packages/cli/README.md#live-site-scan-a11ygate-scan)). Opt-in engines: HTML_CodeSniffer, IBM Equal Access, Lighthouse ([engines](docs/engines.md)).
- **Authenticated pages**: storage state, login scripts, sessionStorage, environment-referenced cookies/headers, explicit auth checks, and opt-in masked screenshots ([guide](docs/authenticated-pages.md)).
- **Opt-in scan scope**: SPA interaction states up to depth 3 ([configuration](docs/configuration.md#opt-in-spa-interaction-states)), keyboard focus heuristics that need human review ([below](#opt-in-keyboard-focus-heuristics)), diff-aware PR scans with `--changed-since` ([configuration](docs/configuration.md#diff-aware-pr-scans-a11y-r57)) and incremental scans with `--incremental` ([CLI reference](packages/cli/README.md#incremental-scans-a11y-r60)).
- **Baselines and review decisions**: fingerprint baselines (`a11ygate baseline create`), likely shared component groups, and `a11ygate review` decisions (to-fix, accepted-risk with expiry, false-positive) managed with `review list`, `review remove` and `review prune`. Decisions reach SARIF, JUnit and GitLab Code Quality.
- **Reports and handoff**: HTML report v2 (`--report-version 1` for the previous HTML), PDF via `a11ygate report pdf`, an opt-in "EN 301 549 ref." column (`--en301549-ref`, reference mapping only), report strings in a message catalog ([report locales](docs/report-locales.md); English only shipped), and ticket export with `a11ygate export tickets` as CSV, Jira CSV or GitHub issue Markdown ([CLI reference](packages/cli/README.md#developer-handoff-tickets-a11y-r54)).
- **Evidence and history**: `a11ygate evidence pack` (zip with SHA-256 manifest, commit time and branch) and `a11ygate trend` across packs ([trend report](docs/trend-report.md)).
- **Setup and operations**: `a11ygate init`, `a11ygate doctor`, `.a11ygate.yml` with JSON Schema, `a11ygate config validate` and `a11ygate config print` ([configuration](docs/configuration.md)), multi-project runs with `a11ygate ci --projects` ([CLI reference](packages/cli/README.md#multi-project-ci-runs)), pilot scoping with `a11ygate estimate`, opt-in context recycling for long scans ([benchmarks](docs/perf/README.md)), and `--debug` for stack traces.
- **CI templates** for GitHub Actions, Jenkins, GitLab, Azure DevOps, CircleCI and Bitbucket Pipelines (see the [CI matrix](#ci-matrix)), plus [framework recipes](docs/recipes/README.md).

Automated testing only. Not a WCAG audit, certification or legal advice.

## CI matrix

All six integrations are merged on `main`. "Tested how" states only what a test in this repository or a recorded run shows. Nothing in this table was run in a customer pipeline.

| CI | Guide and file | Tested how | Not verified |
| --- | --- | --- | --- |
| GitHub Actions | [Guide](docs/integrations/github-action.md), [`examples/github-action/a11ygate.yml`](examples/github-action/a11ygate.yml) | `npm test` ([`tests/github-action-docs.test.ts`](tests/github-action-docs.test.ts)) runs the example workflow's gate command against its fixtures, checks its permissions, head-SHA checkout and that its inputs exist in `action/action.yml`. This repository's own CI runs `npm test` on GitHub-hosted runners. | The example workflow file is not itself run as a workflow by any test. The published `DaveEliranAssistant/a11ygate-action@v1` is not exercised by these tests. |
| Jenkins | [Guide](docs/integrations/jenkins.md), [`integrations/jenkins/`](integrations/jenkins/README.md) | Recorded run: Jenkins 2.580.2 LTS (Java 21) [acceptance run](https://github.com/DaveEliranAssistant/a11ygate/actions/runs/43573138952) on 2026-11-14 (BAD fixture UNSTABLE, clean fixture SUCCESS). Gradle unit tests (`npm run test:jenkins`) and [`tests/jenkins-docs.test.ts`](tests/jenkins-docs.test.ts). | Only the pinned LTS image in that harness; no other Jenkins versions or agents. |
| GitLab | [Guide](integrations/gitlab/README.md), [`integrations/gitlab/a11ygate.gitlab-ci.yml`](integrations/gitlab/a11ygate.gitlab-ci.yml) | [`tests/gitlab-codequality.test.ts`](tests/gitlab-codequality.test.ts) checks the job structure and Code Quality output. [`integrations/gitlab/smoke-local.mjs`](integrations/gitlab/smoke-local.mjs) runs the template's exact `script` against a loopback fixture (manual, needs Chromium). | No GitLab runner run. Docker was unavailable, so the container image and `npm ci` were not executed; `gitlab-ci-local` is not installed here and validates configuration only. |
| Azure DevOps | [Guide](docs/integrations/azure-devops.md), [`integrations/azure-devops/a11ygate.yml`](integrations/azure-devops/a11ygate.yml) | [`tests/azure-devops.test.ts`](tests/azure-devops.test.ts) checks task and input names and runs the template's rendered scan and evidence-pack lines through the CLI (and in `/bin/sh` when Chromium is installed). | No Azure DevOps organization was used; no pipeline run. The Windows cmd.exe path is not executed. |
| CircleCI | [Guide](docs/integrations/circleci.md), [`integrations/circleci/config.yml`](integrations/circleci/config.yml) | [`tests/circleci.test.ts`](tests/circleci.test.ts) checks the config against the documented key subset and, when Chromium is installed, runs its wait, scan and evidence commands in bash against a loopback fixture. | `circleci config validate` has not been run: the CircleCI CLI and Docker were not available, and no CircleCI account was used. No orb is published (coming, owner action). |
| Bitbucket Pipelines | [Guide](docs/integrations/bitbucket.md), [`integrations/bitbucket/bitbucket-pipelines.yml`](integrations/bitbucket/bitbucket-pipelines.yml) | [`tests/bitbucket-pipelines.test.ts`](tests/bitbucket-pipelines.test.ts) checks the YAML against the key lists in Atlassian's published schema, PR-only triggering and the JUnit `test-results/` path. It runs the step's own scan line (the checked-in [`a11ygate-scan.sh`](integrations/bitbucket/a11ygate-scan.sh)) in `dash` through the CLI and, when Chromium is installed, against a loopback fixture: exit 1 at `serious`, 0 at `none`, evidence pack after a failing scan. | No Bitbucket pipeline has run it and no Bitbucket account was used. Docker was unavailable, so the Playwright image was not run; Bitbucket's test-report scanner and artifact upload are not exercised. |

Every template runs the same CLI, so its outputs apply to each row: JUnit, SARIF and GitLab Code Quality reflect review decisions recorded in a fingerprint baseline, and `a11ygate ci --projects` runs several sites in one job. Neither was run in a customer pipeline either. The scheduled Jenkins E2E job on `main` failed on 2026-11-28 (run [46135900823](https://github.com/DaveEliranAssistant/a11ygate/actions/runs/46135900823) on `4940bb4`); scheduled runs on `fe40a33` have succeeded since, most recently run [47005116819](https://github.com/DaveEliranAssistant/a11ygate/actions/runs/47005116819) on 2026-12-03 02:39 Asia/Jerusalem (checked 2026-12-05 with `gh run view`). Other limits: see [known limits](docs/known-limits.md#ci-integrations).

## Troubleshooting

Run `npx a11ygate doctor` first. The most common failures, with the exact messages, are in [docs/troubleshooting.md](docs/troubleshooting.md):

| Symptom | Where to look |
| --- | --- |
| `Playwright or its Chromium executable is missing.` | [browser](docs/troubleshooting.md#browser) |
| `Requested engine peers are missing: ...` | [engines](docs/troubleshooting.md#engines) |
| `Node is unsupported.` | [node](docs/troubleshooting.md#node) |
| `.a11ygate.yml has N problems: ...` | [config](docs/troubleshooting.md#config) |
| `The checkout differs from the pull request head.` | [checkout](docs/troubleshooting.md#checkout) |
| `The job token lacks required workflow permissions: ...` | [permissions](docs/troubleshooting.md#permissions) |
| `<path>: file not found.` or verdict INCOMPLETE (exit 2) | [gate errors](docs/troubleshooting.md#gate-errors-exit-2) |

Malformed input files (`.a11ygate.yml`, fingerprint baseline, interactions, `--storage-state`, `--session-storage`, evidence pack zips) fail with a message naming the file and field, exit 2 and print no stack trace. Add `--debug` (or set `A11YGATE_DEBUG=1`) to see the stack of an unexpected error. Evidence pack zips are read in memory only; entries with unsafe paths (`..`, absolute, drive letters, backslashes) or a declared size over 64 MB are refused before anything is inflated.

## What A11yGate does not do

A11yGate is an automated regression gate. It does not do a manual accessibility audit, it does not test with assistive technology (screen readers, switch access, voice control, magnifiers), it does not give legal advice, and it does not certify anything. Details and other limits: [docs/what-a11ygate-does-not-do.md](docs/what-a11ygate-does-not-do.md).

## Pilot

A11yGate is offered as a free 21-day pilot ($0, no payment details collected), followed by an optional $990 per year subscription by explicit written acceptance. Price and pilot length come from [`config/pricing.json`](config/pricing.json). The web app does not show this pilot offer. With `A11YGATE_PRICING_ENABLED=1` it shows the license tiers from [`config/pricing-tiers.json`](config/pricing-tiers.json) instead: Free, Full report ($19 one-time) and Pro ($9 per month) ([billing setup](docs/billing-setup.md)).

The pilot path uses existing CLI commands: `a11ygate prospect --from <scan-dir>` (prospect summary), `a11ygate init --pilot` (starter files and success criteria for GitHub, GitLab, Azure DevOps or Jenkins), `a11ygate scan`, `a11ygate baseline create`, `a11ygate evidence pack` and `a11ygate pilot report` (pilot results and a draft quote). [`tests/pilot-funnel.test.ts`](tests/pilot-funnel.test.ts) runs the whole path offline on fixtures. No command sends anything to a prospect or customer.

- [Pilot onboarding kit](docs/pilot/README.md): quickstart, kickoff checklist, success criteria and a pilot terms draft (needs review before use).
- [Owner runbook](docs/pilot/owner-runbook.md): per-pilot steps and the owner decisions still open.
- [10-minute demo script](docs/pilot/demo-script.md).

Automated testing only. Not a WCAG audit, certification or legal advice.

## Buying and activating a license

The CLI and the web checker are free. Two optional paid tiers unlock extra exports and CI features. Paid tiers are switched on as of 2026-12-08 ([`config/pricing-tiers.json`](config/pricing-tiers.json) has `"enforcementEnabled": true`): `a11ygate report pdf`, `a11ygate evidence pack`, `a11ygate ci --projects` and `a11ygate trend` need a license key bought on Gumroad. Every other command stays free.

| Tier | Price | Unlocks |
| --- | --- | --- |
| Free | $0 | Regression gate, `scan`, `baseline`, `review`, `report` (Markdown/JSON), `export tickets`, `doctor`, `init`, `estimate`, `prospect`, web checker, GitHub Action gate |
| Full report | $19 one-time | `a11ygate report pdf` and `a11ygate evidence pack` |
| Pro | $9/month | Everything in Full report, plus `a11ygate ci --projects` and `a11ygate trend` |

- **Buy:** use the buy buttons on the pricing page (shown once pricing is enabled). Checkout and license keys are handled by Gumroad.
- **Activate:** `a11ygate license activate <key>`, then check it with `a11ygate license status`. `a11ygate license deactivate` removes it from the machine.
- **CI:** store the key as a secret and expose it as `A11YGATE_LICENSE_KEY`; it wins over a stored key. Keys are never printed in full.
- **Offline:** a gated command re-checks the key at most once a day. If the license server cannot be reached, a successful check from the last 7 days is honoured, and after a failed check the server is asked again at most once every 24 hours. Run `a11ygate license activate <key>` to force a re-check.
- **Refunds and cancellations:** a refunded or charged-back key stops working at the next check. A Pro subscription with a failed payment stops unlocking paid commands at the next check. A cancelled Pro subscription keeps working until its end date (`subscription_ended_at`); if Gumroad reports no end date, it keeps working for 35 days after the cancellation, then stops. The free commands always keep working.

A locked command exits 2 and names the tier, price, buy link and `a11ygate license activate <key>`. Technical details: [docs/licensing.md](docs/licensing.md).

Automated testing only. Not a WCAG audit, certification or legal advice.

## Web app

Run `npm install`, then `npm run dev`.

Import a current axe JSON file, and optionally a baseline. Each slot accepts:

- one axe result object (`url`, `timestamp`, `testEngine.version`, `violations[]`)
- an array of those objects, one per page
- an envelope `{ "results": <object or array> }`

Extra axe fields are ignored. Node `target` values may be strings or nested string arrays, which is how axe represents iframes and shadow DOM. A file that does not match is rejected with a specific error. Empty files are rejected. Files over **8 MB** are refused, because parsing happens in the browser.

**Load demo data** fills both slots with the synthetic Demo Shop fixtures. The expected result is **2 new, 3 fixed, 5 still open, and FAIL**. One new finding is a serious `color-contrast` on `/products`. The other new finding is a moderate `region` result, below the default threshold. The files in `fixtures/` are marked `_fixture: SYNTHETIC` and are not a real audit.

The `/report` view is an evidence report you can print from the browser. It records scope, engine version, mapped findings, and a manual-check list for keyboard, screen reader, and focus order. Full manual checks are not run by this tool; the opt-in keyboard heuristics described below cover a limited subset. The standards table needs expert review before anyone treats it as compliance evidence.

The statement draft asks for an organisation name, a contact email, and a date, then copies Markdown. It is a draft, not a filed legal statement.

Exports, all generated locally:

- new baseline JSON
- Markdown summary
- CSV of findings

Refreshing the tab can restore the last scan from `sessionStorage`. Clearing the scan, or closing the tab, drops it. Statement fields are not stored. Details are on the [Privacy](https://a11ygate.vercel.app/privacy) page.

### Waitlist

The landing page posts to `POST /api/waitlist`. Vercel runs `npm run vercel-build`, which applies `sql/waitlist.sql` and then `next build`. The migration reads `DATABASE_URL_POOLED`, then `DATABASE_URL`. If neither is set, the migration is skipped and the build continues. If a URL is set and the migration fails, the build stops and the log does not include the connection string.

`npm run build` does not migrate. Local development and GitHub Actions use that command. `npm run db:migrate` runs only the migration when a URL is already in the environment.

Without a database URL the form says the waitlist is temporarily unavailable and the API returns 503. The table stores the normalized email, optional role and company, consent, `created_at`, source (`landing`), and a user-agent hash. It does not store an IP address. Deletion requests go to dave.eliran.assistant@gmail.com.

### Produce axe JSON

`@axe-core/playwright` is a dev dependency of this repo so the app can check itself. The project you are auditing installs it separately. This is [`examples/quickstart/axe-results.spec.ts`](examples/quickstart/axe-results.spec.ts), the same snippet the landing page shows; it is typechecked by `npm run typecheck` but not executed by the tests, because it loads a remote page:

<!-- include:examples/quickstart/axe-results.spec.ts -->
```ts
import { test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir, writeFile } from 'node:fs/promises';

test('home', async ({ page }) => {
  await page.goto('https://example.com/');
  const results = await new AxeBuilder({ page }).analyze();
  await mkdir('a11y-results', { recursive: true });
  await writeFile('a11y-results/home.json', JSON.stringify(results, null, 2));
});
```

Write one file per page. Parallel tests will not collide, and the CLI accepts repeated `--current` paths.

## CLI

The npm package in `packages/cli` is `@qe-atlas/a11ygate`. The command name is still `a11ygate`. npm has only `@qe-atlas/a11ygate@0.1.0` (`latest`), so bare `npx @qe-atlas/a11ygate` runs 0.1.0. Newer features are on `main`, not yet on npm. Inside a checkout of this repo, after `npm install`, `npx` runs the local bin instead. The `fixtures/` paths in the quickstart exist only in a checkout.

The [quickstart](#5-minute-quickstart) runs the demo fixtures. For your own files, [`examples/cli/usage.sh`](examples/cli/usage.sh) (executed by `npm test` against generated axe JSON):

<!-- include:examples/cli/usage.sh -->
```sh
# Everyday CLI calls for your own axe JSON files (paths are examples).
# tests/readme-docs.test.ts executes every line of this file against generated axe JSON and checks each "# exit N" comment.
# Automated testing only. Not a WCAG audit, certification or legal advice.
npx @qe-atlas/a11ygate --help # exit 0
mkdir -p a11y
npx @qe-atlas/a11ygate --current axe.json --update-baseline a11y/baseline.json --markdown summary.md # exit 1
npx @qe-atlas/a11ygate --current axe.json --baseline a11y/baseline.json # exit 0
npx @qe-atlas/a11ygate --current home.json --current cart.json --threshold critical --json result.json # exit 0
```

| Exit code | Meaning |
| --- | --- |
| 0 | No new finding is at or above the threshold. |
| 1 | At least one new finding is at or above the threshold. |
| 2 | The arguments or the JSON could not be read. |

`--update-baseline` writes the current results as the next baseline and still uses the gate's exit code, so a run with new violations does not pass just because the file was updated. More detail is in `packages/cli/README.md`.

### Baseline matching

The saved axe JSON gate defaults to `fingerprint`. Opt in with `--match identity` to compare nodes within the
same page state and axe rule, see selector changes on still-open findings, and
count partial fixes when multiple nodes share a fingerprint. Existing axe JSON
baselines work as-is. Nodes without an HTML snippet fall back to fingerprint
matching, and recorded ancestry or XPath supplies additional matching evidence.

Review ambiguity warnings for conflicting identity, indistinguishable groups and
possible structural path reuse. A warning alone leaves the gate exit code unchanged.
With identity matching, JSON `counts` reports nodes and `groupedCounts` reports
rows. Markdown shows both totals. The same matching option is available as
`match` in `.a11ygate.yml` and as the Action's `match` input.

### Pilot scope estimate

`a11ygate estimate <url>` produces Markdown and JSON from a bounded static-HTML
sitemap and crawl pass without running engines. It reports likely URL templates,
login/SPA signals, robots exclusions and scan-time extrapolations with the exact
recorded `docs/perf` source row, or “no benchmark for this configuration”. It never
estimates price. JavaScript-only and authenticated routes may be missed. See
[CLI options and limits](packages/cli/README.md#pilot-scoping-dry-run-a11y-r55).
Automated testing only. Not a WCAG audit, certification or legal advice.

### Developer handoff tickets

`a11ygate export tickets <scan.json|out-dir> --format csv|jira-csv|gh-md` turns a
saved scan into one ticket per likely shared component group (or per finding when
ungrouped). Pass `--baseline` to skip accepted-risk and false-positive groups;
expired decisions count as open. Each ticket has a stable fingerprint for dedupe on
re-import. Files are written locally only; nothing is sent to Jira or GitHub. See
[ticket export](packages/cli/README.md#developer-handoff-tickets-a11y-r54).
Automated testing only. Not a WCAG audit, certification or legal advice.

### Diff-aware PR scans

`a11ygate scan --changed-since origin/main` uses a `routes` source-glob mapping
in `.a11ygate.yml` to scan affected URL paths. Unmapped files and shared `"*"`
mappings retain the normal full scan; reports explain the selected scope.
See [configuration and limits](docs/configuration.md#diff-aware-pr-scans-a11y-r57).
Automated testing only. Not a WCAG audit, certification or legal advice.

### Incremental scans

`a11ygate scan <url> --incremental <cache-dir>` reuses successful engine findings
when the rendered DOM and engine/configuration hashes match. Pages and interaction
states still load; cached pages retain their original scan ID in reports and
evidence packs. Normalization regexes are configurable. Default off; see
[configuration and limits](packages/cli/README.md#incremental-scans-a11y-r60).
Automated testing only. Not a WCAG audit, certification or legal advice.

### Live-site scan

The CLI built from this checkout also has `a11ygate scan <url>`. It loads one page, or with `--crawl [n]` up to 20 same-origin pages, in headless Chromium and runs axe-core. It writes JSON, Markdown and HTML reports grouped by WCAG criterion and severity, and exits 1 when a finding meets `--fail-on` (default `serious`). It needs the optional peers `playwright` and `@axe-core/playwright`. The JSON report is also valid `--current` input for the gate. Only scan sites you own or are authorized to test. Page analysis is read-only; [explicit authentication](docs/authenticated-pages.md) supports test accounts through storage state, a login script, or environment-referenced cookies/headers. The scanner honours robots.txt, paces page loads, and identifies itself as A11yGate. Automated testing only. Details are in `packages/cli/README.md`.

## GitHub Action

`action/action.yml` is a composite action. It runs the CLI, appends the Markdown summary to the job summary, and can post or update a single pull request comment (the comment contains `<!-- a11ygate -->`). The published Action is listed on the [GitHub Marketplace as A11yGate axe-core Regression Gate](https://github.com/marketplace/actions/a11ygate-axe-core-regression-gate) by DaveEliranAssistant.

This is [`examples/github-action/published-action.yml`](examples/github-action/published-action.yml). Tests check that its inputs exist in `action/action.yml`; they do not run the published Action. A copy-paste workflow whose gate command the tests run is in the [GitHub Action guide](docs/integrations/github-action.md).

<!-- include:examples/github-action/published-action.yml -->
```yaml
name: Accessibility
on:
  pull_request:

permissions:
  contents: read
  issues: write

jobs:
  a11y:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npx playwright test
      - uses: DaveEliranAssistant/a11ygate-action@v1
        with:
          current: |
            a11y-results/home.json
            a11y-results/cart.json
          baseline: a11y/baseline.json
          threshold: serious
          comment: true
```

`a11y/baseline.json` must exist before this runs, and every path under `current` must be a file your tests write. A missing file exits 2. Record the baseline on the runner. The Action at `v1` also compares scan configuration and browser environment, so a baseline from CLI 0.1.0 or from another machine stops it with INCOMPLETE and exit 2. For the first run, replace the A11yGate step with these steps, download the artifact, review it, and commit `a11y/baseline.json`:

<!-- include:examples/github-action/first-baseline-steps.yml -->
```yaml
      - run: mkdir -p a11y
      - uses: DaveEliranAssistant/a11ygate-action@v1
        continue-on-error: true
        with:
          current: |
            a11y-results/home.json
            a11y-results/cart.json
          update-baseline: a11y/baseline.json
      - uses: actions/upload-artifact@v4
        with:
          name: a11y-baseline
          path: a11y/
```

From a checkout of this repository, `uses: ./action` points at the same action. Let the Playwright test write JSON and let A11yGate be the gate. Do not also assert `violations.length === 0` in that test, or the job fails before the summary is posted.

`issues: write` lets the token create the pull request comment. The comment is skipped, with a warning, when the workflow event has no pull request number. Full input list: `action/README.md`.

### Rule-based suggested changes

The action in this repository's `action/` directory (not yet the published `v1`) can also post GitHub "suggested changes" on pull request lines. With `comment: true` and `suggest-fixes: true` (the default), it posts a review comment with a ```` ```suggestion ```` block for a new finding when a fixed, no-model rule applies and the element maps to exactly one line inside the pull request diff. The rules cover `label` (reuse the existing visible label), `button-name` and `link-name` (`aria-label` from a `title` or icon name, otherwise a placeholder), `image-alt` (`alt=""` plus a TODO comment), clickable `div`/`span` (to `<button type="button">`), and `html-has-lang` (`lang` from `suggest-lang`, default `en`, plus a TODO comment).

A11yGate never commits. A person reviews each suggestion and clicks **Apply suggestion**. Text containing `TODO(a11ygate)` is a placeholder, not final text: it can make the automated check pass while the page is still not accessible, so replace it before merging. A11yGate never writes label, alt or aria text of its own. Findings outside the diff stay in the summary comment only. Line suggestions need `pull-requests: write` in addition to `issues: write`. A failed suggestion only logs a warning. These are automated checks of a few rules, not a full accessibility review or a compliance claim.

Experimental model-assisted fixes are **off by default** and need a repository opt-in (`modelFixes: true` in `.a11ygate.yml`) plus the action's `model-fixes: on` input; a flag cannot override a repository denial. With credentials, an explicit model ID, a provider allowlist and a request budget, it can request a draft from free-tier providers in the order Groq → Gemini → Cloudflare Workers AI. Drafts are validated and then recorded and discarded; this version never posts model output and always posts the rule-based suggestions above. Only a sanitized source snippet is sent. Rate limits put a provider on cooldown and move to the next one; nothing switches to paid usage. Environment variables, sourced free-tier notes and the privacy note are in the action README. It is not a compliance tool. See [action/README.md](action/README.md#model-assisted-fixes-experimental-default-off). Automated testing only. Not a WCAG audit, certification or legal advice.

## Development

Run `npm install`, then `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` and `npm run test:e2e`.

`npm test` is Vitest, including the CLI exit-code tests. It builds `packages/cli/dist/cli.mjs` and copies it to `action/dist/cli.mjs`. `npm run test:e2e` is Playwright against the production server, including an axe check of this app's own pages that fails on any serious or critical violation. Set `A11Y_E2E_SKIP_BUILD=1` to reuse a build you already produced.

GitHub Actions runs those commands on every pull request and push (`.github/workflows/ci.yml`).

## Fingerprint and mapping limits

See also [what A11yGate does not do](docs/what-a11ygate-does-not-do.md).

Fingerprints are `rule id + normalised selector + page path`. Normalisation strips `:nth-child()` / `:nth-of-type()` indexes, generated ids, and CSS-module or emotion class hashes. The query string is not part of the path. A fingerprint can miss an element that moved to a different stable selector, and it can collapse two elements if normalisation removes the only difference between them.

With no baseline, every current finding is new.

axe `wcag*` success-criterion tags are looked up in `lib/mapping.ts` to a WCAG 2.1/2.2 criterion and an EN 301 549 clause (`9.x.x.x`). Tags that do not map are **best practice**. The clause column cites [ETSI EN 301 549 V3.2.1](https://www.etsi.org/deliver/etsi_en/301500_301599/301549/03.02.01_60/en_301549v030201p.pdf), whose clause 9 mirrors the WCAG 2.1 A/AA success criteria. Criteria added in WCAG 2.2 are not in that edition and show "not in EN 301 549 V3.2.1" instead of a clause. `a11ygate scan --en301549-ref` adds an opt-in "EN 301 549 ref." column to HTML report v2 and SARIF rule properties; the web app offers a CSV export with the same column. Reference mapping only; does not indicate conformance. A specialist still needs to review the mapping.

## Security headers

The production response sets a Content-Security-Policy suitable for this client-only app (`default-src 'self'`, no remote script, style, or connect hosts, `frame-ancestors 'none'`), plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and a Permissions-Policy that disables camera, microphone, geolocation, payment, and USB. `script-src` allows inline scripts because Next.js hydration uses them. `unsafe-eval` is added only while `next dev` is running. The e2e suite loads the production server and checks that the page still runs.

## License

[MIT](LICENSE). Copyright (c) 2026 Eliran Bar David.

[Give feedback](https://github.com/DaveEliranAssistant/a11ygate/discussions/categories/ideas).

## Coverage and manual-evidence limits

Published CLI 0.1.0 does not include coverage-aware comparison, actionable finding guidance, explicit baseline-acceptance review, or structured manual CLI evidence. See [the evidence policy](docs/CI_EVIDENCE_POLICY.md) for coverage and evidence limits.

Scanning accepts `--engines axe` and defaults to axe only. Other engines are not enabled yet.
Automated testing only. Not a WCAG audit, certification or legal advice.

### Opt-in scan engines

Axe remains the only default engine. Enable additional engines explicitly with `--engines axe,htmlcs,ibm,lighthouse`; install commands are in the [engine documentation](docs/engines.md).

Install only the optional peers you select: `html_codesniffer` for `htmlcs`,
`accessibility-checker-engine` for `ibm`, and `lighthouse puppeteer-core` for
`lighthouse`. All use the same browser session; IBM rules are installed locally.
Opt-in reports merge matching page/element/WCAG findings with engine attribution
and agreement counts; native outputs are archived under `--out-dir/engines/`. Missing peers or engine
failures are reported as `errored` while remaining engines continue (exit 2).
See [engine documentation](https://github.com/DaveEliranAssistant/a11ygate/blob/main/docs/engines.md)
for offline behavior, licensing and the opt-in report fields.

Automated testing only. Not a WCAG audit, certification or legal advice.

### Opt-in keyboard focus heuristics

`a11ygate scan https://your-site.example --keyboard --keyboard-budget 100 --out-dir a11y`
adds headless keyboard probes to each loaded base page, without a model. It is off
by default; `--keyboard-budget` alone does not enable it. The shared budget counts
Tab, Shift+Tab and arrow-key presses per page (1–1000, default 100). The existing page timeout still applies.
YAML keys `keyboard` / `keyboardBudget` and environment variables
`A11YGATE_KEYBOARD` / `A11YGATE_KEYBOARD_BUDGET` use the shared configuration precedence.

Every keyboard finding says **Needs human review**, with JSON
`reviewStatus: "needs human review"`. Reports retain the automated-testing disclaimer.
The JSON `keyboard` evidence records steps, focused selectors, interactive DOM
indices, computed indicator changes, and whether probing ended at a document cycle,
a suspected trap, or the budget. These findings have moderate impact and use the
existing `--fail-on` threshold; `--fail-on none` is reporting only.

The check compares computed outline and box-shadow against the unfocused style,
then falls back to an in-memory pixel comparison of the focused/unfocused element
bounding box. `--keyboard-pixel-threshold <0–1>` sets the minimum changed-pixel
fraction (default 0.01; RGB channel differences must exceed 16). This flag alone
does not enable the probe. Crops are never saved in reports or on disk, including
when `--no-screenshots` disables screenshot artifacts.

The probe follows open shadow roots and same-origin iframes. Cross-origin frames
are listed in JSON `notAssessedFrames` as "not assessed". After a completed forward
pass, Shift+Tab checks the reverse order while budget remains. A roving-tabindex
tablist, menu, listbox, grid or radiogroup counts as one Tab stop; arrow keys check
focus movement inside it. It flags repeated cycles among two to five controls,
the same element retaining focus for three further Tab presses, and
backward jumps of more than three interactive DOM positions. Visible interactive
candidates not reached in a completed traversal are flagged; budget exhaustion
alone never creates unreachable findings. The existing `lib/mapping.ts` crosswalk
and W3C Understanding links supply the mappings: 2.1.1 Keyboard, 2.1.2 No Keyboard
Trap, 2.4.3 Focus Order, and 2.4.7 Focus Visible (and their existing EN clauses).

These are heuristics requiring human review. Absence of findings does not confirm
keyboard accessibility. Contrast, obscuration, indicators outside the bounding
box, CSS animation timing, closed shadow roots, cross-origin frames,
aria-activedescendant composites and dynamic states beyond the loaded base page
are unassessed or may produce false positives/negatives. Pixel capture/decoding
failures (including CSP blocking data-URL image decoding) leave indicator evidence
unknown. Pixel comparison blurs and refocuses controls; blur, focus and arrow-key
handlers may have side effects: use authorized test accounts. During the probe,
form submission, document navigation, popups and non-read HTTP methods are blocked.
R37 interaction states remain separate and are not keyboard-probed.

Run the headless DOM fixtures explicitly with
`A11YGATE_BROWSER_TESTS=1 npx vitest run tests/keyboard.test.ts`.
Normal `npm test` skips browser fixtures.

Screenshot artifacts remain off by default. Opt in with `scan --screenshots --out-dir out` for masked viewport PNGs; use `--no-screenshots` for authenticated scans and image-free evidence packs. Configure additional masks with `redact.selectors`. See [screenshot privacy](docs/authenticated-pages.md). Automated testing only. Not a WCAG audit, certification or legal advice.
