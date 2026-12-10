/**
 * Node-level element identity for baseline/regression comparison.
 *
 * Pure and browser-safe: it only reads the axe node data that is already in the
 * results JSON (`html`, and `ancestry`/`xpath` when the scan recorded them).
 * The fingerprint (lib/fingerprint.ts) stays the reviewable key; identity is only
 * used to decide whether a current node is the same element as a baseline node.
 */

export type MatchMode = 'identity' | 'fingerprint';
export const DEFAULT_MATCH_MODE: MatchMode = 'fingerprint';

export function isMatchMode(value: unknown): value is MatchMode {
  return value === 'identity' || value === 'fingerprint';
}

export type NodeIdentity = {
  tag: string;
  /** Sorted name=value pairs of attributes a fix is unlikely to add or change. */
  attrKey: string;
  /** Normalised text content of the html snippet. */
  text: string;
  /** Structural path from axe `ancestry` (prefix a:) or `xpath` (prefix x:), when recorded. */
  path?: string;
};

/** Attributes a legitimate fix may add, remove or change; excluded from the attribute key. */
const FIX_PRONE = new Set(['id', 'class', 'style', 'for', 'role', 'tabindex', 'title', 'alt', 'lang', 'hidden', 'inert', 'name', 'width', 'height']);

function fixProne(name: string): boolean {
  return FIX_PRONE.has(name) || name.startsWith('aria-') || name.startsWith('data-');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (match, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('#')) {
      const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number(lower.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : '\ufffd';
    }
    return Object.hasOwn(ENTITIES, lower) ? ENTITIES[lower] : match;
  });
}

const OPEN_TAG = /^\s*<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

// Consume quoted values as a unit so a `>` inside one cannot end the tag.
// A snippet may end mid-tag or mid-attribute.
const MARKUP = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z][\w:-]*(?=[\s/>]|$)(?:[^"'<>]|"[^"]*"|'[^']*')*(?:>|"[^"]*$|'[^']*$|$)/gi;

function flatten(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const parts: string[] = [];
  for (const part of value) {
    if (typeof part === 'string' && part.trim()) parts.push(part.trim());
    else if (Array.isArray(part) && part.length > 0 && part.every((p) => typeof p === 'string' && p.trim())) parts.push(part.join(' '));
    else return undefined;
  }
  return JSON.stringify(parts);
}

/**
 * Derive an element identity from an axe node. Returns null when the snippet has
 * no parsable opening tag (such nodes are matched by fingerprint only).
 */
export function nodeIdentity(node: { html?: unknown; ancestry?: unknown; xpath?: unknown }): NodeIdentity | null {
  if (typeof node.html !== 'string') return null;
  const open = OPEN_TAG.exec(node.html);
  if (!open) return null;
  const tag = open[1].toLowerCase();
  const attrs: [string, string][] = [];
  for (const m of (open[2] ?? '').matchAll(ATTRIBUTE)) {
    const name = m[1].toLowerCase();
    if (fixProne(name)) continue;
    const value = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
    attrs.push([name, value]);
  }
  attrs.sort(([a], [b]) => a.localeCompare(b));
  const rest = node.html.slice(open[0].length);
  const text = decodeEntities(rest.replace(MARKUP, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  const identity: NodeIdentity = { tag, attrKey: attrs.length ? JSON.stringify(attrs) : '', text };
  const ancestry = flatten(node.ancestry);
  const xpath = ancestry ? undefined : flatten(node.xpath);
  if (ancestry) identity.path = 'a:' + ancestry;
  else if (xpath) identity.path = 'x:' + xpath;
  return identity;
}

/** An identity is informative when it carries attributes or text that distinguish the element. */
function isInformative(identity: NodeIdentity | null): identity is NodeIdentity {
  return !!identity && (identity.attrKey !== '' || identity.text !== '');
}

export type MatchableNode = {
  fingerprint: string;
  ruleId: string;
  selector: string;
  /** Page scope; nodes are never matched across pages. */
  pageKey: string;
  identity: NodeIdentity | null;
};

export type NodeMatchResult = {
  /** current index -> baseline index */
  currentToBaseline: Map<number, number>;
  baselineToCurrent: Map<number, number>;
  /** Current nodes whose pairing or unmatched identity needs review. */
  ambiguousCurrent: Set<number>;
};

type Level = {
  key: (node: MatchableNode) => string | null;
  /** all: pair k-th to k-th up to min count; equal: only when counts are equal; unique: only when both counts are 1. */
  pairing: 'all' | 'equal' | 'unique';
  fingerprintFallback?: boolean;
  structural?: boolean;
};

function content(identity: NodeIdentity): string {
  return JSON.stringify([identity.tag, identity.attrKey, identity.text]);
}

function fingerprintIdentity(node: MatchableNode): string | null {
  const { identity } = node;
  return identity ? JSON.stringify([node.fingerprint, content(identity), identity.path]) : null;
}

const LEVELS: Level[] = [
  // L0: preserve unchanged raw selectors before pairing other nodes with the same fingerprint and identity.
  { key: (n) => n.identity ? JSON.stringify([fingerprintIdentity(n), n.selector]) : null, pairing: 'all' },
  { key: fingerprintIdentity, pairing: 'all' },
  // L1: same structural path + tag + attribute key (both sides recorded ancestry/xpath).
  { key: (n) => (n.identity?.path ? JSON.stringify([n.identity.path, n.identity.tag, n.identity.attrKey]) : null), pairing: 'equal', structural: true },
  // L2: same content identity, k-th to k-th when counts are equal.
  { key: (n) => (isInformative(n.identity) ? content(n.identity) : null), pairing: 'equal' },
  // L3: same content identity, unique on both sides.
  { key: (n) => (isInformative(n.identity) ? content(n.identity) : null), pairing: 'unique' },
  // Fallback: same fingerprint (the 0.2.0 behaviour).
  { key: (n) => n.fingerprint, pairing: 'all', fingerprintFallback: true },
];

function bucketOf(node: MatchableNode): string {
  return JSON.stringify([node.pageKey, node.ruleId]);
}

function append(groups: Map<string, number[]>, key: string, index: number): void {
  const group = groups.get(key);
  if (group) group.push(index);
  else groups.set(key, [index]);
}

/**
 * One-to-one greedy matching per (page, rule). Each level only sees nodes that
 * earlier levels left unmatched; input order is treated as document order.
 */
export function matchNodes(baseline: readonly MatchableNode[], current: readonly MatchableNode[]): NodeMatchResult {
  const result: NodeMatchResult = {
    currentToBaseline: new Map(),
    baselineToCurrent: new Map(),
    ambiguousCurrent: new Set(),
  };
  const buckets = new Map<string, { b: number[]; c: number[] }>();
  baseline.forEach((node, i) => {
    const key = bucketOf(node);
    const entry = buckets.get(key) ?? { b: [], c: [] };
    entry.b.push(i);
    buckets.set(key, entry);
  });
  current.forEach((node, i) => {
    const key = bucketOf(node);
    const entry = buckets.get(key) ?? { b: [], c: [] };
    entry.c.push(i);
    buckets.set(key, entry);
  });

  for (const { b, c } of buckets.values()) {
    if (b.length === 0 || c.length === 0) continue;
    const baselineKeys = new Set(b.map((i) => fingerprintIdentity(baseline[i])));
    const currentKeys = new Set(c.map((i) => fingerprintIdentity(current[i])));
    for (const level of LEVELS) {
      if (level.fingerprintFallback) {
        const unresolved = new Set(b.flatMap((i) => {
          const identity = baseline[i].identity;
          return !result.baselineToCurrent.has(i) && isInformative(identity) ? [content(identity)] : [];
        }));
        for (const i of c) {
          const identity = current[i].identity;
          if (!result.currentToBaseline.has(i) && isInformative(identity) && unresolved.has(content(identity))) {
            result.ambiguousCurrent.add(i);
          }
        }
      }
      const groupsB = new Map<string, number[]>();
      const groupsC = new Map<string, number[]>();
      for (const i of b) {
        if (result.baselineToCurrent.has(i)) continue;
        const key = level.key(baseline[i]);
        if (key !== null) append(groupsB, key, i);
      }
      for (const i of c) {
        if (result.currentToBaseline.has(i)) continue;
        const key = level.key(current[i]);
        if (key !== null) append(groupsC, key, i);
      }
      for (const [key, bs] of groupsB) {
        const cs = groupsC.get(key);
        if (!cs) continue;
        if (level.pairing === 'equal' && bs.length !== cs.length) continue;
        if (level.pairing === 'unique' && (bs.length !== 1 || cs.length !== 1)) continue;
        const count = Math.min(bs.length, cs.length);
        for (let k = 0; k < count; k += 1) {
          const before = baseline[bs[k]];
          const after = current[cs[k]];
          const conflicts = before.identity !== null && after.identity !== null
            && content(before.identity) !== content(after.identity);
          const beforePath = before.identity?.path;
          const afterPath = after.identity?.path;
          const conflictingPaths = beforePath && afterPath && beforePath !== afterPath;
          const reusedPath = beforePath && beforePath === afterPath
            && before.selector !== after.selector;
          const crossesFingerprint = before.fingerprint !== after.fingerprint;
          // Content alone cannot resolve leftovers from competing same-fingerprint groups.
          if (crossesFingerprint && !level.structural && (conflictingPaths
            || currentKeys.has(fingerprintIdentity(before)) || baselineKeys.has(fingerprintIdentity(after)))) {
            result.ambiguousCurrent.add(cs[k]);
            continue;
          }
          if (bs.length > 1 || cs.length > 1 || level.structural || reusedPath || conflictingPaths || (level.fingerprintFallback && conflicts)) {
            result.ambiguousCurrent.add(cs[k]);
          }
          result.baselineToCurrent.set(bs[k], cs[k]);
          result.currentToBaseline.set(cs[k], bs[k]);
        }
      }
    }
  }
  return result;
}
