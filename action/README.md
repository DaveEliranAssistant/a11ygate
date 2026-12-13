# A11yGate GitHub Action

Composite action that runs the A11yGate CLI, appends the Markdown summary to the job summary, and can post or update one pull request comment.

It is not published to the GitHub Marketplace. Use it from this repository:

```yaml
- uses: DaveEliranAssistant/a11ygate/action@<ref>
```

Or from a checkout of this repository:

```yaml
- uses: ./action
```

`<ref>` is a commit or branch that contains this action. Licensed under MIT. See the repository [LICENSE](../LICENSE).

Guide: [GitHub Action integration](../docs/integrations/github-action.md). Sibling guide: [Jenkins integration](../docs/integrations/jenkins.md).

## Setup requirements

<!-- This section is identical in action/README.md and docs/integrations/github-action.md. tests/github-action-docs.test.ts fails on drift. -->

Check these four items before you turn on comments, SARIF or model-fix drafts. The copy-paste workflow below shows all of them.

<a id="doctor-pr-creation"></a>

### 1. "Allow GitHub Actions to create and approve pull requests" (model-fix draft PRs only)

Model-fix **draft** pull requests need the repository setting **Settings → Actions → General → Workflow permissions → "Allow GitHub Actions to create and approve pull requests"** ([GitHub Docs: Preventing GitHub Actions from creating or approving pull requests](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#preventing-github-actions-from-creating-or-approving-pull-requests)). The **Workflow permissions** section is documented under [Setting the permissions of the GITHUB_TOKEN for your repository](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#setting-the-permissions-of-the-github_token-for-your-repository). New personal repositories have it off; organization repositories inherit the organization setting.

- When it is off, GitHub refuses the pull request (403). A11yGate stops publishing and falls back to **report-only**: the gate result, job summary, comment and rule-based suggestions are unchanged, and no draft PR is opened. The exit code does not change.
- **OWNER ACTION.** Turning this setting on is a decision for the repository or organization owner. A11yGate and its maintainers never change it for you. It is not needed for the gate, the comment, suggested changes or SARIF.

<a id="doctor-permissions"></a>

### 2. `permissions:` per mode

Set the job token's scopes in the workflow `permissions:` block ([GitHub Docs: workflow syntax, `permissions`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions); [Modifying the permissions for the GITHUB_TOKEN](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token#modifying-the-permissions-for-the-github_token)). Grant only what the mode needs:

| Mode | `contents` | `issues` | `pull-requests` | `security-events` |
| --- | --- | --- | --- | --- |
| Gate and job summary only | `read` | — | — | — |
| `comment: true` (summary comment) | `read` | `write` | — | — |
| Suggested changes (`suggest-fixes`) | `read` | `write` | `write` | — |
| Model-fix draft PRs (`model-fixes: on`) | `write` | `write` | `write` | — |
| SARIF upload to code scanning | `read` | — | — | `write` |

SARIF upload with `github/codeql-action/upload-sarif` needs `security-events: write` ([GitHub Docs: Uploading a SARIF file to GitHub](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/integrate-with-existing-tools/upload-sarif-file#uploading-a-code-scanning-analysis-with-github-actions)). Without the write scopes, A11yGate warns and reports only.

<a id="doctor-checkout"></a>

### 3. Check out the pull request head commit

Use `actions/checkout` with `ref: ${{ github.event.pull_request.head.sha }}`. On `pull_request` events, `GITHUB_SHA` and the default checkout are the merge commit of the pull request merge branch, not the head commit ([GitHub Docs: `pull_request` event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request); [actions/checkout README: Checkout pull request HEAD commit instead of merge commit](https://github.com/actions/checkout#checkout-pull-request-head-commit-instead-of-merge-commit)).

- Why: the isolated verifier applies each model draft in a disposable worktree pinned to the scanned commit, the pull request head SHA, and suggestions map findings to lines in that commit.
- Otherwise: with the merge-commit checkout, the scanned tree does not match the head commit. Model-fix candidates are discarded as stale, nothing is published, and the action logs a warning. The gate result and exit code do not change.

### 4. Fork pull requests

For `pull_request` workflows from forks, the `GITHUB_TOKEN` is read-only and secrets from the base repository are not passed to the runner ([GitHub Docs: Workflows in forked repositories](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflows-in-forked-repositories); [Using secrets in GitHub Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)).

- On fork pull requests the gate and job summary still run. Comments, suggested changes and SARIF upload need write scopes. A comment that cannot be posted fails the step (exit 1), so the example sets `comment` only for same-repository pull requests and skips the SARIF upload for forks. Model-provider keys are not available, and model-fix draft PRs are never opened for forks.
- Do not switch to `pull_request_target` to get a write token for fork code. Keep `pull_request`.

Automated testing only. Not a WCAG audit, certification or legal advice.

## Automatic preflight

Before the gate, the Action runs an advisory `a11ygate doctor` preflight. Failed
or unknown checks warn and continue; there is no strict Action input. It checks
the real checkout SHA, job permissions when available, the Actions PR setting
through a read-only API, Node, requested engine peers, Chromium when model
verification needs it, and model provider configuration. It never opens a PR as
a probe or changes repository settings. JSON-only runs need no browser peers.
See [Doctor](../docs/integrations/github-action.md#doctor) for detection limits,
permissions-context signals and all check explanations. For a separate local
check, use `a11ygate doctor`; add `--strict` to exit 1 on failed checks.

## Inputs

| Input | Default | Purpose |
| --- | --- | --- |
| `current` | required | Axe JSON paths, one per line. |
| `baseline` | empty | Baseline JSON paths, one per line. |
| `threshold` | `serious` | `minor`, `moderate`, `serious`, or `critical`. |
| `markdown` | temp file | Where to write the Markdown summary. |
| `json` | temp file | Where to write the JSON result. |
| `update-baseline` | empty | Path to overwrite with the current results. |
| `comment` | `false` | Post or update a single pull request comment. |
| `suggest-fixes` | `true` | With `comment: true`, also post rule-based suggested changes on lines in the pull request diff. |
| `suggest-lang` | `en` | Language code for the `html-has-lang` suggestion. |
| `model-fixes` | `off` | Experimental model-assisted fix routing. Needs repository opt-in; see [Model-assisted fixes](#model-assisted-fixes-experimental-default-off). |
| `model-fixes-publish` | `draft-pr` | How verified model drafts are published: `draft-pr` or `review-suggestion`. Never ready, approved or merged. |
| `token` | `github.token` | Token for the comment and the suggested changes. |

The comment is marked with `<!-- a11ygate -->` and updated in place on later runs. The job summary receives the same Markdown. The step exits with the CLI code: **0** pass, **1** new violations at or above the threshold, **2** unreadable input.

Commenting needs `issues: write` so the token can create an issue comment on the pull request.

## Weak accessible text (advisory)

The summary and the pull request comment can include a "Weak accessible text (advisory)" section. It lists name-type findings (for example `image-alt`, `link-name`, `button-name`) whose element has a placeholder or generic accessible name such as `image`, `click here` or `img_1234.png`, including elements whose baseline finding is now fixed. It is deterministic and text-only, lists at most 25 names, and never changes the verdict, the exit code, the counts or the CLI output the Action reads. If the comment must be cut to fit GitHub, it keeps its closing disclaimers. To turn it off, set `noWeakTextWarning: true` in `.a11ygate.yml` (there is no environment variable for it). See [docs/weak-text-warning.md](../docs/weak-text-warning.md).

## Suggested changes

When `comment` and `suggest-fixes` are both true, the action also posts pull request review comments with a ```` ```suggestion ```` block. It does this only for **new** findings, only for these rule-based fixes, and only when the element maps to exactly one line inside the pull request diff:

| axe rule | Suggestion |
| --- | --- |
| `label` | Connect the control to its existing visible `<label>` with `for`/`id` (`htmlFor` in JSX), or wrap the control in that label. No suggestion when there is no visible label text. |
| `button-name`, `link-name` | Add `aria-label` from the control's `title` or the name of an icon inside it (image file name, icon name, icon component). Otherwise `aria-label="TODO(a11ygate): add accessible name"`. |
| `image-alt` | Add `alt=""` and a `TODO(a11ygate)` comment asking a person to write a description or confirm the image is decorative. |
| any rule on a `div`/`span` with `onclick` | Change the tag to `<button type="button">`, keeping every attribute and the handler. |
| `html-has-lang` | Add `lang` from `suggest-lang` and a `TODO(a11ygate)` comment to confirm it. |

- A11yGate never commits. A person reviews the suggestion and clicks **Apply suggestion**.
- Text containing `TODO(a11ygate)` is a placeholder, not final text. It may make the automated check pass while the page is still inaccessible. Replace it before merging.
- A11yGate never writes label, alt or aria text of its own.
- The action reads changed files from the checkout (`GITHUB_WORKSPACE`), so run `actions/checkout` first. It matches the HTML that axe reports to source tags in changed `.html`, `.htm`, `.js`, `.mjs`, `.jsx` and `.tsx` files. An element that also matches somewhere else is skipped as ambiguous.
- Findings outside the diff, or with no safe fix, appear only in the summary comment.
- Each review comment contains `<!-- a11ygate-suggestion:<fingerprint> -->`. Later runs update or skip it instead of posting a duplicate.
- Suggested changes need `pull-requests: write`. If posting one fails, the step logs a warning and keeps the gate's exit code.
- This is an automated check of a few rules. It is not a full accessibility review and not a compliance certification.

## Model-assisted fixes (experimental, default off)

This is an early slice of the design in [docs/design/model-written-fix-prs.md](../docs/design/model-written-fix-prs.md). It can ask free-tier model providers (Groq, Gemini, Cloudflare Workers AI) for a draft when provider env vars are set. Every draft is treated as untrusted and validated. When the model path is on, the action runs the isolated verifier: each validated draft is applied in a disposable git worktree pinned to the pull request head commit, the pages that were scanned are re-scanned locally on 127.0.0.1 with headless Chromium and axe, and only a draft that clears its finding without new findings can be published. Logs show only the sanitized outcome (for example `unverified-discarded`, `verify-rejected`, `adapters-failed`).

- **Default off.** The repository must opt in with `modelFixes: true` in `.a11ygate.yml` at the repository root. The `model-fixes` input or `A11YGATE_MODEL_FIXES` can explicitly turn it off; neither can enable it without repository consent:

  ```yaml
  modelFixes: true
  ```

- A missing file, a missing key, `modelFixes: false`, or any other value is a repository denial. The input and env cannot override it. An explicit `off` in either the input or env always wins.
- Only `color-contrast`, `image-alt` and ARIA accessible-name findings that map to exactly one place, with no rule-based suggestion, are eligible. A rule-based suggestion always takes precedence.
- When models are off, no provider is configured, every provider fails, or the budget is used up, the action posts exactly the rule-based suggestions described above. The gate result and exit code do not change.
- Verified drafts are only ever published as a **draft** pull request (`model-fixes-publish: draft-pr`, the default) or a review comment labelled "model-drafted, needs human review" (`review-suggestion`), with provider, model, finding fingerprint, source commit and re-scan evidence. A11yGate never marks them ready, approves or merges them, and dedupes by commit and finding. Without `pull-requests: write` and `contents: write` it warns and reports only; the exit code does not change.
- Rule-based suggestions keep their `TODO(a11ygate)` placeholders. A11yGate does not invent alt, label or accessible-name text.

### Isolated re-scan in the action

- **Routes** come from the `url` of each `current` axe JSON file (for example `http://127.0.0.1:4173/cart.html` → `cart.html`), served from the checkout on 127.0.0.1. The original URL is never fetched. Axe tags come from the inputs' `toolOptions.runOnly` when they all agree, otherwise the CLI scan tags. Pages that need a build step or a click to show a finding (for example an open dialog) are not covered yet.
- **Checkout:** the workspace must be at the pull request head commit, for example `actions/checkout@v4` with `ref: ${{ github.event.pull_request.head.sha }}`. The default merge-commit checkout is skipped with a warning and drafts are discarded.
- **Chromium:** `playwright` and `@axe-core/playwright` are resolved from the consumer's checkout (`npm ci`), and Playwright Chromium must already be installed (`npx playwright install --with-deps chromium`) before the action runs. If either is missing, verification fails closed: a sanitized warning is logged, nothing is published, and the exit code does not change.
- **Permissions:** opening a draft fix PR needs `contents: write` and `pull-requests: write` on the job. Without them (403) or on a rate limit (429) the action reports only.
- Draft fix PRs target the scanned head branch of same-repository pull requests only (never forks). GitHub does not offer draft pull requests on every plan; when it refuses one, the draft is posted as a labelled review suggestion instead.

### Offline stub provider (demo and development only)

`A11YGATE_MODEL_PROVIDERS=stub` registers an offline stub adapter so the full path (route → draft → validate → re-scan → draft PR) can be demonstrated without provider keys. It makes no network request and only inserts `TODO(a11ygate)` placeholders (for example `aria-label="TODO(a11ygate): name this control"`), or a TODO review comment for contrast; it never writes real alt, label or name text. It is never registered unless `stub` is listed explicitly, still needs `modelFixes: true`, `model-fixes: on` and a request budget and timeout, and is not meant for production use.

```yaml
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      # npm ci and npx playwright install --with-deps chromium, then your axe scan
      - uses: DaveEliranAssistant/a11ygate-action@v1
        env:
          A11YGATE_MODEL_PROVIDERS: stub        # demo/dev only
          A11YGATE_MODEL_MAX_REQUESTS: '5'
          A11YGATE_MODEL_TIMEOUT_MS: '10000'
        with:
          current: a11y-results/index.json
          comment: true
          model-fixes: on
```

### Providers, order and environment variables

Providers are tried in this order: **Groq → Gemini → Cloudflare Workers AI → rule-based (F1) suggestions**. A provider is skipped when it is not in the allowlist, its credentials or model ID are missing, the model ID is not in the expected format, or it already failed in this run. Nothing is called unless every item below is set.

| Variable | Purpose |
| --- | --- |
| `A11YGATE_MODEL_FIXES` / `model-fixes` input | `on` to request model drafts, `off` to disable them. Omitted values use YAML; the default without YAML is off. Always needs `modelFixes: true` in `.a11ygate.yml`. |
| `A11YGATE_MODEL_PROVIDERS` | Allowlist, for example `groq,gemini,cloudflare`. Order of trial is always the order above. Empty means no provider. |
| `A11YGATE_MODEL_MAX_REQUESTS` | Request budget per run, 1–100. Default 0: no requests. Retries count against it. When it is used up, no further model call is made. |
| `A11YGATE_MODEL_TIMEOUT_MS` | Per-request deadline, 1–120000. Default 0: no requests. A timed-out request still counts against the budget. |
| `A11YGATE_MODEL_MAX_OUTPUT_TOKENS` | Optional output-token cap per request, up to 4096. Default 1024. |
| `GROQ_API_KEY`, `A11YGATE_MODEL_GROQ_MODEL` | Groq credentials and an explicit model ID. No default model. |
| `GEMINI_API_KEY`, `A11YGATE_MODEL_GEMINI_MODEL` | Gemini API key (sent in the `x-goog-api-key` header, never in the URL) and an explicit model ID. |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `A11YGATE_MODEL_CLOUDFLARE_MODEL` | Workers AI token, 32-hex account ID and an explicit `@cf/...` model ID. |
| `A11YGATE_MODEL_ALLOW_PAID`, `A11YGATE_MODEL_MAX_COST_USD` | Separate paid opt-in. Default `false` and `0`. No paid adapter ships in this version, so these have no effect on the built-in providers. |

Pass credentials as repository or organization secrets in the workflow `env:` only. Never commit them or put them in `.a11ygate.yml`.

### Rate limits and quotas

- On HTTP 429 or a free-quota signal, A11yGate reads `Retry-After` and provider reset signals (Groq `x-ratelimit-reset-*`, Gemini `RetryInfo`, Cloudflare's daily reset at 00:00 UTC), puts that provider on cooldown, and moves to the next allowed provider. It does not wait for the cooldown. Without a reset signal, the provider stays off for the rest of the run.
- Transient errors (5xx, network) get at most 2 retries with jittered backoff of up to 2 seconds, inside the request budget. Auth errors, unknown models, unsupported regions and timeouts are not retried; the provider is skipped for the rest of the run.
- A11yGate does not rotate keys, upgrade accounts or move to paid usage. When every provider is cooling or failed, it returns to rule-based suggestions.
- A key alone does not prove that requests are free. Use dedicated free-plan credentials or provider-side billing limits. If an account has billing enabled, usage above the free allowance may be charged by the provider.

Free-tier notes. Only the Cloudflare figures are sourced; recheck before relying on any of them:

- **Cloudflare Workers AI:** 10,000 Neurons/day free, reset at 00:00 UTC. Usage above that is $0.011 per 1,000 Neurons on Workers Paid, and some models require paid billing. Source: <https://developers.cloudflare.com/workers-ai/platform/pricing/> (fetched 2026-11-13). Neurons do not map to a fixed number of requests.
- **Groq:** has a free plan with organization-level rate limits and HTTP 429 responses (<https://console.groq.com/docs/rate-limits>, fetched 2026-11-13). Exact quotas: **unverified**.
- **Gemini:** has a free tier with model- and project-dependent limits (<https://ai.google.dev/gemini-api/docs/rate-limits>, fetched 2026-11-13). Exact quotas: **unverified**.

### What is sent, and privacy

- **Sent:** the rule ID (for example `color-contrast`), the file extension, the line count and the exact mapped source lines of one element (at most 4 KB), plus fixed instructions. Credentials go only in the authentication header to the fixed provider endpoint.
- **Not sent:** file paths, repository names, commits, finding IDs, full files, the page, the scan report, screenshots or images.
- **Skipped entirely (no request):** snippets that contain secret-shaped strings or credential words, `value=` attributes or hidden inputs, URLs with query strings or fragments, private or internal hosts, email addresses or phone-like numbers, scripts or event handlers, and files such as `.env*`, `.git`, `.npmrc`, keys and certificates. Those findings get rule-based output only.
- Replies are untrusted. They are size-capped, must be JSON, and go through the same draft validator as any other draft (path, range, blob hash, no scripts, no check suppression). A reply that writes alt, label or accessible-name text instead of a `TODO(a11ygate)` placeholder is rejected.
- Raw prompts, replies and error bodies are not logged. Provider retention, training use and regional processing are **unverified** here. A11yGate makes no "no storage" or "no training" claim. Repository owners must check and accept each provider's current terms before enabling it.

A manual live check, `scripts/modelfix-live-smoke.mjs`, is not run by CI or any npm script. It sends one synthetic fixture snippet per provider and needs `A11YGATE_LIVE_SMOKE=1` plus your own credentials. The repository also ships `.github/workflows/provider-smoke.yml`, which runs that script on manual dispatch only (never on pull requests, pushes or a schedule). Each provider runs only if its repository secrets exist (`GROQ_API_KEY` + `A11YGATE_MODEL_GROQ_MODEL`; `GEMINI_API_KEY` + `A11YGATE_MODEL_GEMINI_MODEL`; `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` + `A11YGATE_MODEL_CLOUDFLARE_MODEL`); otherwise it is reported as skipped and the job still passes. It uploads a sanitized `provider-smoke.json` artifact (provider, model, latency, result, token counts) with no prompts, replies or credentials.

Automated testing only. Not a WCAG audit, certification or legal advice.

## Copy-paste workflow

This is [`examples/github-action/a11ygate.yml`](../examples/github-action/a11ygate.yml), the same file the tests run. It checks out the pull request head commit, sets `permissions:` for the comment, suggestions and SARIF, and reads committed axe JSON for `http://127.0.0.1:4173/`. Replace the fixture paths with your own scan output.

<!-- include:examples/github-action/a11ygate.yml -->
```yaml
# A11yGate GitHub Action example. This is the file docs/integrations/github-action.md and
# action/README.md include, and tests/github-action-docs.test.ts runs its gate command.
# Copy it to .github/workflows/a11ygate.yml. It reads committed local axe JSON for
# http://127.0.0.1:4173/ only; replace the fixture paths with your own scan output.
# Automated testing only. Not a WCAG audit, certification or legal advice.
name: A11yGate

on:
  pull_request:

permissions:
  contents: read # checkout; use write only for model-fix draft PRs
  issues: write # the summary comment on the pull request
  pull-requests: write # suggested changes; model-fix draft PRs
  security-events: write # SARIF upload to code scanning

jobs:
  a11y:
    runs-on: ubuntu-latest
    steps:
      # Check out the pull request head commit, not the default merge commit.
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npm run cli:build
      - name: Write SARIF from the local fixtures
        run: node packages/cli/dist/cli.mjs --current examples/github-action/fixtures/current.json --baseline examples/github-action/fixtures/baseline.json --threshold serious --format sarif --out-dir a11y-results
      # Fork pull requests get a read-only token, so only upload from same-repository pull requests.
      - name: Upload SARIF
        if: ${{ !cancelled() && github.event.pull_request.head.repo.full_name == github.repository }}
        uses: github/codeql-action/upload-sarif@v4
        with:
          sarif_file: a11y-results/a11ygate.sarif
          category: a11ygate
      # Outside this repository use DaveEliranAssistant/a11ygate/action@<ref>.
      - uses: ./action
        with:
          current: examples/github-action/fixtures/current.json
          baseline: examples/github-action/fixtures/baseline.json
          threshold: serious
          # A comment that cannot be posted fails the step, so only comment on same-repository pull requests.
          comment: ${{ github.event.pull_request.head.repo.full_name == github.repository }}
```

To produce your own axe JSON, a Playwright test in the repository you are auditing can write it. Serve the site on 127.0.0.1 in the job first. A11yGate is the gate, so the test should not fail on violations itself.

```ts
import { test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdir, writeFile } from 'node:fs/promises';

test('home', async ({ page }) => {
  await page.goto('http://127.0.0.1:4173/');
  const results = await new AxeBuilder({ page }).analyze();
  await mkdir('a11y-results', { recursive: true });
  await writeFile('a11y-results/home.json', JSON.stringify(results, null, 2));
});

test('cart', async ({ page }) => {
  await page.goto('http://127.0.0.1:4173/cart');
  const results = await new AxeBuilder({ page }).analyze();
  await mkdir('a11y-results', { recursive: true });
  await writeFile('a11y-results/cart.json', JSON.stringify(results, null, 2));
});
```

`@axe-core/playwright` belongs in the project under test. It is not a runtime dependency of the A11yGate web app.

To accept the current tree as the next baseline, run the action with `update-baseline: a11y/baseline.json` and commit the file. The gate still exits 1 when the current run has new violations, including on the run that writes the file.


### Shared configuration

Explicit Action inputs override environment variables, then `.a11ygate.yml`, then defaults. Empty `threshold` and `model-fixes` inputs allow YAML to apply. The Action reads saved axe JSON, so its gate uses `failOn`, `baseline`, `formats`, and `outDir`; live crawl/auth settings apply to the separate `scan` command. Doctor also reads `engines` and `modelFixes`, and model suggestions honor repository consent. See [all keys, environment names and command scopes](../docs/configuration.md). `a11ygate config print ci` explains the effective configuration without reading credential files.
