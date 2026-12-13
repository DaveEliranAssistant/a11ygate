import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DISCLAIMER, LEGAL_DISCLAIMER } from '@/lib/copy';
import { diffScans } from '@/lib/diff';
import { prSummaryMarkdown, weakTextSection } from '@/lib/export-markdown';
import { fitNamePassEvidence, NAME_PASS_MAX_HTML, NAME_PASS_MAX_NODES, namePassEvidence, toAxeResults } from '@/lib/scan/engines/axe';
import { axeJsonByteLength, MAX_AXE_JSON_BYTES } from '@/lib/limits';
import { AuthRedactor } from '@/lib/scan/redact';
import { runScan } from '@/packages/cli/src/scan';
import { WEAK_TEXT_MAX_JSON, WEAK_TEXT_MAX_ROWS, type WeakTextWarning } from '@/lib/weak-text';
import { advisoryWeakText, run } from '@/packages/cli/src/run';
import { buildCommentBody } from '@/action/comment.mjs';
import { makeFinding } from './helpers';
import type { AxeResults } from '@/lib/types';

// Regression tests for review round 1: the advisory can never change the gate, the exit code, the Action's
// child-process status or the PR comment's disclaimers, whatever optional evidence or volume it sees.

const FIXTURES = path.join(__dirname, 'fixtures', 'weak-text');
const ROOT = path.resolve(__dirname, '..');
const HEADING = '## Weak accessible text (advisory)';
const STRIP = /## Weak accessible text \(advisory\)\n[\s\S]*?\n\n(?=## Manual evidence)/;
const now = () => new Date('2026-12-13T09:30:00.000Z');
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

async function tempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-weak-h-')); dirs.push(dir); return dir;
}

async function fixture(name: string) { return JSON.parse(await readFile(path.join(FIXTURES, name), 'utf8')); }

/** Runs the gate in-process with every sidecar, warning on and off. */
async function gateBoth(current: unknown, baseline: unknown) {
  const cwd = await tempDir();
  await writeFile(path.join(cwd, 'current.json'), JSON.stringify(current));
  await writeFile(path.join(cwd, 'baseline.json'), JSON.stringify(baseline));
  const once = async (tag: string, extra: string[]) => {
    let stdout = '';
    const code = await run(['--current', 'current.json', '--baseline', 'baseline.json', '--markdown', `${tag}.md`, '--json', `${tag}.json`, '--out-dir', tag, '--format', 'sarif,junit,gitlab-codequality', ...extra],
      { cwd, now, env: {} as NodeJS.ProcessEnv, stdout: (c) => { stdout += c; }, stderr: () => {} });
    const read = (name: string) => readFile(path.join(cwd, name), 'utf8');
    return { code, stdout, markdown: await read(`${tag}.md`), json: JSON.parse(await read(`${tag}.json`)), sarif: await read(`${tag}/a11ygate.sarif`), junit: await read(`${tag}/a11ygate.junit.xml`), cq: await read(`${tag}/a11ygate.gitlab-codequality.json`) };
  };
  return { on: await once('on', []), off: await once('off', ['--no-weak-text-warning']) };
}

function expectSameGate(on: Awaited<ReturnType<typeof gateBoth>>['on'], off: Awaited<ReturnType<typeof gateBoth>>['off']) {
  expect(on.code).toBe(off.code);
  expect(on.stdout).toBe(off.stdout);
  expect(on.sarif).toBe(off.sarif);
  expect(on.junit).toBe(off.junit);
  expect(on.cq).toBe(off.cq);
  const { weakText: _w, ...rest } = on.json;
  void _w;
  expect(rest).toEqual(off.json);
}

describe('odd optional evidence never reaches the gate (finding 1)', () => {
  it('a pass node whose tag is an Object.prototype name: PASS, exit 0 and the same sidecars on and off', async () => {
    const current = await fixture('current.json');
    current[0].passes[0].nodes[0].html = '<constructor role="img">image</constructor>';
    const { on, off } = await gateBoth(current, await fixture('baseline.json'));
    expect(on.code).toBe(0);
    expect(on.json.verdict).toBe('PASS');
    expectSameGate(on, off);
  });

  it('a pass target whose toString is null: PASS, exit 0 and the same sidecars on and off', async () => {
    const current = await fixture('current.json');
    current[0].passes[0].nodes[0].target = [[{ toString: null }]];
    current[0].passes[1].nodes[0].target = [{ toString: null }];
    const { on, off } = await gateBoth(current, await fixture('baseline.json'));
    expect(on.code).toBe(0);
    expect(on.json.verdict).toBe('PASS');
    expectSameGate(on, off);
  });

  it('any error inside the advisory path yields no warnings instead of throwing', () => {
    const exploding = { newFindings: [], stillOpen: [], get fixedFindings(): never { throw new Error('boom'); } };
    expect(advisoryWeakText(exploding, [])).toEqual([]);
    expect(advisoryWeakText({ newFindings: [], stillOpen: [], fixedFindings: [] }, [{ text: '{"url":"x","passes":[{"id":"image-alt","nodes":[{"target":[{"toString":null}],"html":"<img alt=\\"image\\">"}]}]}' }])).toEqual([]);
  });
});

/** Baseline with n button-name findings (long snippets) and a current scan where all n pass with "button". */
function manyWeakButtons(n: number, filler = 200) {
  const pad = 'x'.repeat(filler);
  const base = { url: 'http://127.0.0.1:4173/list', timestamp: '2026-12-01T09:00:00.000Z', testEngine: { version: '4.14.0' }, toolOptions: { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } } };
  const rule = { id: 'button-name', impact: 'critical', tags: ['wcag2a', 'wcag412'], help: 'Buttons must have discernible text', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/button-name' };
  const nodes = (html: (i: number) => string) => Array.from({ length: n }, (_, i) => ({ target: [`.b${i}`], html: html(i) }));
  return {
    baseline: [{ ...base, violations: [{ ...rule, nodes: nodes((i) => `<button class="b${i}" data-filler="${pad}"></button>`) }] }],
    current: [{ ...base, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes: [{ ...rule, nodes: nodes((i) => `<button class="b${i}">button</button>`) }] }],
  };
}

describe('volume is bounded (findings 2 and 5)', () => {
  it('1,000 warnings: Markdown shows at most 25 rows, JSON keeps 200 and counts the rest, stdout is unchanged', async () => {
    const { baseline, current } = manyWeakButtons(1000);
    const { on, off } = await gateBoth(current, baseline);
    expectSameGate(on, off);
    expect(on.code).toBe(0);
    const section = on.markdown.match(STRIP)![0];
    expect(section.split('\n').filter((l) => l.startsWith('- **button-name**'))).toHaveLength(WEAK_TEXT_MAX_ROWS);
    expect(section).toContain('Flagged accessible names: 1000.');
    expect(section).toContain('- 975 more not shown here');
    expect(on.json.weakText).toMatchObject({ total: 1000, omitted: 1000 - WEAK_TEXT_MAX_JSON });
    expect(on.json.weakText.warnings).toHaveLength(WEAK_TEXT_MAX_JSON);
    expect(on.markdown.replace(STRIP, '')).toBe(off.markdown);
    expect(on.json.counts).toEqual({ new: 0, fixed: 1000, stillOpen: 0 });
  });

  const diff = diffScans([], []);
  const w = (i: number): WeakTextWarning => ({ scope: 'fixed', ruleId: 'button-name', url: 'https://shop.test/p', path: '/p', selector: `.b${i}`, fingerprint: `fp${i}`, text: 'button', source: 'text', kind: 'element-type', why: 'repeats the element type or role, which assistive technology already announces' });
  const summary = (findings: number, warnings: number) => {
    const fixed = Array.from({ length: findings }, (_, i) => ({ ...makeFinding({ fingerprint: `f${i}`, ruleId: 'button-name', impact: 'critical', selector: `.f${i}`, html: `<button class="f${i}" data-filler="${'y'.repeat(300)}"></button>`, url: 'https://shop.test/p', path: '/p' }), status: 'fixed' as const }));
    return prSummaryMarkdown({ projectName: 'Demo', verdict: 'PASS', threshold: 'serious', diff: { ...diff, fixedFindings: fixed, all: fixed }, generatedAt: '2026-12-13T00:00:00.000Z', reason: 'r', weakText: Array.from({ length: warnings }, (_, i) => w(i)) });
  };

  it.each([[77, 25], [200, 200], [400, 1000]])('a long PR comment (%i findings, %i warnings) keeps the disclaimers and cuts at whole lines', (findings, warnings) => {
    const markdown = summary(findings, warnings);
    const body = buildCommentBody(markdown);
    expect(body.length).toBeLessThanOrEqual(65_000);
    expect(body.startsWith('<!-- a11ygate -->\n')).toBe(true);
    expect(body).toContain(DISCLAIMER);
    expect(body).toContain(LEGAL_DISCLAIMER);
    expect(body.trimEnd().endsWith(LEGAL_DISCLAIMER)).toBe(true);
    if (markdown.length + 20 > 65_000) {
      expect(body).toContain('_Summary truncated to fit the GitHub comment limit._');
      // Every kept line is a whole line of the original summary.
      const kept = body.slice('<!-- a11ygate -->\n'.length, body.indexOf('\n\n_Summary truncated'));
      expect(markdown.startsWith(kept)).toBe(true);
      expect(markdown.charAt(kept.length)).toBe('\n');
      // The advisory is either kept with its count line or summarised in one line with the count.
      expect(kept.includes(`Flagged accessible names: ${warnings}.`) || body.includes(`_Weak accessible text (advisory): ${warnings} flagged accessible names are not shown`)).toBe(true);
    }
  });

  it('a short comment is unchanged, and a summary without warnings gets no advisory note when cut', () => {
    const short = summary(1, 1);
    expect(buildCommentBody(short)).toBe(`<!-- a11ygate -->\n${short.trim()}\n`);
    const long = buildCommentBody(summary(400, 0));
    expect(long).toContain('_Summary truncated');
    expect(long).not.toContain('Weak accessible text');
    expect(long).toContain(LEGAL_DISCLAIMER);
    expect(weakTextSection([w(1)]).join('\n')).toContain('Flagged accessible names: 1.');
  });
});

/** Removes only the advisory section (its heading up to the next level-2 heading); everything else is kept. */
function withoutAdvisory(markdown: string): string {
  const start = markdown.indexOf(HEADING);
  if (start < 0) return markdown;
  const next = markdown.indexOf('\n## ', start + HEADING.length);
  return next < 0 ? markdown.slice(0, start) : markdown.slice(0, start) + markdown.slice(next + 1);
}

/** Byte-identity with a small, readable report on mismatch (vitest clips very long string diffs). */
function expectSameText(actual: string, expected: string, label: string) {
  if (actual === expected) return;
  let i = 0;
  while (i < actual.length && i < expected.length && actual[i] === expected[i]) i += 1;
  expect({ label, firstDifferenceAt: i, actualLength: actual.length, expectedLength: expected.length, actual: actual.slice(Math.max(0, i - 120), i + 120), expected: expected.slice(Math.max(0, i - 120), i + 120) })
    .toEqual({ label, firstDifferenceAt: -1 });
}

describe('Action invocation under a large advisory (finding 2)', () => {
  // Runs the shipped Action entry point (action/run.mjs → action/dist/cli.mjs through buffered spawnSync,
  // exactly as in GitHub Actions) with and without the advisory, and compares what the Action reads back.
  // The real invariant: exit code, verdict, counts, SARIF, JUnit, GitLab Code Quality and the job summary are
  // the same with the advisory on and off; only the advisory section of the summary may differ.
  it('the exit code, verdict, counts, sidecars and the job summary outside the advisory are the same on and off', async () => {
    const { baseline, current } = manyWeakButtons(1000);
    type ActionRun = { status: number | null; stdout: string; outputs: string; summary: string; result: Record<string, unknown>; sarif: string; junit: string; cq: string };
    const results: ActionRun[] = [];
    for (const off of [false, true]) {
      const workspace = await tempDir();
      await writeFile(path.join(workspace, 'current.json'), JSON.stringify(current));
      await writeFile(path.join(workspace, 'baseline.json'), JSON.stringify(baseline));
      // Sidecars come from repository config, the same way a consumer repository enables them.
      await writeFile(path.join(workspace, '.a11ygate.yml'), `outDir: sidecars\nformats: [sarif, junit, gitlab-codequality]\n${off ? 'noWeakTextWarning: true\n' : ''}`);
      await writeFile(path.join(workspace, 'outputs.txt'), '');
      await writeFile(path.join(workspace, 'step-summary.md'), '');
      const child = spawnSync(process.execPath, [path.join(ROOT, 'action', 'run.mjs')], {
        cwd: workspace,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        // A minimal environment: no token, so nothing is posted; no inherited A11Y*/GITHUB* settings.
        env: { PATH: process.env.PATH ?? '', HOME: workspace, GITHUB_WORKSPACE: workspace, RUNNER_TEMP: workspace, GITHUB_OUTPUT: path.join(workspace, 'outputs.txt'), GITHUB_STEP_SUMMARY: path.join(workspace, 'step-summary.md'), A11Y_CURRENT: 'current.json', A11Y_BASELINE: 'baseline.json', A11Y_COMMENT: 'false' } as unknown as NodeJS.ProcessEnv,
      });
      const read = (name: string) => readFile(path.join(workspace, name), 'utf8');
      results.push({
        status: child.status,
        stdout: child.stdout,
        outputs: await read('outputs.txt'),
        summary: await read('step-summary.md'),
        result: JSON.parse(await read('a11ygate-result.json')),
        sarif: await read('sidecars/a11ygate.sarif'),
        junit: await read('sidecars/a11ygate.junit.xml'),
        cq: await read('sidecars/a11ygate.gitlab-codequality.json'),
      });
    }
    const [on, off] = results as [ActionRun, ActionRun];
    const generated = (text: string) => text.replace(/Generated: \S+/g, 'Generated: <t>');
    const junitTime = (text: string) => text.replace(/timestamp="[^"]*"/g, 'timestamp="<t>"');

    // Exit code, Action outputs, verdict and counts.
    expect(on.status).toBe(0);
    expect(off.status).toBe(on.status);
    expect(on.outputs).toBe(off.outputs);
    expect(on.outputs).toContain('exit-code=0');
    expect(on.outputs).toContain('verdict=PASS');
    expect(on.outputs).toContain('fixed=1000');
    expect(on.result.verdict).toBe('PASS');
    expect(off.result.verdict).toBe(on.result.verdict);
    expect(on.result.counts).toEqual({ new: 0, fixed: 1000, stillOpen: 0 });
    expect(off.result.counts).toEqual(on.result.counts);
    expect(on.result).toHaveProperty('weakText');
    expect(off.result).not.toHaveProperty('weakText');

    // SARIF, JUnit (suite timestamp normalized) and GitLab Code Quality are byte-identical.
    expect(on.sarif.length).toBeGreaterThan(0);
    expectSameText(on.sarif, off.sarif, 'SARIF');
    expectSameText(junitTime(on.junit), junitTime(off.junit), 'JUnit');
    expectSameText(on.cq, off.cq, 'GitLab Code Quality');

    // The gate CLI's stdout never carries the advisory when the summary goes to a file.
    const gateStdout = (text: string) => generated(text.slice(text.indexOf('# A11yGate —')));
    expect(on.stdout).not.toContain('Weak accessible text');
    // The Action log carries the whole summary: run.mjs flushes stdout before it exits. Before that fix, a pipe
    // reader got a timing-dependent prefix (on Linux the on and off runs were cut at different points).
    for (const run of [on, off]) {
      expect(run.stdout.length).toBeGreaterThan(500_000);
      expect(run.stdout.trimEnd().endsWith(LEGAL_DISCLAIMER)).toBe(true);
    }
    expectSameText(gateStdout(on.stdout), gateStdout(off.stdout), 'gate stdout');

    // Job summary: the advisory is present only when on; removing exactly that section leaves the rest identical.
    expect(on.summary.length).toBeGreaterThan(50_000);
    expect(on.summary).toContain(HEADING);
    expect(off.summary).not.toContain('Weak accessible text');
    expect(withoutAdvisory(on.summary)).not.toContain('Weak accessible text');
    expect(withoutAdvisory(on.summary).length).toBeLessThan(on.summary.length);
    expectSameText(generated(withoutAdvisory(on.summary)), generated(off.summary), 'job summary without the advisory');
    for (const summary of [on.summary, off.summary]) {
      expect(summary).toContain('| New | 0 |');
      expect(summary).toContain('| Fixed | 1000 |');
      expect(summary).toContain('| Still open | 0 |');
    }
    expect(buildCommentBody(on.summary)).toContain(LEGAL_DISCLAIMER);
  }, 60_000);
});

describe('fixed-element attribution with repeated controls (round 3, finding 1)', () => {
  it('ci never reports a sibling card\'s weak name for the card that was fixed, in either pass order or from scan evidence', async () => {
    const url = 'http://127.0.0.1:4173/cart';
    const rule = { id: 'button-name', impact: 'critical', tags: ['wcag2a', 'wcag412'], help: 'Buttons must have discernible text', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/button-name' };
    const base = { url, testEngine: { version: '4.14.0' }, toolOptions: { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } } };
    const baseline = [{ ...base, timestamp: '2026-12-01T09:00:00.000Z', violations: [{ ...rule, nodes: [{ target: ['.card:nth-child(1) button'], html: '<button></button>' }] }] }];
    const strong = { target: ['.card:nth-child(1) button'], html: '<button>Checkout</button>' };
    const weak = { target: ['.card:nth-child(2) button'], html: '<button>button</button>' };
    const currents = [
      [{ ...base, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes: [{ ...rule, nodes: [weak, strong] }] }],
      [{ ...base, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes: [{ ...rule, nodes: [strong, weak] }] }],
      // A11yGate scan JSON stores only weak pass names, so the strong pass is absent here.
      { results: [{ ...base, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes: [{ ...rule, nodes: [weak] }] }] },
    ];
    for (const current of currents) {
      const { on, off } = await gateBoth(current, baseline);
      expectSameGate(on, off);
      expect(on.code).toBe(0);
      expect(on.json.counts).toEqual({ new: 0, fixed: 1, stillOpen: 0 });
      expect(on.json).not.toHaveProperty('weakText');
      expect(on.markdown).not.toContain('Weak accessible text');
    }
    // Control: when the second card is the one that was fixed, its own weak name is reported.
    const secondBaseline = [{ ...baseline[0]!, violations: [{ ...rule, nodes: [{ target: ['.card:nth-child(2) button'], html: '<button></button>' }] }] }];
    const { on } = await gateBoth(currents[1], secondBaseline);
    expect(on.json.weakText.warnings.map((w: WeakTextWarning) => [w.selector, w.text])).toEqual([['.card:nth-child(2) button', 'button']]);
  });
});

describe('fixed-element attribution with quoted attribute selectors (round 4 finding)', () => {
  it('ci does not move a weak name across selectors that differ only by whitespace inside a quoted value', async () => {
    const url = 'http://127.0.0.1:4173/zones';
    const rule = { id: 'button-name', impact: 'critical', tags: ['wcag2a', 'wcag412'], help: 'Buttons must have discernible text', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/button-name' };
    const base = { url, testEngine: { version: '4.14.0' }, toolOptions: { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } } };
    const baseline = [{ ...base, timestamp: '2026-12-01T09:00:00.000Z', violations: [{ ...rule, nodes: [{ target: ['button[data-code="Zone  A"]'], html: '<button data-code="Zone  A"></button>' }] }] }];
    const weak = { target: ['button[data-code="Zone A"]'], html: '<button data-code="Zone A">button</button>' };
    for (const current of [
      [{ ...base, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes: [{ ...rule, nodes: [weak] }] }],
      { results: [{ ...base, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes: [{ ...rule, nodes: [weak] }] }] },
    ]) {
      const { on, off } = await gateBoth(current, baseline);
      expectSameGate(on, off);
      expect(on.code).toBe(0);
      expect(on.json.counts).toEqual({ new: 0, fixed: 1, stillOpen: 0 });
      expect(on.json).not.toHaveProperty('weakText');
      expect(on.markdown).not.toContain('Weak accessible text');
    }
  });
});

describe('scan output keeps bounded name evidence for ci (finding 3; round 2 findings 1, 2, 4)', () => {
  const nativeAxe = (passes: unknown) => ({ testEngine: { version: '4.14.0' }, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes });

  it('keeps only weak name-rule pass nodes, whole or not at all, without coercion; omits the field when there are none', () => {
    const passes = [
      { id: 'image-alt', nodes: [
        { target: ['img.hero'], html: '<img class="hero" alt="image">' },
        { target: [{ toString: null }], html: '<img alt="image">' },
        { target: ['img.long'], html: `<img alt="image" data-x="${'z'.repeat(1000)}">` },
        { target: ['img.strong'], html: '<img class="strong" alt="Team at the 2026 offsite">' },
        { target: [`img.${'s'.repeat(400)}`], html: '<img alt="image">' },
      ] },
      { id: 'color-contrast', nodes: [{ target: ['p'], html: '<p>click here</p>' }] },
      { id: 'link-name', nodes: Array.from({ length: 500 }, (_, i) => ({ target: [`a.l${i}`], html: `<a class="l${i}" href="/">click here</a>` })) },
    ];
    const evidence = namePassEvidence(passes);
    expect(evidence.map((r) => r.id)).toEqual(['image-alt', 'link-name']);
    expect(evidence.flatMap((r) => r.nodes)).toHaveLength(NAME_PASS_MAX_NODES);
    // Strong names, over-long snippets and over-long selectors are not stored; nothing is sliced.
    expect(evidence[0]!.nodes).toEqual([{ target: ['img.hero'], html: '<img class="hero" alt="image">' }]);
    for (const node of evidence.flatMap((r) => r.nodes)) expect(node.html.length).toBeLessThanOrEqual(NAME_PASS_MAX_HTML);
    expect(namePassEvidence('junk')).toEqual([]);
    expect(toAxeResults('https://a.test/', nativeAxe(passes), 'ua').passes).toEqual(evidence);
    expect(toAxeResults('https://a.test/', nativeAxe(undefined), 'ua')).not.toHaveProperty('passes');
    expect(toAxeResults('https://a.test/', nativeAxe([{ id: 'color-contrast', nodes: [{ target: ['p'], html: '<p/>' }] }]), 'ua')).not.toHaveProperty('passes');
    expect(toAxeResults('https://a.test/', nativeAxe([{ id: 'button-name', nodes: [{ target: ['b'], html: '<button>Add to cart</button>' }] }]), 'ua')).not.toHaveProperty('passes');
  });

  it('ordinary passes early in axe order do not use up the budget for a weak name later (round 2, finding 4)', () => {
    const strong = Array.from({ length: 1000 }, (_, i) => ({ target: [`.card-${i} button`], html: `<button class="buy">Add item ${i} to cart</button>` }));
    const evidence = namePassEvidence([{ id: 'button-name', nodes: [...strong, { target: ['.late'], html: '<button class="late">button</button>' }] }]);
    expect(evidence).toEqual([{ id: 'button-name', nodes: [{ target: ['.late'], html: '<button class="late">button</button>' }] }]);
  });

  it('a credential near the snippet limit is never stored partially: redaction sees whole values (round 2, finding 2)', () => {
    const sentinel = `SENTINEL${'k'.repeat(53)}`; // 61 characters
    const redactor = new AuthRedactor();
    redactor.add(sentinel);
    for (const offset of [0, 100, 239, 260, 278, 299]) {
      const prefix = `<button class="x" data-p="${'p'.repeat(Math.max(0, offset - 26))}`;
      const html = `${prefix}${sentinel}">button</button>`;
      const result = redactor.object(toAxeResults('https://a.test/', nativeAxe([{ id: 'button-name', nodes: [{ target: ['.x'], html }] }]), 'ua'));
      const stored = JSON.stringify(result);
      expect(stored).not.toContain(sentinel.slice(0, 12));
      if (html.length <= NAME_PASS_MAX_HTML) expect(result.passes?.[0]?.nodes[0]?.html).toBe(redactor.text(html));
      else expect(result).not.toHaveProperty('passes');
    }
  });

  it('scan JSON never holds part of a registered credential from pass evidence (round 2, finding 2)', async () => {
    const sentinel = `SENTINEL${'k'.repeat(53)}`;
    for (const offset of [200, 278]) {
      const cwd = await tempDir();
      const redactor = new AuthRedactor();
      redactor.add(sentinel);
      const html = `<button class="x" data-p="${'p'.repeat(offset - 26)}${sentinel}">button</button>`;
      const visit = async (url: string) => ({ status: 200, finalUrl: url, links: [], result: toAxeResults(url, nativeAxe([{ id: 'button-name', nodes: [{ target: ['.x'], html }] }]), 'ua') });
      const code = await runScan(['http://127.0.0.1:4100/', '--delay-ms', '0', '--fail-on', 'none', '--out-dir', 'out', '--engines', 'axe', '--no-screenshots'],
        { cwd, redactor, env: { NODE_ENV: 'test' }, fetch: async () => ({ ok: false, status: 404, text: async () => '' }), stdout: () => {}, stderr: () => {}, engine: async () => ({ visit, close: async () => {} }) });
      expect(code).toBe(0);
      for (const file of ['out/a11ygate-scan.json', 'out/engines/axe.json']) {
        expect(await readFile(path.join(cwd, file), 'utf8')).not.toContain(sentinel.slice(0, 12));
      }
      const scan = JSON.parse(await readFile(path.join(cwd, 'out/a11ygate-scan.json'), 'utf8'));
      if (html.length <= NAME_PASS_MAX_HTML) expect(scan.results[0].passes[0].nodes[0].html).toContain('[REDACTED');
      else expect(scan.results[0]).not.toHaveProperty('passes');
    }
  });

  it('pass evidence never makes a scan JSON too large for the gate: scan → ci at the 8 MB boundary (round 2, finding 1)', async () => {
    const cwd = await tempDir();
    const pages = 180;
    const weak = (page: number, i: number) => ({ target: [`main > section.s${page} > div.card-${i}-${'q'.repeat(240)} > button`], html: `<button class="c${i}" data-k="${'v'.repeat(200)}">button</button>` });
    const visit = async (url: string) => {
      const page = Number(new URL(url).pathname.slice(2) || 0);
      const result = toAxeResults(url, { ...nativeAxe([{ id: 'button-name', nodes: Array.from({ length: 150 }, (_, i) => weak(page, i)) }]) }, 'ua');
      return { status: 200, finalUrl: url, links: page === 0 ? Array.from({ length: pages - 1 }, (_, i) => `http://127.0.0.1:4100/p${i + 1}`) : [], result };
    };
    const scanCode = await runScan(['http://127.0.0.1:4100/', '--crawl', '1', '--max-pages', String(pages), '--delay-ms', '0', '--fail-on', 'none', '--json', 'scan.json', '--engines', 'axe'],
      { cwd, env: { NODE_ENV: 'test' }, fetch: async () => ({ ok: false, status: 404, text: async () => '' }), stdout: () => {}, stderr: () => {}, engine: async () => ({ visit, close: async () => {} }) });
    expect(scanCode).toBe(0);
    const text = await readFile(path.join(cwd, 'scan.json'), 'utf8');
    const scan = JSON.parse(text);
    expect(scan.results).toHaveLength(pages);
    // Uncapped, the evidence alone would be over the limit; the export drops it instead.
    const withEvidence = { ...scan, results: scan.results.map((r: object) => ({ ...r, passes: namePassEvidence([{ id: 'button-name', nodes: Array.from({ length: 150 }, (_, i) => weak(0, i)) }]) })) };
    expect(axeJsonByteLength(`${JSON.stringify(withEvidence, null, 2)}\n`)).toBeGreaterThan(MAX_AXE_JSON_BYTES);
    expect(axeJsonByteLength(text)).toBeLessThanOrEqual(MAX_AXE_JSON_BYTES);
    expect(scan.results.some((r: { passes?: unknown }) => r.passes !== undefined)).toBe(false);
    for (const extra of [[], ['--no-weak-text-warning']]) {
      let out = '';
      const code = await run(['--current', 'scan.json', '--baseline', 'scan.json', '--json', '-', ...extra], { cwd, now, env: {} as NodeJS.ProcessEnv, stdout: (c) => { out += c; }, stderr: () => {} });
      expect(code).toBe(0);
      expect(JSON.parse(out).verdict).toBe('PASS');
    }
  }, 120_000);

  it('fitNamePassEvidence keeps evidence that fits and strips it all when over, matching the export without it', () => {
    const results = [toAxeResults('https://a.test/', nativeAxe([{ id: 'image-alt', nodes: [{ target: ['img'], html: '<img alt="image">' }] }]), 'ua')];
    const report = { tool: 'a11ygate', results };
    const json = `${JSON.stringify(report, null, 2)}\n`;
    expect(fitNamePassEvidence(report, json, MAX_AXE_JSON_BYTES)).toEqual({ report, json, stripped: false });
    const bare = { tool: 'a11ygate', results: results.map(({ passes, ...rest }) => { void passes; return rest; }) };
    const fitted = fitNamePassEvidence(report, json, json.length - 1);
    expect(fitted.stripped).toBe(true);
    expect(fitted.json).toBe(`${JSON.stringify(bare, null, 2)}\n`);
  });

  it('a scan report (results envelope) passed to ci shows the weak name of a fixed finding, gate unchanged', async () => {
    const rule = { id: 'image-alt', impact: 'critical', tags: ['wcag2a', 'wcag111'], help: 'Images must have alternative text', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/image-alt' };
    const before = toAxeResults('http://127.0.0.1:4100/', { ...nativeAxe([]), violations: [{ ...rule, nodes: [{ target: ['img.hero'], html: '<img class="hero" src="hero.jpg">' }] }] }, 'ua');
    const after = toAxeResults('http://127.0.0.1:4200/', nativeAxe([{ ...rule, nodes: [{ target: ['img.hero'], html: '<img class="hero" src="hero.jpg" alt="image">' }] }]), 'ua');
    const scanReport = (results: unknown[]) => ({ tool: 'a11ygate', kind: 'site-scan', schemaVersion: 1, results });
    const { on, off } = await gateBoth(scanReport([after]), scanReport([before]));
    expectSameGate(on, off);
    expect(on.code).toBe(0);
    expect(on.json.counts).toEqual({ new: 0, fixed: 1, stillOpen: 0 });
    expect(on.markdown).toContain(HEADING);
    expect(on.markdown).toContain('— `img.hero` — finding no longer reported; current name (alt) is "image"');
  });
});

describe('fixed-element attribution keeps frame and shadow-DOM structure apart (round 5 finding)', () => {
  // axe: each top-level target part is a frame, a nested array is a path through shadow roots. Both of these
  // flatten to the gate selector `#host button` and share one gate fingerprint.
  const url = 'http://127.0.0.1:4173/';
  const rule = { id: 'button-name', impact: 'critical', tags: ['wcag2a', 'wcag412'], help: 'Buttons must have discernible text', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/button-name' };
  const base = { url, testEngine: { version: '4.14.0' }, toolOptions: { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } } };
  const IFRAME = ['#host', 'button'];
  const SHADOW = [['#host', 'button']];
  const baselineAt = (target: unknown[]) => [{ ...base, timestamp: '2026-12-01T09:00:00.000Z', violations: [{ ...rule, nodes: [{ target, html: '<button></button>' }] }] }];
  const currentAt = (target: unknown[]) => [{ ...base, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes: [{ ...rule, nodes: [{ target, html: '<button>button</button>' }] }] }];
  const nativeAxe = (violations: unknown[], passes: unknown) => ({ testEngine: { version: '4.14.0' }, timestamp: '2026-12-13T09:00:00.000Z', violations, passes }) as Parameters<typeof toAxeResults>[1];
  const scanReport = (results: AxeResults[]) => ({ tool: 'a11ygate', kind: 'site-scan', schemaVersion: 1, results });
  const scanBefore = (target: unknown[]) => scanReport([toAxeResults(url, nativeAxe([{ ...rule, nodes: [{ target, html: '<button></button>' }] }], []), 'ua')]);
  const scanAfter = (target: unknown[]) => scanReport([toAxeResults(url, nativeAxe([], [{ ...rule, nodes: [{ target, html: '<button>button</button>' }] }]), 'ua')]);

  async function expectNoAttribution(current: unknown, baseline: unknown) {
    const { on, off } = await gateBoth(current, baseline);
    expectSameGate(on, off);
    expect(on.code).toBe(0);
    expect(on.json.verdict).toBe('PASS');
    expect(on.json.counts).toEqual({ new: 0, fixed: 1, stillOpen: 0 });
    expect(on.json).not.toHaveProperty('weakText');
    expect(on.markdown).not.toContain('Weak accessible text');
  }

  async function expectAttribution(current: unknown, baseline: unknown) {
    const { on, off } = await gateBoth(current, baseline);
    expectSameGate(on, off);
    expect(on.code).toBe(0);
    expect(on.json.counts).toEqual({ new: 0, fixed: 1, stillOpen: 0 });
    expect(on.json.weakText.warnings.map((w: WeakTextWarning) => [w.scope, w.selector, w.text])).toEqual([['fixed', '#host button', 'button']]);
  }

  it('raw axe JSON: an iframe button fixed by removal is never given a shadow-root button\'s name, and vice versa', async () => {
    await expectNoAttribution(currentAt(SHADOW), baselineAt(IFRAME));
    await expectNoAttribution(currentAt(IFRAME), baselineAt(SHADOW));
    // Controls: the same structure on both sides is attributed.
    await expectAttribution(currentAt(SHADOW), baselineAt(SHADOW));
    await expectAttribution(currentAt(IFRAME), baselineAt(IFRAME));
    // A light-DOM descendant selector with the same flat text is a third, different element.
    await expectNoAttribution(currentAt(['#host button']), baselineAt(IFRAME));
    await expectNoAttribution(currentAt(SHADOW), baselineAt(['#host button']));
  });

  it('a11ygate scan JSON records the nested target, so the same holds after scan flattening', async () => {
    const shadow = scanBefore(SHADOW).results[0]!;
    expect(shadow.nestedTargets).toBe(true);
    expect(shadow.violations[0]!.nodes[0]).toEqual({ target: ['#host button'], axeTarget: [['#host', 'button']], html: '<button></button>' });
    // Frame-only and plain targets are unchanged (no axeTarget).
    expect(scanBefore(IFRAME).results[0]!.violations[0]!.nodes[0]).toEqual({ target: ['#host', 'button'], html: '<button></button>' });
    expect(scanAfter(SHADOW).results[0]!.passes![0]!.nodes[0]).toEqual({ target: ['#host button'], axeTarget: [['#host', 'button']], html: '<button>button</button>' });
    await expectNoAttribution(scanAfter(SHADOW), scanBefore(IFRAME));
    await expectNoAttribution(scanAfter(IFRAME), scanBefore(SHADOW));
    await expectNoAttribution(scanAfter(['#host button']), scanBefore(SHADOW));
    await expectAttribution(scanAfter(SHADOW), scanBefore(SHADOW));
    await expectAttribution(scanAfter(IFRAME), scanBefore(IFRAME));
  });

  it('an older scan JSON without recorded structure is never matched (location unknown, no warning)', async () => {
    // As written before this change: no `nestedTargets` mark and no `axeTarget`.
    const legacy = (report: ReturnType<typeof scanBefore>) => JSON.parse(JSON.stringify(report, (key, value) => key === 'nestedTargets' || key === 'axeTarget' ? undefined : value));
    await expectNoAttribution(scanAfter(SHADOW), legacy(scanBefore(SHADOW)));
    await expectNoAttribution(scanAfter(SHADOW), legacy(scanBefore(IFRAME)));
    await expectNoAttribution(scanAfter(['#host button']), legacy(scanBefore(['#host button'])));
    // An axeTarget that does not describe the flat target is not trusted.
    const forged = scanBefore(IFRAME);
    (forged.results[0]!.violations[0]!.nodes[0] as { axeTarget?: unknown }).axeTarget = [['#other', 'button']];
    await expectNoAttribution(scanAfter(SHADOW), forged);
  });
});
