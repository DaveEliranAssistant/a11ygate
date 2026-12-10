import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { compareScans } from '@/lib/compare';
import { diffScans } from '@/lib/diff';
import { formatReportFromGate } from '@/lib/report-formats';
import { prSummaryMarkdown } from '@/lib/export-markdown';
import { gateVerdict } from '@/lib/gate';
import { findingNodesFromResults, parseAxeJson } from '@/lib/parse';
import type { AxeNode } from '@/lib/types';
import { minimalResult } from './helpers';

function node(selector: string, html = '<label>Email Address</label>'): AxeNode {
  return { target: [selector], html };
}

function scan(nodes: AxeNode[], id = 'color-contrast', url = 'https://example.test/index.html') {
  return minimalResult({
    url,
    toolOptions: { runOnly: ['wcag2aa'] },
    violations: [{ ...minimalResult().violations[0], id, nodes }],
  });
}

const labelsBefore = scan([node('.signup > label'), node('.contact > label')]);
const labelsAfter = scan([
  node('label[for="signup-email"]', '<label for="signup-email">Email Address</label>'),
  node('label[for="contact-email"]', '<label for="contact-email">Email Address</label>'),
]);

it('pairs the two email labels in input order after their selectors change', () => {
  const diff = compareScans([labelsAfter], [labelsBefore]);
  expect(diff.newFindings).toHaveLength(0);
  expect(diff.fixedFindings).toHaveLength(0);
  expect(diff.unassessed).toHaveLength(0);
  expect(diff.stillOpen).toHaveLength(2);
  expect(diff.stillOpen.map((finding) => [finding.previousSelector, finding.selector])).toEqual([
    ['.contact > label', 'label[for="contact-email"]'],
    ['.signup > label', 'label[for="signup-email"]'],
  ]);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('PASS');

  const legacy = compareScans([labelsAfter], [labelsBefore], { match: 'fingerprint' });
  expect(legacy.newFindings).toHaveLength(2);
  expect(legacy.unassessed).toHaveLength(2);
  expect(gateVerdict(legacy.newFindings, 'serious', legacy.coverage)).toBe('FAIL');
});

it('reports one of two colliding portrait nodes fixed and retains the right portrait', () => {
  const first = node('.portrait:nth-child(1) > img', '<img src="/a.png">');
  const second = node('.portrait:nth-child(2) > img', '<img class="portrait" src="/b.png">');
  const before = scan([first, second], 'image-alt');
  const after = scan([second], 'image-alt');
  const diff = compareScans([after], [before]);
  expect(diff.newFindings).toHaveLength(0);
  expect(diff.stillOpen).toHaveLength(1);
  expect(diff.fixedFindings).toHaveLength(1);
  expect(diff.fixedFindings[0]).toMatchObject({
    fingerprint: diff.stillOpen[0].fingerprint,
    html: first.html,
    nodeCounts: { baseline: 2, current: 1, fixed: 1 },
  });
  expect(diff.stillOpen[0].html).toBe(second.html);
  const summary = prSummaryMarkdown({
    diff, projectName: 'Portrait fixture', verdict: 'PASS', threshold: 'serious', generatedAt: after.timestamp, reason: '',
  });
  expect(summary).toContain('1 of 2 nodes fixed');
  expect(compareScans([before], [before]).stillOpen).toHaveLength(1);
  expect(compareScans([after], [before], { match: 'fingerprint' }).fixedFindings).toHaveLength(0);

  const direct = diffScans(findingNodesFromResults([after]), findingNodesFromResults([before]));
  expect(direct.fixedFindings).toEqual(diff.fixedFindings);
});

it('counts an extra occurrence as new when it shares a retained fingerprint', () => {
  const first = node('.portrait:nth-child(1) > img', '<img src="/a.png">');
  const second = node('.portrait:nth-child(2) > img', '<img src="/b.png">');
  const after = scan([first, second], 'image-alt');
  const diff = compareScans([after], [scan([first], 'image-alt')]);
  expect(diff.stillOpen).toHaveLength(1);
  expect(diff.newFindings).toHaveLength(1);
  expect(diff.newFindings[0]).toMatchObject({ html: second.html, fingerprint: diff.stillOpen[0].fingerprint });
  const report = formatReportFromGate({
    version: '0.2.0', generatedAt: after.timestamp, projectName: 'Portrait fixture', verdict: 'FAIL',
    reason: '', currentResults: [after], findings: [...diff.newFindings, ...diff.stillOpen],
  });
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0]).toMatchObject({ status: 'new', selector: second.target[0] });
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it('reports every selector change when matched occurrences share a current fingerprint', () => {
  const before = scan([node('.signup > label'), node('.contact > label')]);
  const after = scan([node('.form:nth-child(1) > label'), node('.form:nth-child(2) > label')]);
  const diff = compareScans([after], [before]);
  expect(diff.stillOpen).toHaveLength(1);
  expect(diff.stillOpen[0].selectorChanges).toEqual([
    expect.objectContaining({ previousSelector: '.signup > label', selector: '.form:nth-child(1) > label' }),
    expect.objectContaining({ previousSelector: '.contact > label', selector: '.form:nth-child(2) > label' }),
  ]);
});

it('fails for a new element even when unrelated selectors change on its page', () => {
  const after = scan([...labelsAfter.violations[0].nodes, node('.notice', '<p>Out of stock</p>')]);
  const diff = compareScans([after], [labelsBefore]);
  expect(diff.newFindings.map((finding) => finding.selector)).toEqual(['.notice']);
  expect(diff.stillOpen).toHaveLength(2);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it('keeps an empty replacement new and leaves the vanished occurrence unassessed', () => {
  const before = scan([node('.old', '<button class="old"></button>')], 'button-name');
  const after = scan([node('.new', '<button class="new"></button>')], 'button-name');
  const diff = compareScans([after], [before]);
  expect(diff.newFindings).toHaveLength(1);
  expect(diff.stillOpen).toHaveLength(0);
  expect(diff.unassessed).toHaveLength(1);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it('surfaces ambiguous unequal identity groups, including when fingerprint fallback pairs a node', () => {
  const diff = compareScans([scan([node('.replacement')])], [labelsBefore]);
  expect(diff.newFindings).toHaveLength(1);
  expect(diff.newFindings[0].identityAmbiguous).toBe(true);
  expect(diff.stillOpen).toHaveLength(0);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');

  const old = { ...node('.shared'), ancestry: ['html > body > label:nth-child(1)'] };
  const current = { ...node('.shared'), ancestry: ['html > body > label:nth-child(3)'] };
  const fallback = compareScans([scan([current])], [scan([old, node('.other')])]);
  expect(fallback.stillOpen[0]).toMatchObject({ matchedBy: 'fingerprint', identityAmbiguous: true });
  expect(fallback.coverage?.issues).toContainEqual(expect.objectContaining({ code: 'identity-ambiguous' }));

  const collision = compareScans(
    [scan([node('.group:nth-child(3) label')])],
    [scan([node('.group:nth-child(1) label'), node('.group:nth-child(2) label')])],
  );
  expect(collision.stillOpen[0]).toMatchObject({ matchedBy: 'fingerprint', identityAmbiguous: true });
});

it('never pairs identity across rules or page query states', () => {
  const original = scan([node('.old')]);
  const otherRule = scan([node('.new')], 'label');
  const otherPage = scan([node('.new')], 'color-contrast', original.url + '?state=2');
  for (const changed of [otherRule, otherPage]) {
    const diff = compareScans([changed], [original]);
    expect(diff.newFindings).toHaveLength(1);
    expect(diff.stillOpen).toHaveLength(0);
  }
});

it.each([
  { ancestry: ['html > body > button:nth-child(1)'] },
  { xpath: ['/html/body/button[1]'] },
])('uses recorded structural evidence from parsed axe JSON (%j)', (structure) => {
  const before = parseAxeJson(JSON.stringify(scan([{ ...node('.old', '<button></button>'), ...structure }])));
  const after = parseAxeJson(JSON.stringify(scan([{ ...node('.new', '<button></button>'), ...structure }])));
  if (!before.ok || !after.ok) throw new Error('Bad axe test fixture');
  const diff = compareScans(after.results, before.results);
  expect(diff.newFindings).toHaveLength(0);
  expect(diff.stillOpen[0]).toMatchObject({ matchedBy: 'identity', previousSelector: '.old' });
});

it('accepts missing snippets and compares those nodes by fingerprint', () => {
  const input = scan([node('.old')]);
  const { target } = input.violations[0].nodes[0];
  input.violations[0].nodes = [{ target } as AxeNode];
  const parsed = parseAxeJson(JSON.stringify(input));
  if (!parsed.ok) throw new Error(parsed.error);
  expect(compareScans([scan([node('.old')])], parsed.results).stillOpen[0].matchedBy).toBe('fingerprint');
  expect(compareScans([scan([node('.new')])], parsed.results).newFindings).toHaveLength(1);
});

it('runs bundled ci and forwards the Action input on synthetic axe JSON files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'a11ygate-identity-'));
  try {
    const baseline = join(dir, 'baseline.json');
    const current = join(dir, 'current.json');
    const report = join(dir, 'report.json');
    const markdown = join(dir, 'summary.md');
    await writeFile(baseline, JSON.stringify(labelsBefore));
    await writeFile(current, JSON.stringify(labelsAfter));
    const cli = fileURLToPath(new URL('../packages/cli/dist/cli.mjs', import.meta.url));
    const args = [cli, 'ci', '--baseline', baseline, '--current', current, '--json', report];
    const env = { PATH: process.env.PATH, NODE_ENV: 'test' as const };
    const run = (...options: string[]) => spawnSync(process.execPath, [...args, ...options], { cwd: dir, env, encoding: 'utf8' });
    const identity = run();
    expect(identity.status, identity.stderr).toBe(0);
    expect(identity.stdout.match(/still open \(selector changed:/g)).toHaveLength(2);
    const json = JSON.parse(await readFile(report, 'utf8'));
    expect(json.counts).toEqual({ new: 0, fixed: 0, stillOpen: 2 });
    expect(json.findings.stillOpen[0]).toMatchObject({
      matchedBy: 'identity',
      previousFingerprint: 'color-contrast|.contact > label|/index.html',
    });

    const fingerprint = run('--match', 'fingerprint');
    expect(fingerprint.status, fingerprint.stderr).toBe(1);
    expect(JSON.parse(await readFile(report, 'utf8')).counts.new).toBe(2);
    await writeFile(join(dir, '.a11ygate.yml'), 'match: fingerprint\n');
    expect(run().status).toBe(1);
    expect(run('--match', 'identity').status).toBe(0);

    const action = fileURLToPath(new URL('../action/run.mjs', import.meta.url));
    const actionRun = spawnSync(process.execPath, [action], {
      cwd: dir,
      env: {
        ...env, A11Y_BASELINE: baseline, A11Y_CURRENT: current, A11Y_MATCH: 'identity',
        A11Y_JSON: report, A11Y_MARKDOWN: markdown,
      },
      encoding: 'utf8',
    });
    expect(actionRun.status, actionRun.stderr).toBe(0);
    expect(await readFile(markdown, 'utf8')).toContain('still open (selector changed:');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
