import { AXE_TAGS } from '@/lib/scan/report';
import { isImpact, type AxeResults, type AxeViolation } from '@/lib/types';
import { axeJsonByteLength } from '@/lib/limits';
import { accessibleTextFromHtml, WEAK_TEXT_RULES, weakTextReason } from '@/lib/weak-text';
import type { Engine } from './types';
import { normalizeAxeResults } from './normalized';

export type AxeLike = {
  testEngine: { version: string };
  timestamp: string;
  testEnvironment?: unknown;
  violations: { id: string; impact?: string | null; tags: string[]; help: string; helpUrl: string; nodes: { target: unknown[]; html: string; impact?: string | null }[] }[];
  passes?: unknown;
};

/** Bounds for the advisory pass evidence kept per page. */
export const NAME_PASS_MAX_NODES = 100;
/** Nodes whose HTML or selector is longer are dropped whole (never clipped, so redaction sees full values). */
export const NAME_PASS_MAX_HTML = 300;
export const NAME_PASS_MAX_SELECTOR = 300;
const NAME_RULES = new Set(WEAK_TEXT_RULES);

/**
 * Name-rule pass nodes (target + HTML snippet) for the advisory weak accessible text check, so a scan JSON
 * passed to `ci --current` can show the new name of an element whose finding was fixed. Only nodes whose
 * name the checker would flag are kept (strong names are never stored), so ordinary passes cannot use up
 * the per-page budget. HTML is kept whole or not at all: a node whose snippet or selector is over the limit
 * is dropped, never sliced, so the scan's redaction always sees complete values. Malformed nodes are
 * dropped without coercion; never throws.
 */
export function namePassEvidence(passes: unknown): NonNullable<AxeResults['passes']> {
  const out: NonNullable<AxeResults['passes']> = [];
  if (!Array.isArray(passes)) return out;
  let budget = NAME_PASS_MAX_NODES;
  for (const rule of passes as unknown[]) {
    if (budget <= 0) break;
    if (!rule || typeof rule !== 'object') continue;
    const { id, nodes } = rule as { id?: unknown; nodes?: unknown };
    if (typeof id !== 'string' || !NAME_RULES.has(id) || !Array.isArray(nodes)) continue;
    const kept: { target: string[]; html: string }[] = [];
    for (const node of nodes as unknown[]) {
      if (budget <= 0) break;
      if (!node || typeof node !== 'object') continue;
      const { target, html } = node as { target?: unknown; html?: unknown };
      if (typeof html !== 'string' || html.length > NAME_PASS_MAX_HTML || !Array.isArray(target)) continue;
      const parts = target.map((part: unknown) => typeof part === 'string' ? part
        : Array.isArray(part) && part.every((p) => typeof p === 'string') ? part.join(' ') : '');
      if (!parts.length || parts.some((part) => !part.trim()) || parts.join(' ').length > NAME_PASS_MAX_SELECTOR) continue;
      if (!weakSnippet(html)) continue;
      kept.push({ target: parts, ...nestedTarget(target), html });
      budget -= 1;
    }
    if (kept.length) out.push({ id, nodes: kept });
  }
  return out;
}

function weakSnippet(html: string): boolean {
  const name = accessibleTextFromHtml(html);
  return !!name && weakTextReason(name.text, name) !== null;
}

/**
 * Report-wide bound for the optional pass evidence: if the serialized scan report would be larger than the
 * gate's input limit, every `passes` array is removed, so the evidence can never make a scan JSON that would
 * otherwise be accepted by `ci`/`report` too large. Returns the report unchanged when it fits.
 */
export function fitNamePassEvidence<R extends { results?: readonly AxeResults[] }>(report: R, json: string, maxBytes: number): { report: R; json: string; stripped: boolean } {
  if (axeJsonByteLength(json) <= maxBytes || !report.results?.some((r) => r.passes !== undefined)) return { report, json, stripped: false };
  const stripped = { ...report, results: report.results.map(({ passes, ...rest }) => { void passes; return rest; }) };
  return { report: stripped, json: `${JSON.stringify(stripped, null, 2)}\n`, stripped: true };
}

/**
 * `{ axeTarget }` when the axe target has a shadow-DOM path (a nested array of two or more strings) that the
 * flat `target` joins into one string; `{}` otherwise. Keeps frame and shadow boundaries apart for the
 * advisory: `["#host", "button"]` (inside iframe #host) and `[["#host", "button"]]` (inside #host's shadow
 * root) both flatten to `#host button`. Advisory evidence only; the gate reads the flat `target`.
 */
function nestedTarget(target: readonly unknown[]): { axeTarget?: (string | string[])[] } {
  if (!target.some((part) => Array.isArray(part) && part.length > 1)) return {};
  if (!target.every((part) => typeof part === 'string' || (Array.isArray(part) && part.every((p) => typeof p === 'string')))) return {};
  return { axeTarget: target.map((part) => Array.isArray(part) ? (part.length === 1 ? part[0] as string : [...part as string[]]) : part as string) };
}

function flattenTarget(target: readonly unknown[]): string[] {
  return target.map((part) => (Array.isArray(part) ? part.map(String).join(' ') : String(part))).filter((s) => s.trim().length > 0);
}

export function toAxeResults(url: string, axe: AxeLike, userAgent: string): AxeResults {
  const violations: AxeViolation[] = axe.violations
    .map((v) => ({
      id: v.id,
      impact: isImpact(v.impact) ? v.impact : null,
      tags: [...v.tags],
      help: v.help || v.id,
      helpUrl: v.helpUrl || `https://dequeuniversity.com/rules/axe/${v.id}`,
      nodes: v.nodes
        .map((n) => ({ target: flattenTarget(n.target), ...nestedTarget(n.target), html: n.html, ...(n.impact !== undefined ? { impact: isImpact(n.impact) ? n.impact : null } : {}) }))
        .filter((n) => n.target.length > 0),
    }))
    .filter((v) => v.nodes.length > 0);
  return {
    url,
    timestamp: new Date(axe.timestamp).toISOString(),
    testEngine: { version: axe.testEngine.version },
    violations,
    toolOptions: { runOnly: { type: 'tag', values: [...AXE_TAGS] } },
    scanConfig: { source: 'a11ygate scan', readOnly: true, browser: 'chromium', userAgent },
    ...(axe.testEnvironment && typeof axe.testEnvironment === 'object' ? { testEnvironment: axe.testEnvironment as Record<string, unknown> } : {}),
    scanStatus: 'complete',
    nestedTargets: true,
    ...withNamePasses(axe.passes),
  };
}

function withNamePasses(passes: unknown): Pick<AxeResults, 'passes'> {
  try {
    const evidence = namePassEvidence(passes);
    return evidence.length ? { passes: evidence } : {};
  } catch {
    return {};
  }
}

/** Reuses the caller's browser page/session; does not navigate or launch browsers. */
export function createAxeEngine<Context>(analyze: (context: Context) => Promise<AxeLike>, userAgent: string): Engine<Context, AxeResults> {
  return {
    id: 'axe',
    displayName: 'axe-core',
    run: async (context, url) => toAxeResults(url, await analyze(context), userAgent),
    normalize: normalizeAxeResults,
  };
}
