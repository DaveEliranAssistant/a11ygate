import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { serveFixture } from './scan-server';
import { accessibleTextFromHtml, weakTextReason } from '../lib/weak-text';

// A real Chromium + axe scan of a "before" and an "after" page, then the ci gate on the two scan reports:
// the advisory names the weak names that replaced missing ones; the gate result is the same with it off.
const repoRoot = path.resolve(__dirname, '..');
const cli = path.join(repoRoot, 'packages/cli/dist/cli.mjs');
const fixtures = path.join(__dirname, 'fixtures', 'weak-text');

function runCli(args: string[], cwd: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test.describe('weak accessible text advisory from a real scan', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });
  let dir: string;

  test.beforeAll(async () => {
    const built = spawnSync(process.execPath, [path.join(repoRoot, 'packages/cli/build.mjs')], { cwd: repoRoot, encoding: 'utf8' });
    expect(built.status, built.stderr).toBe(0);
    dir = await mkdtemp(path.join(tmpdir(), 'a11ygate-weak-e2e-'));
  });

  test.afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  test('scan → scan → ci flags "image" and "click here" on fixed findings, never the gate', async () => {
    for (const state of ['before', 'after']) {
      const server = await serveFixture(path.join(fixtures, state));
      try {
        const result = await runCli(['scan', `${server.origin}/`, '--delay-ms', '0', '--out-dir', state], dir);
        expect([0, 1], result.stderr).toContain(result.code);
      } finally { await server.close(); }
    }
    const scan = JSON.parse(await readFile(path.join(dir, 'after', 'a11ygate-scan.json'), 'utf8'));
    // Only potentially weak names are kept as evidence; strong names ("Add to cart", "Save document More",
    // the role="img" title "Office floor plan") are not stored.
    expect(scan.results[0].passes.map((r: { id: string }) => r.id).sort()).toEqual(['image-alt', 'link-name']);

    const gate = (extra: string[]) => runCli(['ci', '--current', 'after/a11ygate-scan.json', '--baseline', 'before/a11ygate-scan.json', '--json', '-', ...extra], dir);
    const on = await gate([]);
    const off = await gate(['--no-weak-text-warning']);
    expect(on.code, on.stderr).toBe(off.code);
    const onJson = JSON.parse(on.stdout);
    const offJson = JSON.parse(off.stdout);
    expect(onJson.verdict).toBe(offJson.verdict);
    expect(onJson.counts).toEqual(offJson.counts);
    expect(onJson.counts.fixed).toBeGreaterThanOrEqual(6);
    // Round 3: the SVG fixed with a root title attribute is a real svg-img-alt fix; its nested <g><title>image
    // is not the SVG's name, so it is not flagged.
    const before = JSON.parse(await readFile(path.join(dir, 'before', 'a11ygate-scan.json'), 'utf8'));
    expect(JSON.stringify(before.results[0].violations.find((v: { id: string }) => v.id === 'svg-img-alt')?.nodes ?? [])).toContain('#t');
    expect(scan.results[0].violations.some((v: { id: string }) => v.id === 'svg-img-alt')).toBe(false);
    expect(offJson).not.toHaveProperty('weakText');
    const flagged = onJson.weakText.warnings.map((w: { ruleId: string; text: string }) => `${w.ruleId}:${w.text}`).sort();
    expect(flagged).toEqual(['image-alt:image', 'link-name:click here']);
    expect(onJson.weakText.warnings.some((w: { ruleId: string }) => w.ruleId === 'svg-img-alt')).toBe(false);

    const md = await runCli(['ci', '--current', 'after/a11ygate-scan.json', '--baseline', 'before/a11ygate-scan.json'], dir);
    expect(md.stdout).toContain('## Weak accessible text (advisory)');
    expect(md.stdout).not.toContain('"Add to cart"');
  });

  // Round 5: an unnamed button inside <iframe id="host"> (axe target ["#host","button"]) and a different button in
  // the open shadow root of <div id="host"> (axe target [["#host","button"]]) both flatten to `#host button`.
  // The advisory must not give the removed iframe button the shadow button's name. Control: shadow → shadow.
  test('scan → scan → ci keeps iframe and shadow-root buttons apart (round 5), with a same-structure control', async () => {
    for (const state of ['frame-before', 'shadow-before', 'shadow-after']) {
      const server = await serveFixture(path.join(fixtures, state));
      try {
        const result = await runCli(['scan', `${server.origin}/`, '--delay-ms', '0', '--out-dir', state], dir);
        expect([0, 1], result.stderr).toContain(result.code);
      } finally { await server.close(); }
    }
    const read = async (state: string) => {
      const { results } = JSON.parse(await readFile(path.join(dir, state, 'a11ygate-scan.json'), 'utf8'));
      expect(results).toHaveLength(1);
      return results[0];
    };
    const nodeOf = (result: { violations: { id: string; nodes: unknown[] }[] }) => result.violations.find((v) => v.id === 'button-name')?.nodes[0];
    // Real axe output, as recorded by the scan: same flat selector, different structure.
    expect(nodeOf(await read('frame-before'))).toMatchObject({ target: ['#host', 'button'] });
    expect(nodeOf(await read('frame-before'))).not.toHaveProperty('axeTarget');
    expect(nodeOf(await read('shadow-before'))).toMatchObject({ target: ['#host button'], axeTarget: [['#host', 'button']] });
    const after = await read('shadow-after');
    expect(after.nestedTargets).toBe(true);
    expect(after.passes.find((r: { id: string }) => r.id === 'button-name').nodes).toEqual([{ target: ['#host button'], axeTarget: [['#host', 'button']], html: '<button type="button">button</button>' }]);

    const gate = (baseline: string, extra: string[]) => runCli(['ci', '--current', 'shadow-after/a11ygate-scan.json', '--baseline', `${baseline}/a11ygate-scan.json`, '--json', '-', ...extra], dir);
    for (const baseline of ['frame-before', 'shadow-before']) {
      const on = await gate(baseline, []);
      const off = await gate(baseline, ['--no-weak-text-warning']);
      expect(on.code, on.stderr).toBe(0);
      expect(off.code, off.stderr).toBe(0);
      const onJson = JSON.parse(on.stdout);
      const offJson = JSON.parse(off.stdout);
      expect(onJson.verdict).toBe('PASS');
      expect(offJson.verdict).toBe('PASS');
      expect(onJson.counts).toEqual({ new: 0, fixed: 1, stillOpen: 0 });
      expect(offJson.counts).toEqual(onJson.counts);
      expect(offJson).not.toHaveProperty('weakText');
      if (baseline === 'frame-before') {
        // A different element (the iframe was removed): no attribution.
        expect(onJson).not.toHaveProperty('weakText');
      } else {
        expect(onJson.weakText.warnings.map((w: { scope: string; ruleId: string; selector: string; text: string }) => [w.scope, w.ruleId, w.selector, w.text])).toEqual([['fixed', 'button-name', '#host button', 'button']]);
      }
    }
  });

  // Round 2: the snippet reader agrees with Chromium's computed name for markup a regex used to misread.
  test('snippet reader matches Chromium names for quoted attribute text, role="img" with title and an SVG with a nested title', async ({ page }) => {
    const server = await serveFixture(path.join(fixtures, 'after'));
    try {
      await page.goto(`${server.origin}/`);
      for (const [selector, role, name] of [['button.save', 'button', 'Save document More'], ['div.plan', 'img', 'Office floor plan'], ['svg#t', 'img', 'Office floor plan']] as const) {
        await expect(page.locator(selector)).toHaveRole(role);
        await expect(page.locator(selector)).toHaveAccessibleName(name);
        const html = await page.locator(selector).evaluate((el) => el.outerHTML);
        const read = accessibleTextFromHtml(html);
        expect(read?.text).toBe(name);
        expect(weakTextReason(read!.text, read!)).toBeNull();
      }
    } finally { await server.close(); }
  });
});
