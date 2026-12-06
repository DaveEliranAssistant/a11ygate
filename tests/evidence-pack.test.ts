import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTOMATED_LIMITS, buildEvidencePack, COMMIT_UNAVAILABLE_NOTE, EVIDENCE_DISCLAIMER, frontPageHtml, frontPageMarkdown, sha256, type EvidenceManifest } from '@/lib/evidence/pack';
import { createZip, readZip } from '@/lib/evidence/zip';
import type { VisitOutcome } from '@/lib/scan/crawl';
import type { AxeResults } from '@/lib/types';
import { ciBranchFromEnv, defaultGitCommitMeta, evidenceHelpText, isRecordableGitBranch, isSafeBranchName, parseEvidenceArgs, runEvidence } from '@/packages/cli/src/evidence';
import { run } from '@/packages/cli/src/run';
import { runScan, type ScanEngineFactory } from '@/packages/cli/src/scan';

const ORIGIN = 'https://site.test';
const SCANNED_AT = new Date('2026-11-12T10:00:00+02:00'); // non-UTC input; must be recorded as UTC
const SHA = 'a958d7d0123456789abcdef0123456789abcdef0';
const CONTRAST = { id: 'color-contrast', impact: 'serious' as const, tags: ['wcag2aa', 'wcag143'], help: 'Contrast', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/color-contrast', nodes: [{ target: ['p.faint'], html: '<p class="faint">x</p>' }] };
const IMAGE_ALT = { id: 'image-alt', impact: 'critical' as const, tags: ['wcag2a', 'wcag111'], help: 'Images must have alternative text', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/image-alt', nodes: [{ target: ['img'], html: '<img src="a.png">' }] };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a2f40000000049454e44ae426082', 'hex');

function axeResult(url: string, violations: AxeResults['violations']): AxeResults {
  return { url, timestamp: '2026-11-12T08:00:00.000Z', testEngine: { version: '4.14.0' }, violations, toolOptions: {}, scanConfig: {}, scanStatus: 'complete' };
}

/** Local fake site; no browser, no network. */
const engine: ScanEngineFactory = async () => ({
  axeVersion: '4.14.0',
  visit: async (url: string): Promise<VisitOutcome> => {
    const { pathname } = new URL(url);
    if (pathname === '/') return { status: 200, finalUrl: url, links: [`${ORIGIN}/about`], result: axeResult(url, [CONTRAST]) };
    if (pathname === '/about') return { status: 200, finalUrl: url, links: [], result: axeResult(url, [IMAGE_ALT]) };
    return { status: 404, finalUrl: url, links: [], error: 'HTTP 404' };
  },
  close: async () => undefined,
});

const quiet = { stdout: () => undefined, stderr: () => undefined };
let dir: string;

async function scanFixture(formats = 'sarif,junit'): Promise<string> {
  const code = await runScan([ORIGIN, '--crawl', '2', '--out-dir', 'out', '--format', formats, '--fail-on', 'none'], {
    ...quiet, cwd: dir, version: '0.1.0', now: () => SCANNED_AT, engine, sleep: async () => undefined,
    fetch: async () => ({ ok: false, status: 404, text: async () => '' }),
  });
  expect(code).toBe(0);
  const out = path.join(dir, 'out');
  await mkdir(path.join(out, 'screenshots'), { recursive: true });
  await writeFile(path.join(out, 'screenshots', 'home.png'), PNG);
  return out;
}

async function pack(args: string[], now = new Date('2026-11-14T09:30:00Z'), env: Record<string, string> = {}) {
  let err = '';
  const code = await runEvidence(['pack', '--from', 'out', ...args], {
    cwd: dir, stdout: () => undefined, stderr: (c) => { err += c; }, now: () => now, version: '0.1.0', gitHead: async () => null, env,
  });
  return { code, err };
}

async function entries(file = 'out/a11ygate-evidence.zip') {
  const zip = readZip(await readFile(path.join(dir, file)));
  return new Map(zip.map((e) => [e.path, Buffer.from(e.data)]));
}

function manifestOf(map: Map<string, Buffer>): EvidenceManifest {
  return JSON.parse(map.get('manifest.json')!.toString('utf8')) as EvidenceManifest;
}

beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'a11ygate-evidence-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('zip writer', () => {
  it('round-trips stored and deflated entries', () => {
    const zip = createZip([{ path: 'a.txt', data: Buffer.from('hello hello hello') }, { path: 'img/x.png', data: PNG }]);
    expect(readZip(zip).map((e) => [e.path, Buffer.from(e.data).toString('hex')])).toEqual([
      ['a.txt', Buffer.from('hello hello hello').toString('hex')], ['img/x.png', PNG.toString('hex')],
    ]);
    expect(() => createZip([{ path: '../evil', data: Buffer.alloc(0) }])).toThrow(/Unsafe/);
  });
});

describe('a11ygate evidence pack', () => {
  it('writes the required layout from a local scan output directory', async () => {
    await scanFixture();
    expect((await pack(['--commit', SHA])).code).toBe(0);
    const map = await entries();
    expect([...map.keys()]).toEqual([
      'manifest.json', 'report.md', 'report.html',
      'engines/axe.json', 'scan/a11ygate-scan.html', 'scan/a11ygate-scan.json', 'scan/a11ygate-scan.junit.xml',
      'scan/a11ygate-scan.md', 'scan/a11ygate-scan.sarif', 'screenshots/home.png',
    ]);
    const manifest = manifestOf(map);
    expect(manifest).toMatchObject({
      tool: 'a11ygate', kind: 'evidence-pack', toolVersion: '0.1.0', commit: { sha: SHA, source: 'flag' },
      timestamps: { timezone: 'UTC', packedAt: '2026-11-14T09:30:00.000Z', scannedAt: '2026-11-12T08:00:00.000Z' },
      scope: { startUrl: `${ORIGIN}/`, pagesScanned: 2 },
      engines: [{ id: 'axe', version: '4.14.0', ruleSet: { version: '4.14.0', tags: expect.arrayContaining(['wcag2aa']) } }],
      disclaimer: EVIDENCE_DISCLAIMER,
    });
    for (const stamp of Object.values(manifest.timestamps)) if (stamp !== 'UTC' && stamp) expect(stamp).toMatch(/Z$/);
    // Copied files keep their original bytes.
    expect(map.get('scan/a11ygate-scan.sarif')!.equals(await readFile(path.join(dir, 'out/a11ygate-scan.sarif')))).toBe(true);
    expect(map.get('screenshots/home.png')!.equals(PNG)).toBe(true);
  });

  it('(a) manifest SHA-256 hashes match every file in the pack', async () => {
    await scanFixture();
    expect((await pack([])).code).toBe(0);
    const map = await entries();
    const manifest = manifestOf(map);
    const listed = manifest.files.map((f) => f.path).sort();
    expect(listed).toEqual([...map.keys()].filter((p) => p !== 'manifest.json').sort());
    for (const file of manifest.files) {
      const data = map.get(file.path)!;
      expect(file.sha256).toBe(sha256(data));
      expect(file.bytes).toBe(data.length);
    }
    // Tampering is detectable.
    expect(sha256(Buffer.concat([map.get('report.md')!, Buffer.from(' ')]))).not.toBe(manifest.files.find((f) => f.path === 'report.md')!.sha256);
  });

  it('(b) re-packing the same inputs is deterministic except timestamps', async () => {
    await scanFixture();
    expect((await pack(['--out', 'one.zip', '--commit', SHA], new Date('2026-11-14T09:30:00Z'))).code).toBe(0);
    expect((await pack(['--out', 'two.zip', '--commit', SHA], new Date('2026-12-01T23:59:59Z'))).code).toBe(0);
    const [one, two] = [await entries('one.zip'), await entries('two.zip')];
    expect([...one.keys()]).toEqual([...two.keys()]);
    for (const [name, data] of one) if (name !== 'manifest.json') expect(data.equals(two.get(name)!), name).toBe(true);
    const strip = (m: EvidenceManifest) => ({ ...m, timestamps: { ...m.timestamps, packedAt: '<packedAt>' } });
    expect(manifestOf(one).timestamps.packedAt).not.toBe(manifestOf(two).timestamps.packedAt);
    expect(strip(manifestOf(one))).toEqual(strip(manifestOf(two)));
    // Same timestamp => byte-identical archive.
    expect((await pack(['--out', 'three.zip', '--commit', SHA], new Date('2026-11-14T09:30:00Z'))).code).toBe(0);
    expect((await readFile(path.join(dir, 'one.zip'))).equals(await readFile(path.join(dir, 'three.zip')))).toBe(true);
  });

  it('(c) front page always has scope, the automated-testing limits section and the disclaimer', async () => {
    await scanFixture('json');
    expect((await pack([])).code).toBe(0);
    const map = await entries();
    const md = map.get('report.md')!.toString('utf8');
    const html = map.get('report.html')!.toString('utf8');
    for (const text of [md, html]) {
      expect(text).toContain('Scope scanned');
      expect(text).toContain('What automated testing cannot cover');
      expect(text).toContain('Automated testing only. Not a WCAG audit, certification or legal advice.');
      for (const item of AUTOMATED_LIMITS) expect(text).toContain(item.replace(/&/g, '&amp;'));
      expect(text).not.toMatch(/\bcertified\b|WCAG compliant|EAA compliant|guarantee|fixes everything/i);
    }
    // SARIF and JUnit are generated from the scan JSON when the scan did not write them.
    expect(map.has('scan/a11ygate-scan.sarif') && map.has('scan/a11ygate-scan.junit.xml')).toBe(true);
    expect(manifestOf(map).files.find((f) => f.path === 'scan/a11ygate-scan.sarif')!.source).toBe('generated');
    expect(md).toMatchSnapshot('report.md');
    expect(html).toMatchSnapshot('report.html');
  });

  it('(c) the limits section and disclaimer survive an empty scan', () => {
    const report = { tool: 'a11ygate', kind: 'site-scan', schemaVersion: 1, version: '0.1.0', axeVersion: null, scannedAt: '', startUrl: 'https://x.test/', origin: 'https://x.test', verdict: 'PASS', failOn: 'none', reason: '', options: { maxPages: 1, delayMs: 0, tags: [], userAgent: '', robots: '' }, counts: { pagesScanned: 0, pagesFailed: 0, skippedLinks: 0, findings: 0, byImpact: { critical: 0, serious: 0, moderate: 0, minor: 0, unknown: 0 } }, pages: [], skipped: [], findings: [], boundaries: [], results: [] } as const;
    const input = { report: report as never, engines: [], commit: { sha: null, source: 'unavailable' as const, note: COMMIT_UNAVAILABLE_NOTE }, contents: [] };
    for (const text of [frontPageMarkdown(input), frontPageHtml(input)]) {
      expect(text).toContain('What automated testing cannot cover');
      expect(text).toContain(EVIDENCE_DISCLAIMER);
      expect(text).toContain('unavailable');
    }
  });

  it('(d) never includes .env files, credentials, tokens or environment values', async () => {
    const out = await scanFixture();
    const secretValue = 'zz-super-secret-value-123456';
    await writeFile(path.join(out, '.env'), `API_TOKEN=${secretValue}\n`);
    await writeFile(path.join(out, '.env.local'), `SECRET=${secretValue}\n`);
    await writeFile(path.join(out, 'credentials.json'), JSON.stringify({ token: secretValue }));
    await writeFile(path.join(out, 'token.txt'), secretValue);
    await writeFile(path.join(out, 'engines', 'env.json'), JSON.stringify({ env: { API_TOKEN: secretValue } }));
    await writeFile(path.join(out, 'screenshots', '.env.png'), secretValue);
    await writeFile(path.join(out, 'screenshots', 'fake.png'), secretValue); // not an image: skipped
    const env = { A11YGATE_TEST_API_TOKEN: 'env-only-token-value-987654', HOME: '/home/someone', PATH: '/usr/bin' };
    expect((await pack([], undefined, env)).code).toBe(0);
    const zip = await readFile(path.join(dir, 'out/a11ygate-evidence.zip'));
    const map = await entries();
    const haystacks = [zip.toString('latin1'), ...[...map.values()].map((d) => d.toString('utf8'))];
    for (const text of haystacks) {
      for (const needle of [secretValue, env.A11YGATE_TEST_API_TOKEN, 'API_TOKEN', '.env', 'credentials.json', 'token.txt', '/home/someone', 'A11YGATE_TEST']) {
        expect(text).not.toContain(needle);
      }
      expect(text).not.toMatch(/ghp_[A-Za-z0-9]{30,}|github_pat_|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY/);
    }
    expect([...map.keys()].every((p) => /^(manifest\.json|report\.(md|html)|scan\/a11ygate-scan\.[a-z.]+|engines\/(axe|htmlcs|ibm|lighthouse)\.json|screenshots\/[A-Za-z0-9][\w.-]*\.(png|jpe?g|webp))$/.test(p))).toBe(true);
  });

  it('(d) refuses to pack when an included file holds a credential or a secret env value', async () => {
    const out = await scanFixture();
    const axe = path.join(out, 'engines', 'axe.json');
    const original = await readFile(axe, 'utf8');
    await writeFile(axe, JSON.stringify({ leaked: 'ghp_' + 'a'.repeat(36) }));
    let result = await pack([]);
    expect(result.code).toBe(2);
    expect(result.err).toContain('engines/axe.json: GitHub token');
    expect(result.err).not.toContain('a'.repeat(36));
    await writeFile(axe, original.replace('Contrast', 'Contrast env-only-token-value-987654'));
    result = await pack([], undefined, { MY_API_TOKEN: 'env-only-token-value-987654' });
    expect(result.code).toBe(2);
    expect(result.err).toContain('secret environment variable');
    expect(result.err).not.toContain('env-only-token-value-987654');
  });

  it('records an unavailable commit SHA instead of inventing one', async () => {
    await scanFixture();
    const { code, err } = await pack([]);
    expect(code).toBe(0);
    expect(err).toContain('commit SHA unavailable');
    const map = await entries();
    expect(manifestOf(map).commit).toEqual({ sha: null, source: 'unavailable', note: COMMIT_UNAVAILABLE_NOTE });
    expect(map.get('report.md')!.toString('utf8')).toContain('Commit: unavailable');
  });

  it('uses git HEAD when available', async () => {
    await scanFixture();
    expect(await runEvidence(['pack', '--from', 'out'], { ...quiet, cwd: dir, version: '0.1.0', gitHead: async () => SHA, env: {} })).toBe(0);
    expect(manifestOf(await entries()).commit).toEqual({ sha: SHA, source: 'git' });
  });

  it('(R48) records commit time and branch, still hash-checked, when git provides them', async () => {
    await scanFixture();
    const committedAt = '2026-11-10T16:08:28+02:00';
    expect(await runEvidence(['pack', '--from', 'out'], { ...quiet, cwd: dir, version: '0.1.0', gitHead: async () => SHA, gitCommitMeta: async () => ({ committedAt, branch: 'feature/a11y' }), env: {} })).toBe(0);
    const map = await entries();
    const manifest = manifestOf(map);
    expect(manifest.commit).toEqual({ sha: SHA, source: 'git', committedAt, branch: 'feature/a11y' });
    for (const file of manifest.files) expect(file.sha256).toBe(sha256(map.get(file.path)!));
  });

  it('(R48) drops a malformed commit time instead of recording it', async () => {
    await scanFixture();
    expect(await runEvidence(['pack', '--from', 'out', '--commit', SHA], { ...quiet, cwd: dir, version: '0.1.0', gitHead: async () => null, gitCommitMeta: async () => ({ committedAt: 'yesterday' }), env: {} })).toBe(0);
    expect(manifestOf(await entries()).commit).toEqual({ sha: SHA, source: 'flag' });
  });

  describe('(R91) branch from CI env on a detached checkout', () => {
    const committedAt = '2026-11-10T16:08:28+02:00';
    async function commitFor(meta: { committedAt?: string; branch?: string }, env: Record<string, string>, head: string | null = SHA) {
      await scanFixture();
      expect(await runEvidence(['pack', '--from', 'out'], { ...quiet, cwd: dir, version: '0.1.0', gitHead: async () => head, gitCommitMeta: async () => meta, env })).toBe(0);
      return manifestOf(await entries()).commit;
    }

    it('records GITHUB_HEAD_REF when git has no branch (detached HEAD)', async () => {
      expect(await commitFor({ committedAt }, { GITHUB_HEAD_REF: 'feat/x', GITHUB_REF_NAME: '12/merge' })).toEqual({ sha: SHA, source: 'git', committedAt, branch: 'feat/x' });
    });

    it('a branch from git wins over the CI env', async () => {
      expect(await commitFor({ committedAt, branch: 'from-git' }, { GITHUB_HEAD_REF: 'feat/x', BRANCH_NAME: 'jenkins' })).toEqual({ sha: SHA, source: 'git', committedAt, branch: 'from-git' });
    });

    it('a valid git branch the strict CI filter would reject (feat./x, @) still wins over the CI env', async () => {
      // git check-ref-format --branch accepts both; the git path keeps main's length/whitespace/NUL check only.
      expect(isSafeBranchName('feat./x')).toBe(false);
      expect(await commitFor({ committedAt, branch: 'feat./x' }, { GITHUB_HEAD_REF: 'feat/x', BRANCH_NAME: 'jenkins' })).toEqual({ sha: SHA, source: 'git', committedAt, branch: 'feat./x' });
      expect(await commitFor({ committedAt, branch: '@' }, { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: SHA, source: 'git', committedAt, branch: '@' });
      // The git path still drops whitespace/NUL/over-long names and then falls back to CI.
      expect(await commitFor({ committedAt, branch: 'a b' }, { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: SHA, source: 'git', committedAt, branch: 'feat/x' });
      expect(isRecordableGitBranch('a\u0000b')).toBe(false);
      expect(isRecordableGitBranch('x'.repeat(256))).toBe(false);
      expect(isRecordableGitBranch('feat./x')).toBe(true);
    });

    it('ignores empty and unsafe env values and falls through to the next variable', async () => {
      const unsafe = { GITHUB_HEAD_REF: '', GITHUB_REF_NAME: 'feat x', CI_COMMIT_REF_NAME: '../etc', CI_COMMIT_BRANCH: '/abs', BUILD_SOURCEBRANCHNAME: 'a\u0000b', BRANCH_NAME: 'x'.repeat(256), GIT_BRANCH: 'a\\b' };
      expect(await commitFor({ committedAt }, unsafe)).toEqual({ sha: SHA, source: 'git', committedAt });
      expect(await commitFor({ committedAt }, { ...unsafe, GIT_BRANCH: 'release/1.2' })).toEqual({ sha: SHA, source: 'git', committedAt, branch: 'release/1.2' });
      expect(await commitFor({ committedAt }, {})).toEqual({ sha: SHA, source: 'git', committedAt });
    });

    it('records main from Jenkins GIT_BRANCH=origin/main', async () => {
      expect(await commitFor({}, { GIT_BRANCH: 'origin/main' })).toEqual({ sha: SHA, source: 'git', branch: 'main' });
    });

    it('records Jenkins BRANCH_NAME=origin/release verbatim (origin/ is stripped from GIT_BRANCH only)', async () => {
      expect(await commitFor({}, { BRANCH_NAME: 'origin/release' })).toEqual({ sha: SHA, source: 'git', branch: 'origin/release' });
      expect(ciBranchFromEnv({ BRANCH_NAME: 'origin/release', GIT_BRANCH: 'origin/main' })).toBe('origin/release');
      expect(ciBranchFromEnv({ GIT_BRANCH: 'origin/main' })).toBe('main');
    });

    it('rejects a branch name or path segment that ends with .', () => {
      for (const bad of ['release.', 'feat./x', 'feat/x.']) expect(isSafeBranchName(bad), bad).toBe(false);
      for (const good of ['release/1.2', 'v1.2.3', 'a.b/c']) expect(isSafeBranchName(good), good).toBe(true);
      expect(ciBranchFromEnv({ GITHUB_HEAD_REF: 'release.', GITHUB_REF_NAME: 'release/1.2' })).toBe('release/1.2');
    });

    it('follows the documented order across GitHub, GitLab, Azure and Jenkins', () => {
      expect(ciBranchFromEnv({ GITHUB_REF_NAME: 'main', CI_COMMIT_REF_NAME: 'gl' })).toBe('main');
      expect(ciBranchFromEnv({ GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v1.0.0', CI_COMMIT_BRANCH: 'gl-branch' })).toBe('gl-branch');
      expect(ciBranchFromEnv({ CI_COMMIT_TAG: 'v1', CI_COMMIT_REF_NAME: 'v1' })).toBeUndefined();
      expect(ciBranchFromEnv({ CI_COMMIT_REF_NAME: 'gl', BUILD_SOURCEBRANCHNAME: 'az' })).toBe('gl');
      expect(ciBranchFromEnv({ BUILD_SOURCEBRANCHNAME: 'az', BRANCH_NAME: 'jk' })).toBe('az');
      expect(ciBranchFromEnv({ BRANCH_NAME: 'jk', GIT_BRANCH: 'origin/other' })).toBe('jk');
      expect(isSafeBranchName('feat/x')).toBe(true);
      for (const bad of ['', 'a..b', 'a//b', 'trail/', '-flag', 'tab\there']) expect(isSafeBranchName(bad)).toBe(false);
    });

    it('rejects . and .. path segments but accepts normal branch names', () => {
      for (const good of ['feat/x', 'release/1.2', 'main', 'v1.2.3']) expect(isSafeBranchName(good), good).toBe(true);
      for (const bad of ['feat/./x', './x', 'x/.', '.', '..', 'feat/../x', 'feat/.hidden', 'feat/x.lock']) expect(isSafeBranchName(bad), bad).toBe(false);
      expect(ciBranchFromEnv({ GITHUB_HEAD_REF: 'feat/./x', GITHUB_REF_NAME: 'feat/x' })).toBe('feat/x');
    });

    it('rejects drive-qualified paths and the other characters git check-ref-format rejects', () => {
      for (const good of ['feat/x', 'release/1.2', 'main', 'user@host-fix']) expect(isSafeBranchName(good), good).toBe(true);
      for (const bad of ['C:/release', 'feat~1', 'feat^2', 'feat?x', 'feat*x', 'feat[x', 'feat@{1}', '@']) expect(isSafeBranchName(bad), bad).toBe(false);
      expect(ciBranchFromEnv({ GITHUB_HEAD_REF: 'C:/release' })).toBeUndefined();
      expect(ciBranchFromEnv({ GITHUB_HEAD_REF: 'C:/release', GITHUB_REF_NAME: 'feat/x' })).toBe('feat/x');
    });

    it('records no branch when GITHUB_HEAD_REF is a drive-qualified path', async () => {
      expect(await commitFor({ committedAt }, { GITHUB_HEAD_REF: 'C:/release' })).toEqual({ sha: SHA, source: 'git', committedAt });
    });

    it('never records a CI branch that holds a secret env value or looks like a credential', async () => {
      const secret = 'ci-branch-secret-value-1234';
      expect(await commitFor({ committedAt }, { DEPLOY_TOKEN: secret, GITHUB_HEAD_REF: secret })).toEqual({ sha: SHA, source: 'git', committedAt });
      expect(ciBranchFromEnv({ DEPLOY_TOKEN: secret, GITHUB_HEAD_REF: `feat/${secret}`, GITHUB_REF_NAME: 'main' })).toBe('main');
      expect(ciBranchFromEnv({ API_KEY: 'short', BRANCH_NAME: 'short' })).toBeUndefined();
      expect(ciBranchFromEnv({ GITHUB_HEAD_REF: `ghp_${'a'.repeat(36)}` })).toBeUndefined();
      expect(ciBranchFromEnv({ GIT_BRANCH: `feat/sk-${'b'.repeat(24)}` })).toBeUndefined();
      await commitFor({ committedAt }, { DEPLOY_TOKEN: secret, GITHUB_HEAD_REF: secret });
      expect((await entries()).get('manifest.json')!.toString('utf8')).not.toContain(secret);
    });

    it('checks the raw Jenkins GIT_BRANCH for secrets before stripping origin/', async () => {
      const raw = 'origin/example-fixture-value';
      expect(ciBranchFromEnv({ DEPLOY_TOKEN: raw, GIT_BRANCH: raw })).toBeUndefined();
      expect(ciBranchFromEnv({ DEPLOY_TOKEN: raw, GIT_BRANCH: raw, BRANCH_NAME: 'jk' })).toBe('jk');
      expect(ciBranchFromEnv({ DEPLOY_TOKEN: 'example-fixture-value', GIT_BRANCH: raw })).toBeUndefined();
      expect(await commitFor({ committedAt }, { DEPLOY_TOKEN: raw, GIT_BRANCH: raw })).toEqual({ sha: SHA, source: 'git', committedAt });
      const manifest = (await entries()).get('manifest.json')!.toString('utf8');
      expect(manifest).not.toContain('example-fixture-value');
      expect(JSON.parse(manifest).commit?.branch).toBeUndefined();
    });

    it('the known-limits A11Y-R48 bullet describes the CI env fallback (A11Y-R91)', async () => {
      const limits = await readFile(new URL('../docs/known-limits.md', import.meta.url), 'utf8');
      const bullet = limits.split('\n').find((line) => line.includes('commit.branch') && line.includes('A11Y-R48'));
      expect(bullet).toBeDefined();
      expect(bullet).toContain('A11Y-R91');
      expect(bullet).toContain('falls back to the CI environment');
      for (const key of ['GITHUB_HEAD_REF', 'GITHUB_REF_NAME', 'CI_COMMIT_REF_NAME', 'CI_COMMIT_BRANCH', 'BUILD_SOURCEBRANCHNAME', 'BRANCH_NAME', 'GIT_BRANCH']) expect(bullet).toContain(key);
      expect(bullet).toContain('secret');
      expect(bullet).not.toContain('from git only');
      expect(limits).not.toContain('Detached CI checkouts record no `commit.branch`');
    });

    it('keeps committedAt and the unavailable-SHA behaviour unchanged', async () => {
      expect(await commitFor({ committedAt: 'yesterday' }, { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: SHA, source: 'git', branch: 'feat/x' });
      expect(await commitFor({ committedAt, branch: 'nope' }, { GITHUB_HEAD_REF: 'feat/x' }, null)).toEqual({ sha: null, source: 'unavailable', note: COMMIT_UNAVAILABLE_NOTE });
    });

    it('the evidence --help mentions the CI fallback and keeps the disclaimer', () => {
      const help = evidenceHelpText();
      expect(help).toContain('On a detached CI');
      for (const key of ['GITHUB_HEAD_REF', 'GITHUB_REF_NAME', 'CI_COMMIT_REF_NAME', 'CI_COMMIT_BRANCH', 'BUILD_SOURCEBRANCHNAME', 'BRANCH_NAME', 'GIT_BRANCH']) expect(help).toContain(key);
      expect(help).toContain('Automated testing only. Not a WCAG audit, certification or legal advice.');
    });
  });

  it('(R48) reads committedAt (git log %cI) and branch from a real git work tree', async () => {
    const repo = path.join(dir, 'repo');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2026-11-10T16:08:28+02:00', GIT_AUTHOR_DATE: '2026-11-10T16:08:28+02:00' },
    }).trim();
    git('init', '-q', '-b', 'trend-main');
    await writeFile(path.join(repo, 'a.txt'), 'a');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'one');
    const head = git('rev-parse', 'HEAD');
    expect(await defaultGitCommitMeta(repo, head)).toEqual({ committedAt: '2026-11-10T16:08:28+02:00', branch: 'trend-main', isHead: true });
    git('checkout', '-q', '-b', 'feat./x');
    expect(await defaultGitCommitMeta(repo, head)).toEqual({ committedAt: '2026-11-10T16:08:28+02:00', branch: 'feat./x', isHead: true });
    git('checkout', '-q', '--detach');
    expect(await defaultGitCommitMeta(repo, head)).toEqual({ committedAt: '2026-11-10T16:08:28+02:00', isHead: true });
    expect(await defaultGitCommitMeta(path.join(dir, 'out-of-repo-missing'), head)).toEqual({});
  });

  describe('(R91) CI branch only for the checked-out HEAD (real git repos)', () => {
    const DATE = '2026-11-10T16:08:28+02:00';
    function repoGit(repo: string) {
      return (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], {
        cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: DATE, GIT_AUTHOR_DATE: DATE },
      }).trim();
    }
    async function packIn(repo: string, args: string[], env: Record<string, string>) {
      await scanFixture();
      expect(await runEvidence(['pack', '--from', path.relative(repo, path.join(dir, 'out')), ...args], { ...quiet, cwd: repo, version: '0.1.0', env })).toBe(0);
      return manifestOf(await entries()).commit;
    }
    async function makeRepo(): Promise<[string, ReturnType<typeof repoGit>]> {
      const repo = path.join(dir, 'repo');
      await mkdir(repo);
      const git = repoGit(repo);
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'one');
      return [repo, git];
    }

    it('records no CI branch when --commit is a commit from another history (not the checked-out HEAD)', async () => {
      const [repo, git] = await makeRepo();
      const old = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--orphan', 'current-job');
      git('commit', '-q', '--allow-empty', '-m', 'new');
      expect(git('rev-list', 'current-job').split('\n')).not.toContain(old);
      expect(await packIn(repo, ['--commit', old], { GITHUB_HEAD_REF: 'current-job' })).toEqual({ sha: old, source: 'flag', committedAt: DATE });
      expect(await defaultGitCommitMeta(repo, old)).toEqual({ committedAt: DATE, isHead: false });
      expect(await defaultGitCommitMeta(repo, 'b'.repeat(40))).toEqual({ isHead: false });
    });

    it('records the CI branch for --commit <HEAD sha> (full or abbreviated) on a detached HEAD', async () => {
      const [repo, git] = await makeRepo();
      const head = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach');
      expect(await packIn(repo, ['--commit', head], { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: head, source: 'flag', committedAt: DATE, branch: 'feat/x' });
      expect(await packIn(repo, ['--commit', head.slice(0, 12)], { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: head.slice(0, 12), source: 'flag', committedAt: DATE, branch: 'feat/x' });
    });

    it('records the CI branch for a detached HEAD without --commit, and the git branch still wins when checked out', async () => {
      const [repo, git] = await makeRepo();
      const head = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach');
      expect(await packIn(repo, [], { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: head, source: 'git', committedAt: DATE, branch: 'feat/x' });
      git('checkout', '-q', 'main');
      expect(await packIn(repo, [], { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: head, source: 'git', committedAt: DATE, branch: 'main' });
    });

    it('keeps the CI fallback outside a git repo (git cannot answer)', async () => {
      const outside = path.join(dir, 'repo');
      await mkdir(outside);
      expect(await defaultGitCommitMeta(path.join(dir, 'out-of-repo-missing'), SHA)).toEqual({});
      expect(await packIn(outside, ['--commit', SHA], { GITHUB_HEAD_REF: 'feat/x' })).toEqual({ sha: SHA, source: 'flag', branch: 'feat/x' });
    });
  });

  it('validates arguments and missing scan output', async () => {
    expect(parseEvidenceArgs([])).toMatchObject({ ok: false });
    expect(parseEvidenceArgs(['pack'])).toMatchObject({ ok: false, error: expect.stringContaining('--from') });
    expect(parseEvidenceArgs(['pack', '--from', 'o', '--commit', 'not-a-sha'])).toMatchObject({ ok: false });
    expect(parseEvidenceArgs(['pack', '--from', 'o', '--out', 'x.tar'])).toMatchObject({ ok: false });
    expect(parseEvidenceArgs(['pack', '--from=o', '--out=x.zip'])).toMatchObject({ ok: true, options: { from: 'o', out: 'x.zip' } });
    expect((await pack([])).code).toBe(2);
    expect(buildEvidencePack({ scanJson: '{}', files: [], toolVersion: '0.1.0', commit: { sha: SHA, source: 'flag' }, packedAt: new Date() })).toMatchObject({ ok: false });
  });

  it('is reachable as the evidence subcommand', async () => {
    let out = '';
    expect(await run(['evidence', '--help'], { stdout: (c) => { out += c; } })).toBe(0);
    expect(out).toContain('a11ygate evidence pack --from');
    expect(out).toContain(EVIDENCE_DISCLAIMER);
  });
});
