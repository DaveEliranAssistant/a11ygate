import { DISCLAIMER, LEGAL_DISCLAIMER } from '@/lib/copy';
import { formatStandards } from '@/lib/mapping';
import { findingGuidance } from '@/lib/guidance';
import type { ManualCheck } from '@/lib/manual-evidence';
import type { DiffResult, Impact, Verdict } from '@/lib/types';
import { WEAK_TEXT_MAX_ROWS, WEAK_TEXT_NOTICE, type WeakTextWarning } from '@/lib/weak-text';

export type SummaryInput = {
  projectName: string;
  verdict: Verdict;
  threshold: Impact | 'none';
  diff: DiffResult;
  generatedAt: string;
  reason: string;
  manualChecks?: ManualCheck[];
  synthetic?: boolean;
  /** Advisory weak-accessible-text warnings; rendered only when non-empty. Never affects verdict or counts. */
  weakText?: readonly WeakTextWarning[];
};

export function cell(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\\`*_\[\]()!|]/g, '\\$&').replace(/[\r\n]/g, ' ');
}

function findingLine(finding: DiffResult['all'][number]): string {
  const selector = finding.selector.replace(/`/g, "'");
  const impact = finding.impact ?? 'unspecified';
  const guidance = findingGuidance(finding);
  return `- **${cell(finding.ruleId)}** (${impact}) on \`${cell(finding.url)}\` — \`${cell(selector)}\` — ${cell(finding.help)} — ${cell(formatStandards(finding.tags))}\n  - Affected element: \`${cell(finding.html)}\`; fingerprint: \`${cell(finding.fingerprint)}\`.\n  - User impact: ${cell(guidance.userImpact)}\n  - Remediation: ${cell(guidance.remediation)}\n  - Verification: ${guidance.verification.map(cell).join(' ')}${finding.assessmentReason ? '\n  - Assessment: '+cell(finding.assessmentReason) : ''}`;
}

function section(title: string, findings: DiffResult['all']): string[] {
  if (findings.length === 0) return [`## ${title}`, '', 'None.', ''];
  return [`## ${title}`, '', ...findings.map(findingLine), ''];
}

/**
 * Advisory section; empty (no heading at all) when there are no warnings. At most WEAK_TEXT_MAX_ROWS rows
 * are rendered so the section stays small; the count line is what the PR comment keeps if it must shorten.
 */
export function weakTextSection(warnings: readonly WeakTextWarning[] | undefined): string[] {
  if (!warnings?.length) return [];
  const shown = warnings.slice(0, WEAK_TEXT_MAX_ROWS);
  const omitted = warnings.length - shown.length;
  return ['## Weak accessible text (advisory)', '', WEAK_TEXT_NOTICE, '',
    `Flagged accessible names: ${warnings.length}.`, '',
    ...shown.map((w) => `- **${cell(w.ruleId)}** on \`${cell(w.url)}\` — \`${cell(w.selector.replace(/`/g, "'"))}\` — ${w.scope === 'fixed' ? 'finding no longer reported; current name' : 'reported element; name'} (${cell(w.source)}) is "${cell(w.text)}": ${cell(w.why)}.`),
    ...(omitted > 0 ? [`- ${omitted} more not shown here; the JSON result (\`weakText\`) lists up to the first 200.`] : []),
    ''];
}

export function prSummaryMarkdown(input: SummaryInput): string {
  const lines = [
    `# A11yGate — ${cell(input.projectName)}`,
    ...(input.synthetic ? ['SYNTHETIC evidence — not a real audit or customer assessment.'] : []),
    '',
    `**Verdict: ${input.verdict}** (impact threshold: ${input.threshold})`,
    '',
    input.reason,
    '',
    '| Status | Count |',
    '| --- | --- |',
    `| New | ${input.diff.newFindings.length} |`,
    `| Fixed | ${input.diff.fixedFindings.length} |`,
    `| Still open | ${input.diff.stillOpen.length} |`,
    '',
    `Generated: ${input.generatedAt}`,
    '',
    '## Scan coverage and existing debt',
    '',
    `Coverage: ${input.diff.coverage?.status ?? 'unverified'}. Existing debt: ${input.diff.stillOpen.length}; previously reported findings now unassessed: ${input.diff.unassessed?.length ?? 0}. PASS means no detected new threshold violation, not an accessible or certified service.`,
    ...(input.diff.coverage?.issues ?? []).map(i => `- ${i.code === 'missing-page' ? 'Missing page' : cell(i.code)}: ${cell(i.page)} — ${cell(i.detail)}`),
    '',
    '### Unassessed scope',
    ...(input.diff.coverage?.unassessedScope ?? ['Scan coverage was not supplied.']).map(x => '- '+cell(x)),
    '',
    ...section('New', input.diff.newFindings),
    ...section('Fixed', input.diff.fixedFindings),
    ...section('Still open', input.diff.stillOpen),
    ...section('Unassessed — not verified fixed', input.diff.unassessed ?? []),
    ...weakTextSection(input.weakText),
    '## Manual evidence — separate from automated checks',
    'Self-reported, editable human assertions. Reviewer identity and freshness are not verified. These records do not improve the automated gate; absent evidence is unassessed.',
    ...(input.manualChecks?.length ? input.manualChecks.map(c => `- ${cell(c.id)}: ${cell(c.check)}; scope ${cell(c.scope)}; reviewer ${cell(c.reviewer)}; date ${cell(c.date)}; status **${c.status}**; notes ${cell(c.notes)}`) : ['No manual evidence recorded.']),
    '',
    DISCLAIMER,
    LEGAL_DISCLAIMER,
    '',
  ];
  return lines.join('\n');
}
