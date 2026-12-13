import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';

export function helpText(): string {
  return `a11ygate — accessibility regression gate for axe-core JSON

Usage:
  a11ygate init [--yes] [--target github|jenkins|gitlab|azure-devops] [--pilot] [--url <url>] [--crawl <n>] [--fail-on <impact>]
                       (see a11ygate init --help)
  a11ygate doctor [--strict] [--engines axe,htmlcs,ibm,lighthouse] [--model-fixes on|off]
  a11ygate config validate [file]   Check .a11ygate.yml against schema/a11ygate.schema.json
  a11ygate baseline create [<scan.json|out-dir>] [--output <file>]
  a11ygate review <scan.json|out-dir> --baseline <fingerprints.json> [--list | --group <id> --decision <kind>]
  a11ygate review list|remove|prune --baseline <fingerprints.json> ...  Manage recorded decisions
                       (see a11ygate review --help)
  a11ygate report <scan.json|out-dir> [--baseline <fingerprints.json>] [--out-dir <dir>]
  a11ygate report pdf <scan.json|out-dir> [-o <file.pdf>] [--commit <sha>]  Print report v2 to PDF
  a11ygate ci --projects <projects.yml> [--parallel 1-8] [--out-dir <dir>]
  a11ygate [ci] --current <file> [--current <file>] [--baseline <file>] [options]
  a11ygate export tickets <scan.json|out-dir> --format csv|jira-csv|gh-md [--baseline <file>]
                       (see a11ygate export --help)
  a11ygate prospect <url|scan-dir> | --from <scan-dir> (see prospect --help)
  a11ygate outreach kit --prospect <prospect.yml> (see outreach kit --help)
  a11ygate pilot report --kickoff <evidence.zip> --latest <evidence.zip> --criteria <file.yml>
                       (see a11ygate pilot report --help)
  a11ygate estimate <url> [--max-pages <n>] [--out-dir <dir>] (see estimate --help)
  a11ygate scan <url> [--crawl [n]] [--fail-on <impact>] [--out-dir <dir>] [--format <fmt>]
                       (see a11ygate scan --help)
  a11ygate evidence pack --from <scan-out-dir> [--out <file.zip>] [--commit <sha>]
                       (see a11ygate evidence --help)
  a11ygate trend <dir-of-evidence-packs> [--out-dir <dir>]
                       (see a11ygate trend --help)
  a11ygate license activate <key> | status | deactivate   Paid-tier license (see license --help)

Options:
  -c, --current <file>         Current axe-core JSON. Repeat for more than one file.
                               Each file is one result, an array of results, or { "results": ... }.
  -b, --baseline <file>        Baseline axe-core JSON. Repeatable. Omit to treat every current finding as new.
  -t, --threshold <impact>     minor, moderate, serious, or critical. Default: serious.
                               Exit 1 only when a new finding is at or above this impact.
  -m, --markdown <file>        Also write the Markdown summary to this file. A summary is always printed;
                               with --markdown, the printed copy omits the weak-text advisory section,
                               which is in the file (and in --out-dir's a11ygate.md).
  -j, --json <file>            Write the JSON result to this file. Use - to print JSON instead of Markdown.
      --update-baseline <file> Write a proposed baseline and <file>.review.json with exact accepted findings.
      --manual-evidence <file> Import schemaVersion 1 human evidence separately from automated checks.
      --format <fmt>           Output format: junit, sarif, json, md, or gitlab-codequality. Repeat or comma-separate for several.
                               Requires --out-dir. Exit codes are unchanged.
      --out-dir <dir>          Write a11ygate.json and a11ygate.md here, plus any --format files
                               (a11ygate.junit.xml, a11ygate.sarif).
      --no-weak-text-warning   Omit the advisory "Weak accessible text" section (placeholder or generic
                               accessible names). It never changes the verdict, exit code or counts.
  -h, --help                   Show this help.
      --version                Show the version.

Global options (every command):
      --debug                  Print the stack trace of an unexpected error. Default: off.
                               A11YGATE_DEBUG=1 does the same. Not a scan flag; results are unchanged.

Exit codes:
  0  No detected new finding is at or above the threshold; existing debt/unassessed scope remain.
  1  At least one new finding is at or above the threshold.
  2  Incomplete scan coverage, unsafe outputs, invalid evidence, or unreadable arguments/JSON.

Examples:
  npx @qe-atlas/a11ygate --current axe.json --baseline a11y/baseline.json
  npx @qe-atlas/a11ygate --current home.json --current cart.json --threshold critical --json result.json
  npx @qe-atlas/a11ygate --current axe.json --update-baseline a11y/baseline.json

A file larger than 8 MB is refused. The same diff and gate as the web app are used.
Coverage and manual-evidence flags are included in 0.2.0.
PASS is not legal advice or certification. Baseline updates never clear the current gate result.
${AUTOMATED_TESTING_DISCLAIMER}
`;
}
