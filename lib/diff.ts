import { scanPageKey } from '@/lib/fingerprint';
import { impactRank } from '@/lib/gate';
import { DEFAULT_MATCH_MODE, matchNodes, type MatchMode } from '@/lib/identity';
import type { DiffedFinding, DiffResult, Finding, FindingNode } from '@/lib/types';

export type DiffOptions = { match?: MatchMode };

function byLocation(a: Finding, b: Finding): number {
  return (
    a.path.localeCompare(b.path) ||
    a.ruleId.localeCompare(b.ruleId) ||
    a.selector.localeCompare(b.selector)
  );
}

function indexByFingerprint(findings: readonly Finding[]): Map<string, Finding> {
  const indexed = new Map<string, Finding>();
  for (const finding of findings) {
    const existing = indexed.get(finding.fingerprint);
    if (!existing || (isFindingNode(finding) && impactRank(finding.impact) > impactRank(existing.impact))) {
      indexed.set(finding.fingerprint, isFindingNode(finding) ? strip(finding) : finding);
    }
  }
  return indexed;
}

/**
 * A missing baseline treats every current finding as new.
 * A finding in both runs stays open and keeps the current run's details.
 */
export function diffScans(current: readonly Finding[], baseline: readonly Finding[] | null, options: DiffOptions = {}): DiffResult {
  const mode = options.match ?? DEFAULT_MATCH_MODE;
  if (mode === 'identity') {
    return diffNodes(current.map(asNode), baseline === null ? null : baseline.map(asNode));
  }
  const base = indexByFingerprint(baseline ?? []);
  const next = indexByFingerprint(current);

  const newFindings: DiffedFinding[] = [];
  const stillOpen: DiffedFinding[] = [];
  for (const finding of next.values()) {
    if (base.has(finding.fingerprint)) {
      stillOpen.push({ ...finding, status: 'still-open' });
    } else {
      newFindings.push({ ...finding, status: 'new' });
    }
  }

  const fixedFindings: DiffedFinding[] = [];
  for (const finding of base.values()) {
    if (!next.has(finding.fingerprint)) {
      fixedFindings.push({ ...finding, status: 'fixed' });
    }
  }

  return assemble(newFindings, fixedFindings, stillOpen);
}

function assemble(newFindings: DiffedFinding[], fixedFindings: DiffedFinding[], stillOpen: DiffedFinding[]): DiffResult {
  newFindings.sort(byLocation);
  fixedFindings.sort(byLocation);
  stillOpen.sort(byLocation);

  const statusOrder = { new: 0, fixed: 1, 'still-open': 2, unassessed: 3 } as const;
  const all = [...newFindings, ...fixedFindings, ...stillOpen].sort(
    (a, b) => statusOrder[a.status] - statusOrder[b.status] || byLocation(a, b),
  );

  return { newFindings, fixedFindings, stillOpen, all };
}

function isFindingNode(finding: Finding): finding is FindingNode {
  return 'identity' in finding && 'pageKey' in finding;
}

/** Plain findings (no identity data) still take part, matched by fingerprint only. */
function asNode(finding: Finding): FindingNode {
  return isFindingNode(finding) ? finding : { ...finding, pageKey: scanPageKey(finding.url), identity: null };
}

/** Same representative as findingsFromResults(): the first node with the highest impact. */
function representative<T extends Finding>(nodes: readonly T[]): T {
  return nodes.reduce((best, node) => (impactRank(node.impact) > impactRank(best.impact) ? node : best));
}

function strip(node: FindingNode): Finding {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { pageKey, identity, ...finding } = node;
  return finding;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = out.get(id);
    if (group) group.push(item);
    else out.set(id, [item]);
  }
  return out;
}

/**
 * Identity mode: nodes are matched one-to-one (lib/identity.ts), then reported per
 * fingerprint so outputs keep the fingerprint as their key.
 */
function diffNodes(current: readonly FindingNode[], baseline: readonly FindingNode[] | null): DiffResult {
  const base = baseline ?? [];
  const match = matchNodes(base, current);
  const newFindings: DiffedFinding[] = [];
  const stillOpen: DiffedFinding[] = [];
  const fixedFindings: DiffedFinding[] = [];

  const currentIndexed = current.map((node, index) => ({ node, index }));
  const byFingerprint = ({ node }: { node: FindingNode }) => JSON.stringify([node.pageKey, node.fingerprint]);
  for (const group of groupBy(currentIndexed, byFingerprint).values()) {
    const fresh = group.filter(({ index }) => !match.currentToBaseline.has(index));
    const retained = group.filter(({ index }) => match.currentToBaseline.has(index));
    if (fresh.length) {
      const finding: DiffedFinding = { ...strip(representative(fresh.map(({ node }) => node))), status: 'new' };
      if (group.length > 1) finding.nodeCounts = { baseline: 0, current: fresh.length };
      if (fresh.some(({ index }) => match.ambiguousCurrent.has(index))) {
        finding.identityAmbiguous = true;
        finding.assessmentReason = 'Ambiguous element identity. An unmatched occurrence is reported as new.';
      }
      newFindings.push(finding);
    }
    if (retained.length) {
      const finding: DiffedFinding = {
        ...strip(representative(retained.map(({ node }) => node))),
        status: 'still-open',
        matchedBy: 'fingerprint',
      };
      const changes = retained.flatMap(({ node, index }) => {
        const previous = base[match.currentToBaseline.get(index)!];
        if (previous.fingerprint === node.fingerprint) return [];
        return [{
          previousFingerprint: previous.fingerprint,
          previousSelector: previous.selector,
          selector: node.selector,
        }];
      });
      if (changes.length) {
        finding.matchedBy = 'identity';
        finding.previousFingerprint = changes[0].previousFingerprint;
        finding.previousSelector = changes[0].previousSelector;
        finding.selectorChanges = changes;
      }
      if (group.length > 1) finding.nodeCounts = { baseline: retained.length, current: retained.length };
      if (retained.some(({ index }) => match.ambiguousCurrent.has(index))) {
        finding.identityAmbiguous = true;
        finding.assessmentReason = 'Ambiguous element identity. A paired occurrence needs review.';
      }
      stillOpen.push(finding);
    }
  }

  const baseIndexed = base.map((node, index) => ({ node, index }));
  for (const group of groupBy(baseIndexed, byFingerprint).values()) {
    const gone = group.filter(({ index }) => !match.baselineToCurrent.has(index));
    if (!gone.length) continue;
    const finding: DiffedFinding = { ...strip(representative(gone.map(({ node }) => node))), status: 'fixed' };
    if (group.length > 1) {
      finding.nodeCounts = { baseline: group.length, current: group.length - gone.length, fixed: gone.length };
    }
    fixedFindings.push(finding);
  }

  return {
    ...assemble(newFindings, fixedFindings, stillOpen),
    occurrenceCounts: {
      new: current.length - match.currentToBaseline.size,
      fixed: base.length - match.baselineToCurrent.size,
      stillOpen: match.currentToBaseline.size,
      unassessed: 0,
    },
  };
}
