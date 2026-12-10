import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Summary } from '@/components/Summary';
import { compareScans } from '@/lib/compare';
import { diffScans } from '@/lib/diff';
import { formatReportFromGate } from '@/lib/report-formats';
import { prSummaryMarkdown } from '@/lib/export-markdown';
import { toSarif } from '@/lib/export-sarif';
import { gateVerdict } from '@/lib/gate';
import { nodeIdentity } from '@/lib/identity';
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

const identityMode = { match: 'identity' } as const;

const labelsBefore = scan([node('.signup > label'), node('.contact > label')]);
const labelsAfter = scan([
  node('label[for="signup-email"]', '<label for="signup-email">Email Address</label>'),
  node('label[for="contact-email"]', '<label for="contact-email">Email Address</label>'),
]);

it('pairs the two email labels in input order after their selectors change', () => {
  const diff = compareScans([labelsAfter], [labelsBefore], identityMode);
  expect(diff.newFindings).toHaveLength(0);
  expect(diff.fixedFindings).toHaveLength(0);
  expect(diff.unassessed).toHaveLength(0);
  expect(diff.stillOpen).toHaveLength(2);
  expect(diff.stillOpen.every((finding) => finding.identityAmbiguous)).toBe(true);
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
  const diff = compareScans([after], [before], identityMode);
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
  expect(compareScans([before], [before], identityMode).stillOpen).toHaveLength(1);
  expect(compareScans([after], [before], { match: 'fingerprint' }).fixedFindings).toHaveLength(0);

  const direct = diffScans(findingNodesFromResults([after]), findingNodesFromResults([before]), identityMode);
  expect(direct.fixedFindings).toEqual(diff.fixedFindings);
});

it('counts an extra occurrence as new when it shares a retained fingerprint', () => {
  const first = node('.portrait:nth-child(1) > img', '<img src="/a.png">');
  const second = node('.portrait:nth-child(2) > img', '<img src="/b.png">');
  const url = 'https://example.test/cart?view=one';
  const after = scan([first, second], 'image-alt', url);
  const otherState = scan([first], 'image-alt', 'https://example.test/cart?view=two');
  const diff = compareScans([after, otherState], [scan([first], 'image-alt', url), otherState], identityMode);
  expect(diff.stillOpen).toHaveLength(2);
  expect(diff.newFindings).toHaveLength(1);
  expect(diff.newFindings[0]).toMatchObject({ html: second.html, fingerprint: diff.stillOpen[0].fingerprint });
  const report = formatReportFromGate({
    version: '0.2.0', generatedAt: after.timestamp, projectName: 'Portrait fixture', verdict: 'FAIL',
    reason: '', currentResults: [after, otherState], findings: diff.all, match: 'identity',
  });
  const results = JSON.parse(toSarif(report)).runs[0].results;
  expect(results).toHaveLength(2);
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({ properties: expect.objectContaining({
      pageUrl: url, status: 'new', selector: second.target[0],
    }), fingerprints: { a11ygate: 'image-alt|.portrait > img|/cart' } }),
    expect.objectContaining({ properties: expect.objectContaining({
      pageUrl: otherState.url, status: 'still-open', selector: first.target[0],
    }) }),
  ]));
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it('preserves legacy export grouping and status for unchanged query states', () => {
  const currentResults = [
    scan([node('.label')], 'color-contrast', 'https://example.test/cart?view=one'),
    scan([node('.label')], 'color-contrast', 'https://example.test/cart?view=two'),
  ];
  const input = {
    version: '0.2.0', generatedAt: currentResults[0].timestamp, projectName: 'Query fixture',
    verdict: 'PASS' as const, reason: '', currentResults,
    findings: compareScans(currentResults, currentResults).all,
  };
  const legacy = toSarif(formatReportFromGate(input));
  expect(toSarif(formatReportFromGate({ ...input, match: 'fingerprint' }))).toBe(legacy);
  const results = JSON.parse(legacy).runs[0].results;
  expect(results).toHaveLength(1);
  expect(results[0].properties).toMatchObject({ pageUrl: currentResults[0].url, status: 'new' });
});

it('preserves unchanged selectors before considering unequal fingerprint groups with identical content', () => {
  const a = node('.a:nth-child(1) > label');
  const b = node('.b:nth-child(1) > label');
  const before = scan([node('.a:nth-child(2) > label'), a, b]);
  const after = scan([node('.b:nth-child(2) > label'), b, a]);
  const diff = compareScans([after], [before], identityMode);
  expect(diff.stillOpen.map(({ matchedBy, selector }) => ({ matchedBy, selector }))).toEqual([
    { selector: a.target[0], matchedBy: 'fingerprint' },
    { selector: b.target[0], matchedBy: 'fingerprint' },
  ]);
  expect(diff.newFindings).toEqual([
    expect.objectContaining({ selector: '.b:nth-child(2) > label', identityAmbiguous: true }),
  ]);
  expect(diff.unassessed?.map(({ selector }) => selector)).toEqual(['.a:nth-child(2) > label']);
});

it('flags an empty replacement with a conflicting ancestry under the same fingerprint', () => {
  const button = (index: number) => {
    const selector = `.row:nth-child(${index}) > button`;
    return { ...node(selector, '<button></button>'), ancestry: [`html > body > ${selector}`] };
  };
  const diff = compareScans([scan([button(2)], 'button-name')], [scan([button(1)], 'button-name')], identityMode);
  expect(diff.stillOpen[0]).toMatchObject({ matchedBy: 'fingerprint', identityAmbiguous: true });
  expect(diff.coverage?.issues).toContainEqual(expect.objectContaining({ code: 'identity-ambiguous' }));
});

it('leaves identical label content with conflicting XPath new across fingerprints', () => {
  const before = scan([{ ...node('.signup > label'), xpath: ['/html/body/form[1]/label'] }]);
  const after = scan([{ ...node('.other > label'), xpath: ['/html/body/form[2]/label'] }]);
  const diff = compareScans([after], [before], identityMode);
  expect(diff.stillOpen).toHaveLength(0);
  expect(diff.newFindings[0]).toMatchObject({ identityAmbiguous: true });
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it('reports every selector change when matched occurrences share a current fingerprint', () => {
  const before = scan([node('.signup > label'), node('.contact > label')]);
  const after = scan([node('.form:nth-child(1) > label'), node('.form:nth-child(2) > label')]);
  const diff = compareScans([after], [before], identityMode);
  expect(diff.stillOpen).toHaveLength(1);
  expect(diff.stillOpen[0].selectorChanges).toEqual([
    expect.objectContaining({ previousSelector: '.signup > label', selector: '.form:nth-child(1) > label' }),
    expect.objectContaining({ previousSelector: '.contact > label', selector: '.form:nth-child(2) > label' }),
  ]);
});

it('fails for a new element even when unrelated selectors change on its page', () => {
  const after = scan([...labelsAfter.violations[0].nodes, node('.notice', '<p>Out of stock</p>')]);
  const diff = compareScans([after], [labelsBefore], identityMode);
  expect(diff.newFindings.map((finding) => finding.selector)).toEqual(['.notice']);
  expect(diff.stillOpen).toHaveLength(2);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it('keeps an empty replacement new and leaves the vanished occurrence unassessed', () => {
  const before = scan([node('.old', '<button class="old"></button>')], 'button-name');
  const after = scan([node('.new', '<button class="new"></button>')], 'button-name');
  const diff = compareScans([after], [before], identityMode);
  expect(diff.newFindings).toHaveLength(1);
  expect(diff.stillOpen).toHaveLength(0);
  expect(diff.unassessed).toHaveLength(1);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it('surfaces ambiguous unequal identity groups, including when fingerprint fallback pairs a node', () => {
  const diff = compareScans([scan([node('.replacement')])], [labelsBefore], identityMode);
  expect(diff.newFindings).toHaveLength(1);
  expect(diff.newFindings[0].identityAmbiguous).toBe(true);
  expect(diff.stillOpen).toHaveLength(0);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');

  const old = { ...node('.shared'), ancestry: ['html > body > label:nth-child(1)'] };
  const current = { ...node('.shared'), ancestry: ['html > body > label:nth-child(3)'] };
  const fallback = compareScans([scan([current])], [scan([old, node('.other')])], identityMode);
  expect(fallback.stillOpen[0]).toMatchObject({ matchedBy: 'fingerprint', identityAmbiguous: true });
  expect(fallback.coverage?.issues).toContainEqual(expect.objectContaining({ code: 'identity-ambiguous' }));

  const collision = compareScans(
    [scan([node('.group:nth-child(3) label')])],
    [scan([node('.group:nth-child(1) label'), node('.group:nth-child(2) label')])],
    identityMode,
  );
  expect(collision.stillOpen[0]).toMatchObject({ matchedBy: 'fingerprint', identityAmbiguous: true });
});

it('never pairs identity across rules or page query states', () => {
  const original = scan([node('.old')]);
  const otherRule = scan([node('.new')], 'label');
  const otherPage = scan([node('.new')], 'color-contrast', original.url + '?state=2');
  for (const changed of [otherRule, otherPage]) {
    const diff = compareScans([changed], [original], identityMode);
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
  const diff = compareScans(after.results, before.results, identityMode);
  expect(diff.newFindings).toHaveLength(0);
  expect(diff.stillOpen[0]).toMatchObject({ matchedBy: 'identity', previousSelector: '.old', identityAmbiguous: true });
});

it('accepts missing snippets and compares those nodes by fingerprint', () => {
  const input = scan([node('.old')]);
  const { target } = input.violations[0].nodes[0];
  input.violations[0].nodes = [{ target } as AxeNode];
  const parsed = parseAxeJson(JSON.stringify(input));
  if (!parsed.ok) throw new Error(parsed.error);
  expect(compareScans([scan([node('.old')])], parsed.results, identityMode).stillOpen[0].matchedBy).toBe('fingerprint');
  expect(compareScans([scan([node('.new')])], parsed.results, identityMode).newFindings).toHaveLength(1);
});

it('selects identity matching in bundled ci by flag and config', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'a11ygate-identity-'));
  try {
    const baseline = join(dir, 'baseline.json');
    const current = join(dir, 'current.json');
    const report = join(dir, 'report.json');
    await writeFile(baseline, JSON.stringify(labelsBefore));
    await writeFile(current, JSON.stringify(labelsAfter));
    const cli = fileURLToPath(new URL('../packages/cli/dist/cli.mjs', import.meta.url));
    const args = [cli, 'ci', '--baseline', baseline, '--current', current, '--json', report];
    const env = { PATH: process.env.PATH, NODE_ENV: 'test' as const };
    const run = (...options: string[]) => spawnSync(process.execPath, [...args, ...options], { cwd: dir, env, encoding: 'utf8' });
    const identity = run('--match', 'identity');
    expect(identity.status, identity.stderr).toBe(0);
    expect(identity.stdout.match(/still open \(selector changed:/g)).toHaveLength(2);
    const json = JSON.parse(await readFile(report, 'utf8'));
    expect(json.counts).toEqual({ new: 0, fixed: 0, stillOpen: 2, unassessed: 0 });
    expect(json.findings.stillOpen[0]).toMatchObject({
      matchedBy: 'identity',
      identityAmbiguous: true,
      previousFingerprint: 'color-contrast|.contact > label|/index.html',
    });

    const fingerprint = run('--match', 'fingerprint');
    expect(fingerprint.status, fingerprint.stderr).toBe(1);
    const legacy = JSON.parse(await readFile(report, 'utf8'));
    expect(legacy.counts.new).toBe(2);
    expect(legacy).not.toHaveProperty('groupedCounts');
    expect(run().status).toBe(1);
    expect(JSON.parse(await readFile(report, 'utf8'))).toEqual({ ...legacy, generatedAt: expect.any(String) });
    await writeFile(join(dir, '.a11ygate.yml'), 'match: identity\n');
    expect(run().status).toBe(0);
    expect(run('--match', 'fingerprint').status).toBe(1);
    expect(run('--match', 'identity').status).toBe(0);

  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);

it('reports grouped and occurrence totals in bundled ci and the Action', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'a11ygate-identity-counts-'));
  try {
    const baseline = join(dir, 'baseline.json');
    const current = join(dir, 'current.json');
    const report = join(dir, 'report.json');
    const markdown = join(dir, 'summary.md');
    const env = { PATH: process.env.PATH, NODE_ENV: 'test' as const };
    await writeFile(join(dir, '.a11ygate.yml'), 'match: fingerprint\n');
    const portraits = scan([
      node('.portrait:nth-child(1) > img', '<img src="/a.png">'),
      node('.portrait:nth-child(2) > img', '<img src="/b.png">'),
    ], 'image-alt');
    await writeFile(baseline, JSON.stringify(portraits));
    await writeFile(current, JSON.stringify(portraits));
    const output = join(dir, 'action-output');
    const action = fileURLToPath(new URL('../action/run.mjs', import.meta.url));
    const actionRun = spawnSync(process.execPath, [action], {
      cwd: dir,
      env: {
        ...env, A11Y_BASELINE: baseline, A11Y_CURRENT: current, A11Y_MATCH: 'identity',
        A11Y_JSON: report, A11Y_MARKDOWN: markdown, GITHUB_OUTPUT: output,
      },
      encoding: 'utf8',
    });
    expect(actionRun.status, actionRun.stderr).toBe(0);
    expect(await readFile(markdown, 'utf8')).toContain('| Still open | 2 | 1 |');
    const outputs = await readFile(output, 'utf8');
    expect(outputs).toContain('still-open=2\n');
    expect(outputs).toContain('still-open-groups=1\n');
    const retained = JSON.parse(await readFile(report, 'utf8'));
    expect(retained.counts.stillOpen).toBe(2);
    expect(retained.groupedCounts.stillOpen).toBe(1);
    expect(retained.findings.stillOpen).toHaveLength(1);

    const secondGroup = scan([
      node('.avatar:nth-child(1) > img', '<img src="/c.png">'),
      node('.avatar:nth-child(2) > img', '<img src="/d.png">'),
      node('.avatar:nth-child(3) > img', '<img src="/e.png">'),
    ], 'image-alt');
    portraits.violations[0].nodes.push(...secondGroup.violations[0].nodes);
    await writeFile(baseline, JSON.stringify(portraits));
    await writeFile(current, JSON.stringify({ ...portraits, toolOptions: { runOnly: ['wcag2a'] }, violations: [] }));
    const cli = fileURLToPath(new URL('../packages/cli/dist/cli.mjs', import.meta.url));
    const run = spawnSync(process.execPath, [
      cli, 'ci', '--baseline', baseline, '--current', current,
      '--match', 'identity', '--markdown', markdown, '--json', report,
    ], { cwd: dir, env, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(2);
    const incomparable = JSON.parse(await readFile(report, 'utf8'));
    expect(incomparable.counts).toEqual({ new: 0, fixed: 0, stillOpen: 0, unassessed: 5 });
    expect(incomparable.groupedCounts.unassessed).toBe(2);
    expect(incomparable.findings.unassessed.map((finding: { nodeCounts: unknown }) => finding.nodeCounts)).toEqual([
      { baseline: 3, current: 0, unassessed: 3 },
      { baseline: 2, current: 0, unassessed: 2 },
    ]);
    const summary = await readFile(markdown, 'utf8');
    expect(summary).toContain('| Unassessed | 5 | 2 |');
    expect(summary).not.toContain('nodes fixed');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);

it.each([
  '<button><span title="a > b"></span></button>',
  "<button><span title='a > b'></span><!-- > hidden --></button>",
  '<button><span title="a > b',
])('keeps a quoted greater-than sign out of text identity (%s)', (html) => {
  expect(nodeIdentity(node('#old', html))?.text).toBe('');
  const diff = compareScans([scan([node('#replacement', html)], 'button-name')], [scan([node('#old', html)], 'button-name')], identityMode);
  expect(diff.stillOpen).toHaveLength(0);
  expect(diff.newFindings).toHaveLength(1);
  expect(gateVerdict(diff.newFindings, 'serious', diff.coverage)).toBe('FAIL');
});

it.each([
  ['<button type="button"></button>', '<button type="submit"></button>'],
  ['<button>Cancel</button>', '<button>Submit</button>'],
])('warns when a fingerprint pair conflicts on retained attributes or text', (oldHtml, newHtml) => {
  const before = scan([node('.items:nth-child(1) > button', oldHtml)], 'button-name');
  const after = scan([node('.items:nth-child(2) > button', newHtml)], 'button-name');
  const diff = compareScans([after], [before], identityMode);
  expect(diff.stillOpen[0]).toMatchObject({ matchedBy: 'fingerprint', identityAmbiguous: true });
  expect(diff.coverage?.status).toBe('unverified');
  const summary = prSummaryMarkdown({
    diff, projectName: 'Replacement fixture', verdict: 'PASS', threshold: 'serious', generatedAt: after.timestamp, reason: '',
  });
  expect(summary).toContain('Ambiguous element identity');
  expect(compareScans([after], [before]).stillOpen[0]).not.toHaveProperty('identityAmbiguous');
});

it('shows occurrence and grouped totals in the web summary when supplied', () => {
  const portraits = scan([
    node('.portrait:nth-child(1) > img', '<img src="/a.png">'),
    node('.portrait:nth-child(2) > img', '<img src="/b.png">'),
  ], 'image-alt');
  const diff = compareScans([portraits], [portraits], identityMode);
  expect(renderToStaticMarkup(createElement(Summary, { diff, verdict: 'PASS', reason: '' })))
    .toContain('data-testid="count-still-open">2<small> nodes (1 grouped findings)</small>');
});

it('flags a reused XPath even if a changed selector normalizes to the same fingerprint', () => {
  const xpath = ['/html/body/div/button'];
  const before = scan([{ ...node('.items:nth-child(1) > button', '<button></button>'), xpath }], 'button-name');
  const after = scan([{ ...node('.items:nth-child(2) > button', '<button></button>'), xpath }], 'button-name');
  const diff = compareScans([after], [before], identityMode);
  expect(diff.stillOpen[0]).toMatchObject({ matchedBy: 'fingerprint', identityAmbiguous: true });
});
