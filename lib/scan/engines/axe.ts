import { AXE_TAGS } from '@/lib/scan/report';
import { isImpact, type AxeResults, type AxeViolation } from '@/lib/types';
import { WEAK_TEXT_RULES } from '@/lib/weak-text';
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
export const NAME_PASS_MAX_HTML = 300;
const NAME_RULES = new Set(WEAK_TEXT_RULES);

/**
 * Name-rule pass nodes (target + a short HTML snippet) for the advisory weak accessible text check, so a
 * scan JSON passed to `ci --current` can show the new name of an element whose finding was fixed.
 * Bounded per page; malformed nodes are dropped without coercion; never throws.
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
      if (typeof html !== 'string' || !Array.isArray(target)) continue;
      const parts = target.map((part: unknown) => typeof part === 'string' ? part
        : Array.isArray(part) && part.every((p) => typeof p === 'string') ? part.join(' ') : '');
      if (!parts.length || parts.some((part) => !part.trim())) continue;
      kept.push({ target: parts, html: html.slice(0, NAME_PASS_MAX_HTML) });
      budget -= 1;
    }
    if (kept.length) out.push({ id, nodes: kept });
  }
  return out;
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
        .map((n) => ({ target: flattenTarget(n.target), html: n.html, ...(n.impact !== undefined ? { impact: isImpact(n.impact) ? n.impact : null } : {}) }))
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
