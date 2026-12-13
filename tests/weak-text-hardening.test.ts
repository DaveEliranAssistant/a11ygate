import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DISCLAIMER, LEGAL_DISCLAIMER } from '@/lib/copy';
import { diffScans } from '@/lib/diff';
import { prSummaryMarkdown, weakTextSection } from '@/lib/export-markdown';
import { NAME_PASS_MAX_HTML, NAME_PASS_MAX_NODES, namePassEvidence, toAxeResults } from '@/lib/scan/engines/axe';
import { WEAK_TEXT_MAX_JSON, WEAK_TEXT_MAX_ROWS, type WeakTextWarning } from '@/lib/weak-text';
import { advisoryWeakText, run } from '@/packages/cli/src/run';
import { buildCommentBody } from '@/action/comment.mjs';
import { makeFinding } from './helpers';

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

describe('Action invocation under a large advisory (finding 2)', () => {
  // Runs the shipped Action entry point (action/run.mjs → action/dist/cli.mjs through buffered spawnSync,
  // exactly as in GitHub Actions) with and without the advisory, and compares what the Action reads back.
  it('the exit code, the outputs and the job summary counts are the same with the advisory on and off', async () => {
    const { baseline, current } = manyWeakButtons(1000);
    const results: { status: number | null; stdout: string; outputs: string; summary: string; result: Record<string, unknown> }[] = [];
    for (const off of [false, true]) {
      const workspace = await tempDir();
      await writeFile(path.join(workspace, 'current.json'), JSON.stringify(current));
      await writeFile(path.join(workspace, 'baseline.json'), JSON.stringify(baseline));
      if (off) await writeFile(path.join(workspace, '.a11ygate.yml'), 'noWeakTextWarning: true\n');
      await writeFile(path.join(workspace, 'outputs.txt'), '');
      await writeFile(path.join(workspace, 'step-summary.md'), '');
      const child = spawnSync(process.execPath, [path.join(ROOT, 'action', 'run.mjs')], {
        cwd: workspace,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        // A minimal environment: no token, so nothing is posted; no inherited A11Y*/GITHUB* settings.
        env: { PATH: process.env.PATH ?? '', HOME: workspace, GITHUB_WORKSPACE: workspace, RUNNER_TEMP: workspace, GITHUB_OUTPUT: path.join(workspace, 'outputs.txt'), GITHUB_STEP_SUMMARY: path.join(workspace, 'step-summary.md'), A11Y_CURRENT: 'current.json', A11Y_BASELINE: 'baseline.json', A11Y_COMMENT: 'false' } as unknown as NodeJS.ProcessEnv,
      });
      results.push({
        status: child.status,
        // The doctor preflight reports the .a11ygate.yml itself; compare the gate CLI's own stdout.
        stdout: child.stdout.slice(child.stdout.indexOf('# A11yGate —')).replace(/Generated: \S+/g, 'Generated: <t>'),
        outputs: await readFile(path.join(workspace, 'outputs.txt'), 'utf8'),
        summary: await readFile(path.join(workspace, 'step-summary.md'), 'utf8'),
        result: JSON.parse(await readFile(path.join(workspace, 'a11ygate-result.json'), 'utf8')),
      });
    }
    const [on, off] = results as [typeof results[0], typeof results[0]];
    expect(on.status).toBe(0);
    expect(off.status).toBe(0);
    expect(on.outputs).toBe(off.outputs);
    expect(on.outputs).toContain('exit-code=0');
    expect(on.outputs).toContain('verdict=PASS');
    expect(on.outputs).toContain('fixed=1000');
    expect(on.stdout.length).toBeGreaterThan(50_000);
    expect(on.stdout).toBe(off.stdout);
    expect(on.summary).toContain(HEADING);
    expect(off.summary).not.toContain('Weak accessible text');
    expect(on.summary.replace(STRIP, '').replace(/Generated: \S+/, '')).toBe(off.summary.replace(/Generated: \S+/, ''));
    expect(on.result.counts).toEqual(off.result.counts);
    expect(buildCommentBody(on.summary)).toContain(LEGAL_DISCLAIMER);
  }, 60_000);
});

describe('scan output keeps bounded name evidence for ci (finding 3)', () => {
  const nativeAxe = (passes: unknown) => ({ testEngine: { version: '4.14.0' }, timestamp: '2026-12-13T09:00:00.000Z', violations: [], passes });

  it('keeps only name-rule pass nodes, bounded and without coercion; omits the field when there are none', () => {
    const passes = [
      { id: 'image-alt', nodes: [{ target: ['img.hero'], html: '<img class="hero" alt="image">' }, { target: [{ toString: null }], html: '<img>' }, { target: ['img.long'], html: `<img alt="x" data-x="${'z'.repeat(1000)}">` }] },
      { id: 'color-contrast', nodes: [{ target: ['p'], html: '<p>x</p>' }] },
      { id: 'link-name', nodes: Array.from({ length: 500 }, (_, i) => ({ target: [`a.l${i}`], html: `<a class="l${i}" href="/">x</a>` })) },
    ];
    const evidence = namePassEvidence(passes);
    expect(evidence.map((r) => r.id)).toEqual(['image-alt', 'link-name']);
    expect(evidence.flatMap((r) => r.nodes)).toHaveLength(NAME_PASS_MAX_NODES);
    expect(evidence[0]!.nodes.map((n) => n.target.join(' '))).toEqual(['img.hero', 'img.long']);
    expect(evidence[0]!.nodes[1]!.html).toHaveLength(NAME_PASS_MAX_HTML);
    expect(namePassEvidence('junk')).toEqual([]);
    expect(toAxeResults('https://a.test/', nativeAxe(passes), 'ua').passes).toEqual(evidence);
    expect(toAxeResults('https://a.test/', nativeAxe(undefined), 'ua')).not.toHaveProperty('passes');
    expect(toAxeResults('https://a.test/', nativeAxe([{ id: 'color-contrast', nodes: [{ target: ['p'], html: '<p/>' }] }]), 'ua')).not.toHaveProperty('passes');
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
