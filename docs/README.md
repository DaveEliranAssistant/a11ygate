# A11yGate docs index

Automated testing only. Not a WCAG audit, certification or legal advice.

Start with the [README](../README.md) (quickstart, CI matrix, troubleshooting summary). The CLI reference is [packages/cli/README.md](../packages/cli/README.md), and changes are in the [CHANGELOG](../packages/cli/CHANGELOG.md).

## Limits

- [What A11yGate does not do](what-a11ygate-does-not-do.md): manual audits, assistive-technology testing, legal advice and certification are out of scope.
- [Known limits](known-limits.md): gaps recorded for each merged task (A11Y-R23 to A11Y-R61), and tasks not included.
- [Evidence policy](CI_EVIDENCE_POLICY.md): coverage and manual-evidence limits.

## Getting started and CI

- [Starter setup with `a11ygate init`](integrations/init.md)
- [GitHub Action](integrations/github-action.md) and [GitHub code scanning (SARIF)](integrations/github-code-scanning.md)
- [Jenkins](integrations/jenkins.md)
- [GitLab](../integrations/gitlab/README.md)
- [Azure DevOps](integrations/azure-devops.md)
- [CircleCI](integrations/circleci.md)
- [Bitbucket Pipelines](integrations/bitbucket.md)
- [Framework recipes](recipes/README.md): [Next.js](recipes/nextjs.md), [Vite + React](recipes/vite-react.md), [Angular](recipes/angular.md), [Storybook](recipes/storybook.md)
- [Troubleshooting](troubleshooting.md): `doctor` messages and gate exit-2 errors
- [Pilot onboarding kit](pilot/README.md): 30-minute quickstart, kickoff checklist, success-criteria template and a pilot terms draft (draft: needs review before use)
- [Outreach kit](pilot/outreach/README.md): DRAFT message templates for warm intros through conversion (Eliran sends each one himself; never sent automatically)
- [Sample deliverables](samples/README.md): prospect summary, pilot results, draft quote and evidence from the demo app
- [Owner runbook](pilot/owner-runbook.md): per-pilot steps from prospect scan to checkout link or invoice, with owner checklists for release, outreach and deployment

## Scanning and configuration

- [Repository configuration (`.a11ygate.yml`)](configuration.md), including [diff-aware PR scans](configuration.md#diff-aware-pr-scans-a11y-r57) and [SPA interaction states](configuration.md#opt-in-spa-interaction-states)
- [Authenticated pages](authenticated-pages.md): storage state, login scripts, sessionStorage, explicit auth checks and screenshot privacy
- [Engines](engines.md): opt-in HTML_CodeSniffer, IBM Equal Access and Lighthouse
- [Baseline mode](baseline-mode.md)
- [Incremental scans](../packages/cli/README.md#incremental-scans-a11y-r60)
- [Multi-project CI runs](../packages/cli/README.md#multi-project-ci-runs)
- [Pilot scoping dry run (`a11ygate estimate`)](../packages/cli/README.md#pilot-scoping-dry-run-a11y-r55)
- [10-minute demo script](pilot/demo-script.md): scripted local demo of the gate catching one new regression, with talk track and objections

## Reports, exports and evidence

- [Weak accessible text (advisory)](weak-text-warning.md): the gate's non-blocking warning for placeholder or generic accessible names
- [Report languages](report-locales.md) (English shipped; pseudo-locales for layout testing)
- PDF report: `a11ygate report pdf <scan.json|out-dir> -o report.pdf` (see the [CLI reference](../packages/cli/README.md) and `a11ygate --help`)
- [Developer handoff tickets](../packages/cli/README.md#developer-handoff-tickets-a11y-r54)
- [Evidence pack](../packages/cli/README.md#evidence-pack-a11ygate-evidence-pack)
- [Trend report](trend-report.md)

## Performance

- [Chromium memory and runtime benchmark](perf/README.md)

## Releases and design

- [0.2.0 upgrade notes](releases/0.2.0-upgrade-notes.md) and [0.2.0 readiness](releases/0.2.0-readiness.md); [0.2.0 readiness refresh, 2026-11](releases/0.2.0-readiness-refresh-2026-11.md) (0.2.0 is not published yet)
- [Upgrade notes under "Unreleased" in the CHANGELOG](../packages/cli/CHANGELOG.md#upgrade-notes) (changes on `main` after 0.2.0)
- [Design draft: model-written fix PRs](design/model-written-fix-prs.md) (not a commitment to ship)
- [Show HN draft](outreach/show-hn-draft.md) (outreach draft)
