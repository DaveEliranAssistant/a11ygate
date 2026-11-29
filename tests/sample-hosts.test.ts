// A11Y-R79 (c): host check of the committed sample pack + negative tests of the checker (no Chromium; runs in
// npm test). e2e/samples.spec.ts runs the same checker on a fresh rebuild and on the PDF text.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createZip } from '../lib/evidence/zip';
import {
  canCarryAuthority, evidencePackHostProblems, fileHostProblems, htmlFragmentProblems, isScannedOk, jsonHostProblems, markdownFragmentProblems, readZipEntries, SAMPLE_HOST,
  numericIpProblems, resolvedForeignHost, scannedUrls, textHostProblems, urlTokens, type Entry,
} from './sample-hosts';

const dir = path.join(__dirname, '..', 'docs', 'samples');
const LOCAL = `http://${SAMPLE_HOST}/`;
const PLANTED = 'https://dequeuniversity.com/';

const RULE_HELP_ITEM = '<li><a href="https://dequeuniversity.com/rules/axe/4.14/label?application=playwright">Engine rule help<span class="sr"> for label</span></a></li>';
/** RULE_HELP_ITEM-style markup wrapped in the real report-html-v2 how-to-fix → References list structure. */
const inReferences = (items: string) =>
  `<section id="how-to-fix" aria-labelledby="how-to-fix-h">\n<section id="fix-1">\n<p><strong>References:</strong></p><ul>${items}</ul>\n</section>\n</section>`;
const packEntries = async () => readZipEntries(await readFile(path.join(dir, 'evidence-pack-sample.zip')));
const text = (e: Entry) => Buffer.from(e.data).toString('utf8');
const withEntry = (entries: Entry[], name: string, edit: (s: string) => string): Entry[] => entries.map((e) => {
  if (e.path !== name) return e;
  const next = edit(text(e));
  expect(next, `planting into ${name}`).not.toBe(text(e));
  return { path: e.path, data: Buffer.from(next) };
});

// A11Y-R82 rerun: the parsed check takes ~0.5 s per evidence pack; several packs per test exceed the 5 s default under load.
describe('sample pack host check (A11Y-R79 c)', { timeout: 60_000 }, () => {
  it('the committed evidence pack (every entry, incl. engines/axe.json) has only demo-app scanned URLs', async () => {
    const entries = await packEntries();
    expect(entries.map((e) => e.path)).toContain('engines/axe.json');
    expect(evidencePackHostProblems(entries)).toEqual([]);
    // The axe results' top-level url is extracted for every result.
    const axe = JSON.parse(text(entries.find((e) => e.path === 'engines/axe.json')!));
    expect(axe.length).toBeGreaterThan(0);
    const urls = scannedUrls(entries);
    for (const result of axe) expect(urls).toContain(result.url);
  });

  it('the committed report.html, screenshot-checks.json and README pass', async () => {
    for (const name of ['report.html', 'screenshot-checks.json', 'README.md']) {
      expect(fileHostProblems(name, await readFile(path.join(dir, name))), name).toEqual([]);
    }
  });

  it('FAILS when an axe result url in engines/axe.json is a non-local host (in memory)', async () => {
    const entries = await packEntries();
    const axe = JSON.parse(text(entries.find((e) => e.path === 'engines/axe.json')!));
    axe[0].url = axe[0].url.replace(LOCAL, PLANTED);
    expect(axe[0].url.startsWith(PLANTED)).toBe(true);
    const planted = entries.map((e) => (e.path === 'engines/axe.json' ? { path: e.path, data: Buffer.from(JSON.stringify(axe, null, 2)) } : e));
    const problems = evidencePackHostProblems(planted);
    expect(problems.some((p) => p.includes('engines/axe.json $[0].url: https://dequeuniversity.com/'))).toBe(true);
    expect(problems.some((p) => p.startsWith('scanned URL not on') && p.includes(PLANTED))).toBe(true);
    // Also through the zip bytes, as the e2e check reads it.
    expect(evidencePackHostProblems(createZip(planted))).not.toEqual([]);
  });

  it('FAILS on a textual replace of the first "http://127.0.0.1:4173/" in engines/axe.json', async () => {
    const planted = withEntry(await packEntries(), 'engines/axe.json', (s) => s.replace(`"${LOCAL}`, `"${PLANTED}`));
    expect(evidencePackHostProblems(planted)).not.toEqual([]);
  });

  it('FAILS when the axe result url is missing (no silent skip)', async () => {
    const entries = await packEntries();
    const axe = JSON.parse(text(entries.find((e) => e.path === 'engines/axe.json')!));
    delete axe[0].url;
    const planted = entries.map((e) => (e.path === 'engines/axe.json' ? { path: e.path, data: Buffer.from(JSON.stringify(axe)) } : e));
    expect(evidencePackHostProblems(planted)).toContain('missing scanned URL at engines/axe.json[0].url');
    expect(evidencePackHostProblems(entries.filter((e) => e.path !== 'engines/axe.json'))).toContain('evidence pack has no engines/axe.json');
  });

  it('FAILS on a non-local URL in a non-reference field of other sample files', async () => {
    const entries = await packEntries();
    const scan = withEntry(entries, 'scan/a11ygate-scan.json', (s) => s.replace(`"pageUrl": "${LOCAL}`, `"pageUrl": "${PLANTED}`));
    expect(evidencePackHostProblems(scan)).not.toEqual([]);
    const manifest = withEntry(entries, 'manifest.json', (s) => s.replace(`"url": "${LOCAL}`, `"url": "${PLANTED}`));
    expect(evidencePackHostProblems(manifest)).not.toEqual([]);
    const html = withEntry(entries, 'report.html', (s) => s.replace(`<code>${LOCAL}`, `<code>${PLANTED}`));
    expect(evidencePackHostProblems(html)).not.toEqual([]);
    const checks = await readFile(path.join(dir, 'screenshot-checks.json'), 'utf8');
    const sidecar = JSON.parse(checks);
    sidecar.page = 'https://www.w3.org/';
    expect(fileHostProblems('screenshot-checks.json', JSON.stringify(sidecar))).toHaveLength(1);
    // A generic `url` key is a scanned URL, never a reference link.
    expect(jsonHostProblems({ url: PLANTED })).toEqual(['$.url: https://dequeuniversity.com/']);
    expect(jsonHostProblems({ results: [{ url: LOCAL, wcagUrl: 'https://www.w3.org/WAI/x' }] })).toHaveLength(1);
  });

  // Review 3 (2026-11-27): protocol-relative URLs and loopback aliases that new URL() normalises to 127.0.0.1.
  it('FAILS on a protocol-relative //example.com/ planted as the scanned site in report.html', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    for (const planted of [
      html.replace(`Start URL: <code>${LOCAL}`, 'Start URL: <code>//example.com/'),
      html.replace(`<code>${LOCAL}products.html`, '<code>//example.com/products.html'),
      html.replace('</body>', '<img src="//example.com/x.png" alt=""></body>'),
      html.replace('</body>', '<img srcset="/a.png 1x, //example.com/b.png 2x" alt=""></body>'),
      html.replace('</body>', '<form action="\\\\example.com/x"></form></body>'),
      html.replace('</body>', '<div style="background:url(//example.com/bg.png)"></div></body>'),
      html.replace('</body>', '<a href="https:example.com/x">x</a></body>'),
      html.replace('</body>', '<a href="&#47;&#47;example.com/x">x</a></body>'),
      html.replace('</body>', '<script>const u = "https:\\/\\/example.com/";</script></body>'),
      html.replace('</body>', '<p>Scanned site: www.example.com</p></body>'),
      html.replace('</body>', '<p>Scanned site: example.com/checkout</p></body>'),
    ]) {
      expect(planted).not.toBe(html);
      expect(fileHostProblems('report.html', planted), planted.slice(-120)).not.toEqual([]);
    }
    // Same through the evidence pack's copy of report.html.
    const entries = withEntry(await packEntries(), 'report.html', (s) => s.replace(`Start URL: <code>${LOCAL}`, 'Start URL: <code>//example.com/'));
    expect(evidencePackHostProblems(entries).some((p) => p.includes('report.html') && p.includes('//example.com/'))).toBe(true);
  });

  it('FAILS when the axe result url in engines/axe.json is http://127.1:4173/ (or another loopback alias)', async () => {
    const entries = await packEntries();
    for (const alias of [
      'http://127.1:4173/', 'http://0x7f.0.0.1:4173/', 'http://2130706433:4173/', 'http://0177.0.0.1:4173/',
      'http://localhost:4173/', 'http://[::1]:4173/', 'http://user@127.0.0.1:4173/', 'http://127.0.0.1:4173@example.com/',
      'HTTP://127.0.0.1:4173/', 'http:\\\\127.0.0.1:4173/', 'http:/127.0.0.1:4173/', '//127.0.0.1:4173/', 'http://127.0.0.1.:4173/',
    ]) {
      const axe = JSON.parse(text(entries.find((e) => e.path === 'engines/axe.json')!));
      axe[0].url = axe[0].url.replace(LOCAL, alias);
      expect(axe[0].url.startsWith(alias), alias).toBe(true);
      const planted = entries.map((e) => (e.path === 'engines/axe.json' ? { path: e.path, data: Buffer.from(JSON.stringify(axe, null, 2)) } : e));
      const problems = evidencePackHostProblems(createZip(planted));
      expect(problems.some((p) => p.includes('engines/axe.json $[0].url')), alias).toBe(true);
      expect(problems.some((p) => p.startsWith('scanned URL not on') && p.includes(alias)), alias).toBe(true);
    }
  }, 30_000);

  it('isScannedOk checks the literal raw string before URL normalisation', () => {
    expect(isScannedOk(LOCAL)).toBe(true);
    expect(isScannedOk(`${LOCAL}checkout.html?x=1#y`)).toBe(true);
    expect(isScannedOk('http://127.0.0.1:4173')).toBe(true);
    for (const bad of ['http://127.1:4173/', 'http://0x7f000001:4173/', 'http://127.0.0.1:4174/', 'http://127.0.0.1/', 'https://127.0.0.1:4173/', 'http://127.0.0.1:4173\\@example.com/']) {
      expect(isScannedOk(bad), bad).toBe(false);
    }
  });

  it('the stored PDF text expectations pass the text check', async () => {
    const fixtures = path.join(__dirname, '..', 'e2e', 'fixtures', 'samples');
    for (const name of ['prospect-summary.pdf.txt', 'pilot-results.pdf.txt', 'quote-sample.pdf.txt']) {
      const stored = await readFile(path.join(fixtures, name), 'utf8');
      expect(textHostProblems(stored), name).toEqual([]);
      expect(textHostProblems(stored.replace(LOCAL, '//example.com/') + '\nSite: //example.com/'), name).not.toEqual([]);
    }
  });

  it('reference fields pass only with their reference hosts', () => {
    expect(jsonHostProblems({ url: LOCAL, helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/label?application=playwright' })).toEqual([]);
    expect(jsonHostProblems({ $schema: 'https://json.schemastore.org/sarif-2.1.0.json', runs: [{ tool: { driver: { informationUri: 'https://a11ygate.vercel.app', rules: [{ helpUri: 'https://dequeuniversity.com/x' }] } } }] })).toEqual([]);
    expect(jsonHostProblems({ helpUrl: 'https://example.com/help' })).toHaveLength(1);
    expect(jsonHostProblems({ helpUrl: LOCAL })).toHaveLength(1);
    expect(jsonHostProblems({ userAgent: 'Mozilla/5.0 A11yGate (+https://a11ygate.vercel.app)' })).toEqual([]);
    expect(jsonHostProblems({ startUrl: 'https://127.0.0.1:4173/' })).toHaveLength(1);
    expect(jsonHostProblems({ startUrl: 'http://localhost:4173/' })).not.toEqual([]);
  });

  it('text samples allow reference hosts only in link context', () => {
    // Fix round 2026-11-28: a reference link passes only in the exact generator markup (rule-help list item), not
    // as any href to a reference host.
    // Fix round 2026-11-28 rerun (judge 1): only inside the generator's reference SECTION (how-to-fix References list,
    // Markdown finding line), so the bare item / a bare "[rule guidance]" link no longer pass on their own.
    // A11Y-R82: same assertions on the PARSED structure: HTML snippets through parse5 (htmlFragmentProblems), Markdown
    // snippets split by headings (markdownFragmentProblems), plain text (PDF text) through textHostProblems.
    expect(htmlFragmentProblems(RULE_HELP_ITEM)).toHaveLength(1);
    expect(htmlFragmentProblems(inReferences(RULE_HELP_ITEM))).toEqual([]);
    expect(htmlFragmentProblems('<a href="https://dequeuniversity.com/rules/axe/4.14/label">x</a>')).toHaveLength(1);
    expect(htmlFragmentProblems(inReferences('<li><a href="https://dequeuniversity.com/rules/axe/4.14/label">x</a></li>'))).not.toEqual([]);
    expect(markdownFragmentProblems(`Site: ${LOCAL} [rule guidance](https://dequeuniversity.com/rules/axe/4.14/label?application=playwright)`)).toHaveLength(2);
    expect(textHostProblems(`Site: ${LOCAL} [rule guidance](https://dequeuniversity.com/rules/axe/4.14/label?application=playwright)`)).toHaveLength(1);
    expect(markdownFragmentProblems(`\n## Findings by severity\n\n- [new] **label** (critical) on \`${LOCAL}\` — \`#email\` — x — [rule guidance](https://dequeuniversity.com/rules/axe/4.14/label?application=playwright)\n`)).toEqual([]);
    expect(textHostProblems(`Site: ${LOCAL} [rule guidance](https://www.w3.org/WAI/x)`)).toHaveLength(1);
    expect(textHostProblems('Site: https://example.com/')).toHaveLength(1);
    expect(textHostProblems('- https://dequeuniversity.com/ (scanned page)')).toHaveLength(1);
    expect(textHostProblems('"url": "https://dequeuniversity.com/"')).toHaveLength(1);
    expect(textHostProblems('"pageUrl": "https://www.w3.org/"')).toHaveLength(1);
    expect(textHostProblems('http://localhost:3000/')).not.toEqual([]);
  });

  // Fix round 2026-11-28 (Codex review 27.11 #2): bracketed IPv6 / other IP literals, and reference-by-context only.
  const IPV6_TARGETS = ['http://[2001:db8::1]/', '//[2001:db8::1]/', 'http://[2001:db8::1]:4173/', 'https://[::ffff:7f00:1]/', 'http://[::ffff:127.0.0.1]:4173/', 'http://[::1]:4173/'];
  const OTHER_IP_TARGETS = ['//example.com/', 'http://127.1:4173/', 'http://2130706433:4173/', 'http://0x7f.0.0.1:4173/', 'http://0x7f000001:4173/', 'http://0177.0.0.1:4173/', 'http://%31%32%37.0.0.1:4173/', 'http://127.0.0.1:4173@evil.example/'];

  it('FAILS on a bracketed IPv6 (or other non-literal IP) Start URL in report.html and in the evidence ZIP copy', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const entries = await packEntries();
    for (const target of [...IPV6_TARGETS, ...OTHER_IP_TARGETS]) {
      const planted = html.replace(`Start URL: <code>${LOCAL}`, `Start URL: <code>${target}`);
      expect(planted, target).not.toBe(html);
      const problems = fileHostProblems('report.html', planted);
      expect(problems.some((p) => p.includes(target.replace(/\/$/, ''))), `${target}: ${problems.join(' | ')}`).toBe(true);
      const zipped = withEntry(entries, 'report.html', (s) => s.replace(`Start URL: <code>${LOCAL}`, `Start URL: <code>${target}`));
      expect(evidencePackHostProblems(createZip(zipped)).some((p) => p.includes('report.html')), target).toBe(true);
    }
  }, 30_000);

  it('FAILS on a bracketed IPv6 (or other non-literal IP) startUrl in the screenshot metadata JSON', async () => {
    const sidecar = JSON.parse(await readFile(path.join(dir, 'screenshot-checks.json'), 'utf8'));
    expect(fileHostProblems('screenshot-checks.json', JSON.stringify({ ...sidecar, startUrl: LOCAL }))).toEqual([]);
    for (const target of [...IPV6_TARGETS, ...OTHER_IP_TARGETS]) {
      const problems = fileHostProblems('screenshot-checks.json', JSON.stringify({ ...sidecar, startUrl: target }));
      expect(problems.some((p) => p.includes('$.startUrl')), `${target}: ${problems.join(' | ')}`).toBe(true);
      expect(isScannedOk(target), target).toBe(false);
    }
    // In scanned fields of the evidence pack too (strict extraction).
    const entries = await packEntries();
    const scan = JSON.parse(text(entries.find((e) => e.path === 'scan/a11ygate-scan.json')!));
    scan.startUrl = 'http://[2001:db8::1]/';
    const planted = entries.map((e) => (e.path === 'scan/a11ygate-scan.json' ? { path: e.path, data: Buffer.from(JSON.stringify(scan)) } : e));
    expect(evidencePackHostProblems(planted)).toContain('scanned URL not on 127.0.0.1:4173: http://[2001:db8::1]/');
  });

  it('urlTokens captures bracketed authorities (no silent skip)', () => {
    for (const target of IPV6_TARGETS) {
      const tokens = urlTokens(`Start URL: <code>${target}</code>`);
      expect(tokens.map((t) => t.host), target).toEqual([target.replace(/^(?:https?:)?\/\//, '').replace(/\/$/, '')]);
    }
    expect(textHostProblems('Site: [2001:db8::1]:4173/')).not.toEqual([]);
  });

  it('FAILS when the report Start URL is a link to a reference host ("scanned site") — host alone is not a reference', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const startUrl = `Start URL: <code>${LOCAL}</code>`;
    expect(html).toContain(startUrl);
    for (const link of [
      '<a href="https://dequeuniversity.com/">scanned site</a>',
      '<a href="https://www.w3.org/">scanned site</a>',
      '<a href="https://a11ygate.vercel.app/">scanned site</a>',
      '<a href="https://dequeuniversity.com/rules/axe/4.14/label?application=playwright">scanned site</a>',
    ]) {
      const planted = html.replace(startUrl, `Start URL: ${link}`);
      expect(fileHostProblems('report.html', planted).length, link).toBeGreaterThan(0);
      const zipped = withEntry(await packEntries(), 'report.html', (s) => s.replace(startUrl, `Start URL: ${link}`));
      expect(evidencePackHostProblems(createZip(zipped)).some((p) => p.includes('report.html')), link).toBe(true);
    }
    // Same in the scan HTML / Markdown copies inside the pack.
    const md = withEntry(await packEntries(), 'scan/a11ygate-scan.md', (s) => s.replace(`\`${LOCAL}\``, '[scanned site](https://dequeuniversity.com/)'));
    expect(evidencePackHostProblems(md).some((p) => p.includes('scan/a11ygate-scan.md'))).toBe(true);
  }, 30_000);

  it('FAILS when a JSON scanned field (url / startUrl / pageUrl) is a reference host', () => {
    for (const key of ['url', 'startUrl', 'pageUrl', 'target', 'finalUrl', 'origin']) {
      for (const host of ['https://dequeuniversity.com/', 'https://www.w3.org/', 'https://a11ygate.vercel.app/', 'https://json.schemastore.org/']) {
        expect(jsonHostProblems({ [key]: host }), `${key}=${host}`).toEqual([`$.${key}: ${host}`]);
      }
    }
    expect(jsonHostProblems({ manifest: { scope: { startUrl: 'https://www.w3.org/' } } })).toHaveLength(1);
  });

  it('positive control: the real reference contexts still pass', async () => {
    const entries = await packEntries();
    const axe = JSON.parse(text(entries.find((e) => e.path === 'engines/axe.json')!));
    const helpUrl: string = axe.flatMap((r: { findings?: { helpUrl?: string }[] }) => r.findings ?? []).find((f: { helpUrl?: string }) => f.helpUrl)!.helpUrl!;
    expect(helpUrl).toMatch(/^https:\/\/dequeuniversity\.com\/rules\/axe\//);
    expect(jsonHostProblems({ url: LOCAL, helpUrl })).toEqual([]);
    const sarif = JSON.parse(text(entries.find((e) => e.path === 'scan/a11ygate-scan.sarif')!));
    expect(sarif.$schema).toBeTruthy();
    expect(jsonHostProblems({ $schema: sarif.$schema, informationUri: sarif.runs[0].tool.driver.informationUri, helpUri: sarif.runs[0].tool.driver.rules[0].helpUri })).toEqual([]);
    expect(jsonHostProblems({ userAgent: 'Mozilla/5.0 (compatible; A11yGate/0.2.0; +https://a11ygate.vercel.app) read-only accessibility scan' })).toEqual([]);
    // The UA string is a reference only in its known field (JSON userAgent); no text sample carries it, so in text it
    // is not a reference context any more (rerun after judge 1).
    expect(textHostProblems('UA: Mozilla/5.0 (compatible; A11yGate/0.2.0; +https://a11ygate.vercel.app) read-only accessibility scan')).toHaveLength(1);
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    expect(html).toMatch(/<a href="https:\/\/dequeuniversity\.com\/rules\/axe\/[^"]+">Engine rule help<span class="sr"> for /);
    expect(html).toContain('<li><a href="https://www.w3.org/WAI/WCAG22/Understanding/');
    expect(fileHostProblems('report.html', html)).toEqual([]);
    for (const name of ['scan/a11ygate-scan.md', 'scan/a11ygate-scan.junit.xml', 'scan/a11ygate-scan.html']) {
      const entry = entries.find((e) => e.path === name)!;
      expect(text(entry), name).toMatch(/dequeuniversity\.com/);
      expect(fileHostProblems(name, entry.data), name).toEqual([]);
    }
  });

  // Fix round 2026-11-28, rerun after Codex judge 1: positive structural check of scanned fields, and reference markup
  // only inside the reference section.
  const SCHEMELESS = ['127.1:4173/', '0177.0.0.1:4173/', '2130706433:4173/', '0x7f.1:4173/', '127.0.0.1:4173/', ''];
  const START = `Start URL: <code>${LOCAL}</code>`;

  it('FAILS on a scheme-less numeric Start URL in report.html and in the evidence ZIP report', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    expect(html).toContain(START);
    const entries = await packEntries();
    for (const target of SCHEMELESS) {
      const planted = html.replace(START, `Start URL: <code>${target}</code>`);
      const problems = fileHostProblems('report.html', planted);
      expect(problems.some((p) => p.includes('Start URL is not')), `${target}: ${problems.join(' | ')}`).toBe(true);
      // The evidence pack's report.html lists the Start URL in its scope <ul>; the scan HTML has the report-v2 header.
      for (const name of ['report.html', 'scan/a11ygate-scan.html']) {
        const zipped = withEntry(entries, name, (s) => s.replace(`Start URL: <code>${LOCAL}</code>`, `Start URL: <code>${target}</code>`));
        const zp = evidencePackHostProblems(createZip(zipped));
        expect(zp.some((p) => p.includes(`${name}: Start URL is not`)), `${name} ${target}: ${zp.join(' | ')}`).toBe(true);
      }
    }
  }, 30_000);

  it('FAILS on a scheme-less numeric startUrl in the screenshot metadata JSON (and in any JSON string)', async () => {
    const sidecar = JSON.parse(await readFile(path.join(dir, 'screenshot-checks.json'), 'utf8'));
    for (const target of SCHEMELESS) {
      const problems = fileHostProblems('screenshot-checks.json', JSON.stringify({ ...sidecar, startUrl: target }));
      expect(problems, target).toContain(`screenshot-checks.json $.startUrl: ${target}`);
    }
    // Under a non-scanned key the generic token check still sees scheme-less numeric hosts.
    for (const target of ['127.1:4173/', '0177.0.0.1:4173/', '2130706433:4173/', '0x7f.1:4173/']) {
      expect(jsonHostProblems({ note: `scanned ${target}` }), target).not.toEqual([]);
      expect(textHostProblems(`Site: ${target}`), target).not.toEqual([]);
    }
    // Times, ratios and EN 301 549 clauses are not hosts.
    expect(textHostProblems('2026-11-26T09:00:00.000Z, 4.5:1 text, EN 301 549 9.4.1.2, 12:54 IST')).toEqual([]);
  });

  it('FAILS when a missing / empty / non-literal scanned field is in JSON or a field is missing in HTML', async () => {
    for (const key of ['url', 'startUrl', 'pageUrl', 'finalUrl', 'origin']) {
      expect(jsonHostProblems({ [key]: '' }), key).toEqual([`$.${key}: `]);
      expect(jsonHostProblems({ [key]: 'see report' }), key).toHaveLength(1);
    }
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    expect(fileHostProblems('report.html', html.replace(START, ''))).toContain('report.html: no Start URL field found');
  });

  it('FAILS when the real rule-help markup is moved out of the References section (Start URL, header, title)', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const item = html.match(/<li><a href="https:\/\/dequeuniversity\.com\/rules\/axe\/[^"]+">Engine rule help<span class="sr"> for [a-z-]+<\/span><\/a><\/li>/)![0];
    const w3c = html.match(/<li><a href="https:\/\/www\.w3\.org\/WAI\/[^"]+">W3C Understanding [^<]+<\/a><\/li>/)![0];
    const entries = await packEntries();
    for (const moved of [item, w3c, `<ul>${item}</ul>`, `<p><strong>References:</strong></p><ul>${item}</ul>`]) {
      const planted = html.replace(START, `Start URL: ${moved}`);
      expect(planted).not.toBe(html);
      const problems = fileHostProblems('report.html', planted);
      expect(problems.some((p) => p.includes('Start URL is not')), moved).toBe(true);
      expect(problems.some((p) => /dequeuniversity|w3\.org/.test(p) && !p.includes('Start URL is not')), `${moved}: ${problems.join(' | ')}`).toBe(true);
      // Inside the evidence ZIP: the report-v2 scan HTML (has a References section) and the evidence report.html.
      for (const name of ['scan/a11ygate-scan.html', 'report.html']) {
        const zipped = withEntry(entries, name, (s) => s.replace(`Start URL: <code>${LOCAL}</code>`, `Start URL: ${moved}`));
        const zp = evidencePackHostProblems(createZip(zipped)).filter((p) => p.includes(`${name}:`));
        expect(zp.some((p) => /dequeuniversity|w3\.org/.test(p) && !p.includes('Start URL is not')), `${name} ${moved}`).toBe(true);
      }
    }
    // Elsewhere outside the section: header, summary, an extra fake how-to-fix section.
    for (const planted of [
      html.replace('<h1>A11yGate accessibility scan report</h1>', `<h1>A11yGate accessibility scan report</h1><ul>${item}</ul>`),
      html.replace('<section id="by-page"', `<ul>${item}</ul><section id="by-page"`),
      html.replace('<header>', `<header>${inReferences(item)}`),
    ]) {
      expect(planted).not.toBe(html);
      expect(fileHostProblems('report.html', planted), planted.slice(0, 0)).not.toEqual([]);
    }
    // Non-reference markup inside the References list fails too (no "any href" inside the section).
    expect(fileHostProblems('report.html', html.replace('<p><strong>References:</strong></p><ul>', '<p><strong>References:</strong></p><ul><li><a href="https://dequeuniversity.com/">scanned site</a></li>'))).not.toEqual([]);
  }, 30_000);

  it('Markdown / JUnit reference links pass only in their sections', async () => {
    const entries = await packEntries();
    const MD = 'scan/a11ygate-scan.md';
    const md = text(entries.find((e) => e.path === MD)!);
    const guidance = md.match(/\[rule guidance\]\(https:\/\/dequeuniversity\.com\/[^)]+\)/)![0];
    expect(fileHostProblems(MD, md)).toEqual([]);
    expect(fileHostProblems(MD, md.replace('**Verdict:', `${guidance} **Verdict:`))).not.toEqual([]);
    // A complete finding line (with its guidance link) above the first "## Findings by" heading is outside the section.
    const findingLine = md.match(/^- \[[a-z]+\] \*\*[a-z-]+\*\* .*\[rule guidance\]\(.*\)$/m)![0];
    expect(fileHostProblems(MD, md.replace('**Verdict:', `${findingLine}\n\n**Verdict:`))).not.toEqual([]);
    expect(fileHostProblems('a11ygate-scan.md', md.replace(/^(# A11yGate site scan — ).*$/m, '$1127.1:4173/'))).not.toEqual([]);
    const JU = 'scan/a11ygate-scan.junit.xml';
    const junit = text(entries.find((e) => e.path === JU)!);
    const line = junit.match(/\n {2}guidance: https:\/\/dequeuniversity\.com\/[^<\n]+/)![0];
    expect(fileHostProblems(JU, junit)).toEqual([]);
    expect(fileHostProblems(JU, junit.replace('</properties>', `</properties>${line}`)).some((p) => p.includes('dequeuniversity.com'))).toBe(true);
    expect(fileHostProblems('x.junit.xml', junit.replace(/classname="http:\/\/127\.0\.0\.1:4173\//, 'classname="127.1:4173/'))).not.toEqual([]);
  });

  // A11Y-R82 (owner-approved 2026-11-28): structural check. One negative test per bypass class found by the reviews.
  const PACK = 'evidence-pack-sample.zip!/';
  const failsIn = (problems: string[], name: string, needle: string) => problems.some((p) => p.startsWith(`${PACK}${name}`) && p.includes(needle));
  const BAD_HOSTS = ['//example.com/', '127.1', 'http://127.1:4173/', '0177.0.0.1', 'http://0177.0.0.1:4173/', '2130706433', 'http://2130706433:4173/',
    '127.1:4173/', 'http://[2001:db8::1]:4173/', 'http://[::ffff:127.0.0.1]:4173/', 'http://[::ffff:7f00:1]:4173/', 'https://www.w3.org/'];

  it('R82: FAILS on //host, 127.1, 0177.0.0.1, 2130706433, IPv6 (incl. IPv4-mapped) in an HTML Pages cell (evidence report)', async () => {
    const entries = await packEntries();
    const cell = `<tr><td><code>${LOCAL}products.html</code></td>`;
    for (const bad of BAD_HOSTS) {
      const planted = withEntry(entries, 'report.html', (s) => s.replace(cell, `<tr><td><code>${bad}</code></td>`));
      expect(failsIn(evidencePackHostProblems(planted), 'report.html', 'Pages cell is not'), bad).toBe(true);
    }
    // The cell must be exactly one <code>: a link or extra markup in it fails too.
    const link = withEntry(entries, 'report.html', (s) => s.replace(cell, `<tr><td><a href="${LOCAL}">x</a></td>`));
    expect(failsIn(evidencePackHostProblems(link), 'report.html', 'Pages cell is not')).toBe(true);
  }, 30_000);

  it('R82: FAILS on the same values in a findings-by-page heading (report.html and the pack scan HTML)', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const heading = `<h3><code>${LOCAL}checkout.html</code> (2)</h3>`;
    expect(html).toContain(heading);
    const entries = await packEntries();
    for (const bad of BAD_HOSTS) {
      const planted = html.replace(heading, `<h3><code>${bad}</code> (2)</h3>`);
      expect(fileHostProblems('report.html', planted).some((p) => p.includes('page heading is not')), bad).toBe(true);
      const zipped = withEntry(entries, 'scan/a11ygate-scan.html', (s) => s.replace(heading, `<h3><code>${bad}</code> (2)</h3>`));
      expect(failsIn(evidencePackHostProblems(zipped), 'scan/a11ygate-scan.html', 'page heading is not'), bad).toBe(true);
    }
    // Removing every page heading is a missing required field.
    expect(fileHostProblems('report.html', html.replace(/<section id="by-page"[\s\S]*?<\/section>\n<section id="how-to-fix"/, '<section id="how-to-fix"'))).toContain('report.html: expected 1 by-page section, found 0');
  }, 30_000);

  it('R82: FAILS on a missing Origin (evidence report.html, report.md, manifest.json, scan JSON)', async () => {
    const entries = await packEntries();
    const html = withEntry(entries, 'report.html', (s) => s.replace(`<li>Origin: <code>http://${SAMPLE_HOST}</code></li>\n`, ''));
    expect(evidencePackHostProblems(html)).toContain(`${PACK}report.html: no Origin field found`);
    const md = withEntry(entries, 'report.md', (s) => s.replace(`- Origin: \`http://${SAMPLE_HOST}\`\n`, ''));
    expect(evidencePackHostProblems(md)).toContain(`${PACK}report.md: no Origin field found`);
    for (const name of ['manifest.json', 'scan/a11ygate-scan.json']) {
      const planted = withEntry(entries, name, (s) => {
        const j = JSON.parse(s);
        if (name === 'manifest.json') delete j.scope.origin;
        else delete j.origin;
        return JSON.stringify(j);
      });
      expect(evidencePackHostProblems(planted).some((p) => p.startsWith(`${PACK}${name}`) && p.includes('origin: missing scanned field')), name).toBe(true);
    }
    // And a missing Start URL in report.md / JUnit startUrl property.
    expect(evidencePackHostProblems(withEntry(entries, 'report.md', (s) => s.replace(/^- Start URL: .*\n/m, '')))).toContain(`${PACK}report.md: no Start URL field found`);
    expect(evidencePackHostProblems(withEntry(entries, 'scan/a11ygate-scan.junit.xml', (s) => s.replace(/ *<property name="startUrl"[^>]*\/>\n/, '')))).toContain(`${PACK}scan/a11ygate-scan.junit.xml: expected 1 startUrl property field, found 0`);
  }, 30_000);

  it('R82: FAILS on startUrl null / array / number and on target "2130706433:9" (JSON)', async () => {
    const sidecar = JSON.parse(await readFile(path.join(dir, 'screenshot-checks.json'), 'utf8'));
    for (const v of [null, [LOCAL], 4173, { url: LOCAL }]) {
      expect(fileHostProblems('screenshot-checks.json', JSON.stringify({ ...sidecar, startUrl: v })), JSON.stringify(v)).toEqual([`screenshot-checks.json $.startUrl: <non-string ${JSON.stringify(v)}>`]);
      expect(jsonHostProblems({ startUrl: v }), JSON.stringify(v)).toHaveLength(1);
    }
    const entries = await packEntries();
    for (const v of [null, [LOCAL]]) {
      const scan = withEntry(entries, 'scan/a11ygate-scan.json', (s) => JSON.stringify({ ...JSON.parse(s), startUrl: v }));
      expect(failsIn(evidencePackHostProblems(scan), 'scan/a11ygate-scan.json', '$.startUrl: <non-string'), JSON.stringify(v)).toBe(true);
      const manifest = withEntry(entries, 'manifest.json', (s) => { const j = JSON.parse(s); j.scope.startUrl = v; return JSON.stringify(j); });
      expect(failsIn(evidencePackHostProblems(manifest), 'manifest.json', '$.scope.startUrl: <non-string'), JSON.stringify(v)).toBe(true);
    }
    // axe `target` is a selector list (not a scanned field); an IP-like host in it fails anywhere.
    for (const target of ['2130706433:9', '127.1:9', '//example.com', 'http://[::ffff:127.0.0.1]/', '0x7f000001:80']) {
      const planted = withEntry(entries, 'engines/axe.json', (s) => {
        const axe = JSON.parse(s);
        axe[0].native.violations[0].nodes[0].target = [target];
        return JSON.stringify(axe);
      });
      expect(failsIn(evidencePackHostProblems(planted), 'engines/axe.json', '$[0].native.violations[0].nodes[0].target[0]'), target).toBe(true);
      expect(jsonHostProblems({ target }), target).not.toEqual([]);
    }
  }, 30_000);

  it('R82: FAILS when an allowed reference host is used as the Start URL (HTML, Markdown, JUnit, JSON)', async () => {
    const help = 'https://dequeuniversity.com/rules/axe/4.14/label?application=playwright';
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const entries = await packEntries();
    for (const ref of ['https://www.w3.org/', help, 'https://a11ygate.vercel.app/', 'https://json.schemastore.org/sarif-2.1.0.json']) {
      expect(fileHostProblems('report.html', html.replace(START, `Start URL: <code>${ref}</code>`)).some((p) => p.includes('Start URL is not')), ref).toBe(true);
      const md = withEntry(entries, 'report.md', (s) => s.replace(`- Start URL: \`${LOCAL}\``, `- Start URL: \`${ref}\``));
      expect(failsIn(evidencePackHostProblems(md), 'report.md', 'Start URL is not'), ref).toBe(true);
      const ju = withEntry(entries, 'scan/a11ygate-scan.junit.xml', (s) => s.replace(`name="startUrl" value="${LOCAL}"`, `name="startUrl" value="${ref}"`));
      expect(failsIn(evidencePackHostProblems(ju), 'scan/a11ygate-scan.junit.xml', 'startUrl property is not'), ref).toBe(true);
      const sarif = withEntry(entries, 'scan/a11ygate-scan.sarif', (s) => { const j = JSON.parse(s); j.runs[0].properties.startUrl = ref; return JSON.stringify(j); });
      expect(failsIn(evidencePackHostProblems(sarif), 'scan/a11ygate-scan.sarif', `$.runs[0].properties.startUrl: ${ref}`), ref).toBe(true);
    }
  }, 30_000);

  it('R82: reference exceptions outside their section FAIL (Markdown below the findings, JUnit outside <testcase>)', async () => {
    const entries = await packEntries();
    const md = text(entries.find((e) => e.path === 'scan/a11ygate-scan.md')!);
    const findingLine = md.match(/^- \[[a-z]+\] \*\*[a-z-]+\*\* .*\[rule guidance\]\(.*\)$/m)![0];
    // Copied under an unrelated heading AFTER the findings sections ("## Scope and boundaries").
    const moved = md.replace('## Scope and boundaries\n\n', `## Scope and boundaries\n\n${findingLine}\n`);
    expect(moved).not.toBe(md);
    expect(fileHostProblems('scan/a11ygate-scan.md', moved).some((p) => p.includes('"## Scope and boundaries"') && p.includes('dequeuniversity.com'))).toBe(true);
    // Under a new "### " heading that is not inside "## Findings by".
    expect(fileHostProblems('scan/a11ygate-scan.md', `${md}\n## Notes\n\n### Findings by page\n\n${findingLine}\n`).some((p) => p.includes('dequeuniversity.com'))).toBe(true);
    // In report.md (no findings section at all).
    expect(failsIn(evidencePackHostProblems(withEntry(entries, 'report.md', (s) => s.replace('## Automated result\n', `## Automated result\n\n${findingLine}\n`))), 'report.md', 'dequeuniversity.com')).toBe(true);
    const junit = text(entries.find((e) => e.path === 'scan/a11ygate-scan.junit.xml')!);
    const failure = junit.match(/<failure[\s\S]*?<\/failure>/)![0];
    // <failure> moved into <properties>; under <testsuite>; guidance line not the last line of the failure body.
    for (const planted of [
      junit.replace('</properties>', `${failure}</properties>`),
      junit.replace('</testsuite>', `${failure}</testsuite>`),
      junit.replace('</failure>', '\nmore</failure>'),
    ]) {
      expect(planted).not.toBe(junit);
      expect(fileHostProblems('scan/a11ygate-scan.junit.xml', planted).some((p) => p.includes('dequeuniversity.com')), planted.slice(-200)).toBe(true);
    }
    // Malformed XML fails closed.
    expect(fileHostProblems('scan/a11ygate-scan.junit.xml', junit.replace('</testsuite>', ''))[0]).toMatch(/not well-formed XML/);
  });

  it('R82: FAILS on a planted non-local URL anywhere inside engines/axe.json in the evidence pack', async () => {
    const entries = await packEntries();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped axe results JSON
    const plants: [string, (axe: any) => void][] = [
      ['$[0].native.violations[0].nodes[0].html', (axe) => { axe[0].native.violations[0].nodes[0].html = '<img src="https://evil.example/x.png">'; }],
      ['$[0].native.violations[0].helpUrl', (axe) => { axe[0].native.violations[0].helpUrl = 'https://evil.example/help'; }],
      ['$[0].native.violations[0].description', (axe) => { axe[0].native.violations[0].description = 'see https://dequeuniversity.com/rules/axe/4.14/label?application=playwright'; }],
      ['$[0].native.testEnvironment.userAgent', (axe) => { axe[0].native.testEnvironment.userAgent = 'Mozilla/5.0 (+https://evil.example)'; }],
      ['$[0].native.url', (axe) => { axe[0].native.url = '//example.com/'; }],
      ['$[0].findings[0].url', (axe) => { axe[0].findings[0].url = 'http://2130706433:4173/'; }],
      ['$[0].native.extra', (axe) => { axe[0].native.extra = 'http://127.0.0.1:4173/'; }], // a scanned URL outside the field list
    ];
    for (const [where, plant] of plants) {
      const planted = withEntry(entries, 'engines/axe.json', (s) => { const axe = JSON.parse(s); plant(axe); return JSON.stringify(axe); });
      const problems = evidencePackHostProblems(createZip(planted));
      expect(failsIn(problems, 'engines/axe.json', where), `${where}: ${problems.join(' | ')}`).toBe(true);
    }
  }, 30_000);

  it('R82: protocol-relative //host and IP literals FAIL in every file type outside the exact scanned field', async () => {
    const entries = await packEntries();
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    for (const bad of ['//example.com/x', 'http://[2001:db8::1]/', '[::ffff:127.0.0.1]', '127.1:4173/', '0177.0.0.1:4173', '2130706433:4173']) {
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><p>See ${bad}</p>`)), bad).not.toEqual([]);
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><!-- ${bad} -->`)), bad).not.toEqual([]);
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer data-x="${bad}">`)), bad).not.toEqual([]);
      expect(failsIn(evidencePackHostProblems(withEntry(entries, 'report.md', (s) => s.replace('## Automated result\n', `## Automated result\n\nSee ${bad}\n`))), 'report.md', bad.replace(/\/$/, '')), bad).toBe(true);
      expect(failsIn(evidencePackHostProblems(withEntry(entries, 'manifest.json', (s) => JSON.stringify({ ...JSON.parse(s), note: bad }))), 'manifest.json', '$.note'), bad).toBe(true);
    }
    // A reference link inside how-to-fix but outside a References list, and a second References-like list elsewhere.
    expect(fileHostProblems('report.html', html.replace('<p>Buttons must have discernible text</p>', `<p><a href="https://dequeuniversity.com/rules/axe/4.14/button-name?application=playwright">help</a></p>`))).not.toEqual([]);
    // The only how-to-fix section moved out of <main> (into <header>) is not a reference element any more.
    const section = html.match(/<section id="how-to-fix"[\s\S]*?<\/section>\n<\/section>\n(?=<section id="limits")/)![0];
    const movedOut = html.replace(section, '').replace('<header>', `<header>${section}`);
    expect(movedOut).not.toBe(html);
    expect(fileHostProblems('report.html', movedOut).some((p) => p.includes('dequeuniversity.com'))).toBe(true);
    // PNG screenshots are out of scope (rule c): the checker refuses them instead of pretending to check them.
    expect(fileHostProblems('screenshot-trend.png', Buffer.from('x'))[0]).toMatch(/out of scope/);
  }, 30_000);
});

// A11Y-R82 rerun (Codex judge 1 of 2026-11-29): each finding's CLASS, each with negative tests that fail when the guard
// is removed (mutation table in the PR body).
describe('sample pack host check, A11Y-R82 rerun', () => {
  const PACK = 'evidence-pack-sample.zip!/';
  const failsIn = (problems: string[], name: string, needle: string) => problems.some((p) => p.startsWith(`${PACK}${name}`) && p.includes(needle));
  const HELP = 'https://dequeuniversity.com/rules/axe/4.14/label?application=playwright';
  const json = (entries: Entry[], name: string, edit: (j: any) => void) => // eslint-disable-line @typescript-eslint/no-explicit-any -- untyped sample JSON
    withEntry(entries, name, (s) => { const j = JSON.parse(s); edit(j); return JSON.stringify(j); });

  // Values a browser resolves to a host (WHATWG URL parser) although no "scheme://host" or "//host" is spelled out.
  const RESOLVING = ['///evil.zip/', '////evil.zip/', '\\\\evil.zip/', '/\\evil.zip/', '\\/evil.zip/', 'HtTp:evil.zip', 'https:evil.zip', 'HTTPS:/evil.zip', 'ht\ttp://evil.zip/', 'h\nttps://evil.zip/', ' ///evil.zip/', 'file://evil.zip/x'];

  it('finding 1: values that a URL parser resolves to another host are URLs (resolvedForeignHost)', () => {
    for (const v of RESOLVING) expect(resolvedForeignHost(v), JSON.stringify(v)).toBe('evil.zip');
    // Positive controls: relative paths, fragments, selectors, the SARIF artifact path, labels with a colon.
    for (const v of ['/about.html', '#by-page', 'li:nth-child(2)', 'a11ygate-pages/127.0.0.1-4173/about.html', 'Note: x', 'mailto:', 'products.html']) {
      expect(resolvedForeignHost(v), v).toBeUndefined();
    }
    // The speed pre-filter never hides a host: random values over the URL-relevant alphabet that the parser resolves to a
    // host of their own always pass canCarryAuthority (deterministic LCG, 20000 samples).
    const alphabet = ['/', '\\', ':', 'h', 't', 'p', 's', 'f', 'i', 'l', 'e', '.', 'x', '\t', '\n', ' ', '\u0000', '@', '?', '#', '1', 'H', 'T', 'P'];
    let seed = 82;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let i = 0; i < 20000; i++) {
      const v = Array.from({ length: 1 + rnd(9) }, () => alphabet[rnd(alphabet.length)]).join('') + 'evil.zip/';
      if (resolvedForeignHost(v) !== undefined) expect(canCarryAuthority(v), JSON.stringify(v)).toBe(true);
    }
    for (const v of RESOLVING) expect(canCarryAuthority(v), JSON.stringify(v)).toBe(true);
    // A value naming its OWN host resolves to it even when that host is the demo app (sentinel base, not the demo host).
    for (const v of [`http://${SAMPLE_HOST}/x`, `///${SAMPLE_HOST}/`, `\\\\${SAMPLE_HOST}/`, `/\\${SAMPLE_HOST}/`, `HtTp:${SAMPLE_HOST}/`]) {
      expect(resolvedForeignHost(v), v).toBe(SAMPLE_HOST);
    }
  });

  it('finding 1: ///evil.zip/ and every resolving variant FAIL in HTML attributes, text, Markdown, JSON, JUnit and PDF text', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const entries = await packEntries();
    const enc = (v: string) => v.replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/"/g, '&quot;');
    for (const v of RESOLVING) {
      for (const markup of [`<a href="${enc(v)}">x</a>`, `<img alt="" src="${enc(v)}">`, `<img alt="" srcset="a.png 1x, ${enc(v)} 2x">`, `<form action="${enc(v)}"></form>`]) {
        expect(fileHostProblems('report.html', html.replace('<footer>', `<footer>${markup}`)), markup).not.toEqual([]);
      }
      // Entity-encoded slashes after parse5 decoding.
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><a href="${enc(v).replace(/\//g, '&#47;')}">x</a>`)), v).not.toEqual([]);
      expect(failsIn(evidencePackHostProblems(json(entries, 'manifest.json', (j) => { j.note = v; })), 'manifest.json', '$.note'), v).toBe(true);
      expect(failsIn(evidencePackHostProblems(withEntry(entries, 'scan/a11ygate-scan.junit.xml', (s) => s.replace('<testsuite ', `<testsuite x-link="${enc(v)}" `))), 'scan/a11ygate-scan.junit.xml', 'x-link'), v).toBe(true);
    }
    for (const v of ['///evil.zip/', '\\\\evil.zip/', '/\\evil.zip/', 'HtTp:evil.zip']) {
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><p>See ${v} now</p>`)), v).not.toEqual([]);
      expect(failsIn(evidencePackHostProblems(withEntry(entries, 'report.md', (s) => s.replace('## Automated result\n', `## Automated result\n\nSee [x](${v}) and ${v}\n`))), 'report.md', 'evil.zip'), v).toBe(true);
      expect(textHostProblems(`Page text ${v}`), v).not.toEqual([]);
    }
    // One step further: the demo host itself, spelled with its OWN authority outside a scanned field, is a URL too.
    for (const v of [`///${SAMPLE_HOST}/`, `\\\\${SAMPLE_HOST}/`, `/\\${SAMPLE_HOST}/`, `HtTp:${SAMPLE_HOST}/`, `ht&#9;tp://${SAMPLE_HOST}/`]) {
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><a href="${v}">x</a>`)), v).not.toEqual([]);
    }
    // In the reference link itself (inside the real References list) a resolving value is not a rule-help URL.
    expect(fileHostProblems('report.html', html.replace(/href="https:\/\/dequeuniversity\.com\/rules\/axe\/[^"]+"/, 'href="///evil.zip/"')).some((p) => p.includes('evil.zip'))).toBe(true);
  }, 60_000);

  it('finding 2: 127.1, 0177.0.0.1, 2130706433 and other numeric IP forms FAIL in text, attributes, comments, JSON, Markdown, JUnit and PDF text', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const entries = await packEntries();
    const IPS = ['127.1', '0177.0.0.1', '2130706433', '127.0.1', '127.0.0.2', '017700000001', '0x7f000001', '0x7f.1', '::ffff:7f00:1', '::ffff:127.0.0.1', '3232235777', '10.0.0.1/admin'];
    for (const ip of IPS) {
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><p>${ip}</p>`)), `text ${ip}`).not.toEqual([]);
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><p data-host="${ip}">x</p>`)), `attr ${ip}`).not.toEqual([]);
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><!--${ip}-->`)), `comment ${ip}`).not.toEqual([]);
      expect(failsIn(evidencePackHostProblems(json(entries, 'manifest.json', (j) => { j.note = ip; })), 'manifest.json', '$.note'), `json ${ip}`).toBe(true);
      expect(failsIn(evidencePackHostProblems(withEntry(entries, 'report.md', (s) => s.replace('## Automated result\n', `## Automated result\n\n${ip}\n`))), 'report.md', ip.replace(/\/admin$/, '')), `md ${ip}`).toBe(true);
      expect(failsIn(evidencePackHostProblems(withEntry(entries, 'scan/a11ygate-scan.junit.xml', (s) => s.replace('name="tool" value="A11yGate"', `name="tool" value="${ip}"`))), 'scan/a11ygate-scan.junit.xml', ip.replace(/\/admin$/, '')), `junit ${ip}`).toBe(true);
      expect(textHostProblems(ip), `pdf text ${ip}`).not.toEqual([]);
    }
    // Loopback (127.0.0.0/8) spellings fail inside running text too; host-like integers with a port / after @ / before /.
    for (const t of ['see 127.1 here', 'host 2130706433 here', 'call 0177.0.0.1 now', 'user@3232235777', 'at //3232235777', '3232235777/x', '3232235777:8080', 'admin@10.0.0.1']) {
      expect(numericIpProblems(t), t).not.toEqual([]);
      expect(fileHostProblems('report.html', html.replace('<footer>', `<footer><p>${t}</p>`)), t).not.toEqual([]);
    }
    // The documented rule keeps counts, clauses, times, ratios and timestamps passing.
    for (const t of ['EN 301 549 9.1.4.3 and 9.4.1.2', 'WCAG 1.4.11', 'contrast 4.5:1 and 3:1', '09:00 / 12:54', 'SOURCE_DATE_EPOCH=1795651200', '11681 ms', 'z-index:2147483647', '2026-11-26T09:00:00.000Z', '127.0.0.1', 'axe 4.14.0', 'version 0.2.0', 'count 3232235777 items']) {
      expect(numericIpProblems(t), t).toEqual([]);
    }
    // 2147483647 is exempt only as the CSS z-index sentinel.
    expect(numericIpProblems('2147483647')).toEqual(['2147483647']);
  }, 60_000);

  it('finding 3: required fields must be present at their EXACT locations (JSON per element, JUnit per testcase, HTML header)', async () => {
    const entries = await packEntries();
    const scan = 'scan/a11ygate-scan.json';
    const cases: [string, Entry[], string][] = [
      [scan, json(entries, scan, (j) => { delete j.pages[1].url; }), '$.pages[1].url: missing scanned field'],
      [scan, json(entries, scan, (j) => { for (const p of j.pages) delete p.url; }), '$.pages[0].url: missing scanned field'],
      [scan, json(entries, scan, (j) => { delete j.pages[2].finalUrl; }), '$.pages[2].finalUrl: missing scanned field'],
      [scan, json(entries, scan, (j) => { delete j.findings[0].pageUrl; }), '$.findings[0].pageUrl: missing scanned field'],
      [scan, json(entries, scan, (j) => { delete j.results[0].url; }), '$.results[0].url: missing scanned field'],
      [scan, json(entries, scan, (j) => { j.pages.splice(1, 1); }), '$.pages: expected $.counts.pagesScanned (4) entries, found 3'],
      [scan, json(entries, scan, (j) => { j.pages = []; }), 'expected a non-empty array for $.pages[].url'],
      [scan, json(entries, scan, (j) => { delete j.pages; }), '$.pages: missing scanned field'],
      [scan, json(entries, scan, (j) => { j.findings.pop(); }), '$.findings: expected $.counts.findings (5) entries, found 4'],
      ['manifest.json', json(entries, 'manifest.json', (j) => { delete j.scope.pages[0].url; }), '$.scope.pages[0].url: missing scanned field'],
      ['manifest.json', json(entries, 'manifest.json', (j) => { j.scope.pages.pop(); }), '$.scope.pages: expected $.scope.pagesScanned (4) entries, found 3'],
      ['engines/axe.json', json(entries, 'engines/axe.json', (j) => { delete j[0].native.url; }), '$[0].native.url: missing scanned field'],
      ['engines/axe.json', json(entries, 'engines/axe.json', (j) => { delete j[2].findings[1].url; }), '$[2].findings[1].url: missing scanned field'],
      ['scan/a11ygate-scan.sarif', json(entries, 'scan/a11ygate-scan.sarif', (j) => { delete j.runs[0].results[0].properties.pageUrl; }), '$.runs[0].results[0].properties.pageUrl: missing scanned field'],
    ];
    const junit = 'scan/a11ygate-scan.junit.xml';
    cases.push(
      [junit, withEntry(entries, junit, (s) => s.replace('<testcase classname="http://127.0.0.1:4173/about.html" ', '<testcase ')), 'has no classname field'],
      [junit, withEntry(entries, junit, (s) => s.replace(/ *<testcase classname="http:\/\/127\.0\.0\.1:4173\/about\.html"[^>]*\/>\n/, '')), 'testsuite tests="5" does not match 4 testcases'],
      [junit, withEntry(entries, junit, (s) => s.replace(/( *<testcase classname="http:\/\/127\.0\.0\.1:4173\/about\.html"[^>]*\/>\n)([\s\S]*?)<\/testsuite>/, '$2<properties>$1</properties></testsuite>')), 'testcase is not at its location'],
      [junit, withEntry(entries, junit, (s) => s.replace(/^- http:\/\/127\.0\.0\.1:4173\/checkout\.html — /m, '* ')), 'failure has no "- URL — …" page line field'],
    );
    // HTML: Start URL moved from the header to the footer (pack scan HTML); evidence Start URL moved below the table.
    const v2 = 'scan/a11ygate-scan.html';
    const startP = `<p>Start URL: <code>http://${SAMPLE_HOST}/</code></p>\n`;
    cases.push(
      [v2, withEntry(entries, v2, (s) => s.replace(startP, '').replace('<footer>', `<footer>${startP}`)), 'Start URL field is not at its location'],
      [v2, withEntry(entries, v2, (s) => s.replace('<footer>', `<footer>${startP}`)), 'expected 1 Start URL field, found 2'],
      ['report.html', withEntry(entries, 'report.html', (s) => s.replace(`<li>Start URL: <code>http://${SAMPLE_HOST}/</code></li>\n`, '').replace('<h2>Automated result</h2>', `<ul><li>Start URL: <code>http://${SAMPLE_HOST}/</code></li></ul><h2>Automated result</h2>`)), 'Start URL field is not at its location'],
      ['report.html', withEntry(entries, 'report.html', (s) => s.replace(`<li>Origin: <code>http://${SAMPLE_HOST}</code></li>\n`, '').replace('</main>', `<ul><li>Origin: <code>http://${SAMPLE_HOST}</code></li></ul></main>`)), 'Origin field is not at its location'],
      ['report.md', withEntry(entries, 'report.md', (s) => s.replace(/^(- Origin: .*\n)/m, '$1$1')), 'expected 1 Origin field, found 2'],
    );
    for (const [name, planted, needle] of cases) {
      const problems = evidencePackHostProblems(planted);
      expect(failsIn(problems, name, needle), `${name} ${needle}: ${problems.join(' | ')}`).toBe(true);
    }
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const startInHeader = `<p>Start URL: <code>http://${SAMPLE_HOST}/</code></p>\n`;
    expect(fileHostProblems('report.html', html.replace(startInHeader, '').replace('<footer>', `<footer>${startInHeader}`))).toContain('report.html: Start URL field is not at its location (body > header > p)');
    // by-page section moved out of <main>.
    const byPage = html.match(/<section id="by-page"[\s\S]*?\n<\/section>\n(?=<section id="how-to-fix")/)![0];
    expect(fileHostProblems('report.html', html.replace(byPage, '').replace('</header>', `${byPage}</header>`))).toContain('report.html: by-page section is not at its location (main > section#by-page)');
  }, 60_000);

  it('finding 4: JSON paths are key arrays: a literal dotted key never inherits a nested reference / scanned exception', async () => {
    const entries = await packEntries();
    const plants: [string, (j: any) => void, string][] = [ // eslint-disable-line @typescript-eslint/no-explicit-any -- untyped sample JSON
      ['engines/axe.json', (j) => { j[0]['native.violations[].helpUrl'] = HELP; }, 'dequeuniversity.com'],
      ['engines/axe.json', (j) => { j[0]['native.testEnvironment.userAgent'] = 'Mozilla/5.0 (compatible; A11yGate/0.2.0; +https://a11ygate.vercel.app)'; }, 'a11ygate.vercel.app'],
      ['engines/axe.json', (j) => { j[0]['native.url'] = `http://${SAMPLE_HOST}/`; }, '127.0.0.1:4173'],
      ['engines/axe.json', (j) => { j[0]['native.url'] = j[0].native.url; delete j[0].native.url; }, '$[0].native.url: missing scanned field'],
      ['scan/a11ygate-scan.json', (j) => { j['findings[].helpUrl'] = HELP; }, 'dequeuniversity.com'],
      ['scan/a11ygate-scan.json', (j) => { j['options.userAgent'] = 'Mozilla/5.0 (compatible; A11yGate/0.2.0; +https://a11ygate.vercel.app)'; }, 'a11ygate.vercel.app'],
      ['scan/a11ygate-scan.sarif', (j) => { j.runs[0]['tool.driver.informationUri'] = 'https://a11ygate.vercel.app'; }, 'a11ygate.vercel.app'],
      ['manifest.json', (j) => { j['scope.startUrl'] = `http://${SAMPLE_HOST}/`; }, '127.0.0.1:4173'],
    ];
    for (const [name, plant, needle] of plants) {
      const problems = evidencePackHostProblems(json(entries, name, plant));
      expect(failsIn(problems, name, needle), `${name} ${needle}: ${problems.join(' | ')}`).toBe(true);
    }
    // A literal "[]" key is a key, not an array marker.
    expect(jsonHostProblems({ startUrl: LOCAL, origin: LOCAL.slice(0, -1), '[]': { helpUrl: HELP } }, 'scan').some((p) => p.includes('dequeuniversity.com'))).toBe(true);
  }, 60_000);

  it('finding 5: Markdown code fences / indented code / HTML blocks do not open sections; URLs inside them follow the normal rules', async () => {
    const entries = await packEntries();
    const md = text(entries.find((e) => e.path === 'scan/a11ygate-scan.md')!);
    const finding = md.match(/^- \[[a-z]+\] \*\*[a-z-]+\*\* .*\[rule guidance\]\(.*\)$/m)![0];
    const blocks = [
      `\`\`\`\n## Findings by page\n\n${finding}\n\`\`\``,
      `~~~~md\n## Findings by page\n\n${finding}\n~~~~`,
      `<div>\n## Findings by page\n${finding}\n</div>`,
      `<!--\n## Findings by page\n\n${finding}\n-->`,
      `<details>\n## Findings by page\n${finding}`,
      `    ## Findings by page\n    ${finding}`,
    ];
    for (const b of blocks) {
      // In report.md (no findings section) and appended to the scan Markdown under "## Scope and boundaries".
      expect(failsIn(evidencePackHostProblems(withEntry(entries, 'report.md', (s) => s.replace('## Automated result\n', `## Automated result\n\n${b}\n\n`))), 'report.md', 'dequeuniversity.com'), b).toBe(true);
      expect(fileHostProblems('scan/a11ygate-scan.md', `${md}\n${b}\n`).some((p) => p.includes('dequeuniversity.com')), b).toBe(true);
    }
    // A finding line inside a fence directly under the REAL findings heading is code, not a reference.
    const fenced = md.replace('## Findings by WCAG criterion\n\n', `## Findings by WCAG criterion\n\n\`\`\`\n${finding}\n\`\`\`\n\n`);
    expect(fenced).not.toBe(md);
    expect(fileHostProblems('scan/a11ygate-scan.md', fenced).some((p) => p.includes('code/HTML block line') && p.includes('dequeuniversity.com'))).toBe(true);
    // URLs inside a code block follow the normal rules.
    expect(fileHostProblems('scan/a11ygate-scan.md', `${md}\n\`\`\`\nhttps://evil.example/\n\`\`\`\n`).some((p) => p.includes('evil.example'))).toBe(true);
    // The real fence-free sample still passes.
    expect(fileHostProblems('scan/a11ygate-scan.md', md)).toEqual([]);
  }, 60_000);

  it('finding 5: JUnit processing instructions, DOCTYPE ids, comments, CDATA and every attribute are walked; HTML DOCTYPE ids too', async () => {
    const entries = await packEntries();
    const junit = text(entries.find((e) => e.path === 'scan/a11ygate-scan.junit.xml')!);
    const decl = '<?xml version="1.0" encoding="UTF-8"?>\n';
    expect(junit.startsWith(decl)).toBe(true);
    const plants = [
      junit.replace(decl, `${decl}<?xml-stylesheet type="text/xsl" href="https://evil.example/junit.xsl"?>\n`),
      junit.replace(decl, `${decl}<?xml-stylesheet type="text/xsl" href="///evil.zip/junit.xsl"?>\n`),
      junit.replace(decl, `${decl}<?xml-stylesheet type="text/xsl" href="${HELP}"?>\n`), // a reference host outside a reference
      junit.replace(decl, `${decl}<!DOCTYPE testsuite SYSTEM "https://evil.example/junit.dtd">\n`),
      junit.replace(decl, `${decl}<!DOCTYPE testsuite PUBLIC "-//X//DTD//EN" "//evil.example/junit.dtd">\n`),
      junit.replace('</properties>', '</properties><?a11ygate see https://evil.example/?>'),
      junit.replace('</testsuite>', '<!-- https://evil.example/ --></testsuite>'),
      junit.replace('</failure>', `<!--\n  guidance: ${HELP}--></failure>`),
      junit.replace('</failure>', `<![CDATA[\n  guidance: ${HELP}]]></failure>`),
      junit.replace('<testsuite ', '<testsuite xmlns:x="https://evil.example/ns" '),
      junit.replace(decl, `${decl}<!DOCTYPE testsuite [<!ENTITY x SYSTEM "https://evil.example/e.xml">]>\n`),
    ];
    for (const planted of plants) {
      expect(planted).not.toBe(junit);
      const problems = fileHostProblems('scan/a11ygate-scan.junit.xml', planted);
      expect(problems.some((p) => /evil\.(example|zip)|dequeuniversity\.com|not well-formed/.test(p)), `${planted.slice(0, 160)}: ${problems.join(' | ')}`).toBe(true);
    }
    expect(fileHostProblems('scan/a11ygate-scan.junit.xml', junit)).toEqual([]);
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    const planted = html.replace(/^<!doctype html>/i, '<!DOCTYPE html SYSTEM "https://evil.example/x.dtd">');
    expect(planted).not.toBe(html);
    expect(fileHostProblems('report.html', planted).some((p) => p.includes('doctype') && p.includes('evil.example'))).toBe(true);
  }, 60_000);
});

describe('Codex judge 2 regressions', () => {
  // Dotted quads fail anywhere except demo-host mentions and EN 301 549 clause values (in labeled text or
  // the scan JSON clause field). Two- and three-part forms fail in prose when their parsed IPv4 value
  // falls in 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12,
  // 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24 or 203.0.113.0/24.
  // Other plain decimal short forms require a host cue: address/host/IP (optional colon or equals), a port
  // with at least two digits, or a preceding @, slash or backslash.
  // Axe rule-help, Mozilla and A11yGate versions and CSS font line heights are exempt from the slash cue.
  it('rejects dotted IPv4 in sample prose and other non-scanned values', async () => {
    const html = await readFile(path.join(dir, 'report.html'), 'utf8');
    for (const [ip, prose] of [
      ['192.168.1.1', 'Remote address 192.168.1.1'],
      ['10.1', 'Remote address 10.1'],
      ['10.1.2', 'Remote address 10.1.2'],
      ['10.1', 'Connect to 10.1 for setup'],
    ]) {
      const problem = `IP literal ${ip} (`;
      for (const markup of [`<p>${prose}</p>`, `<p data-note="${prose}">Note</p>`, `<!-- ${prose} -->`]) {
        const planted = html.replace('<footer>', `<footer>${markup}`);
        expect(planted).not.toBe(html);
        expect(fileHostProblems('report.html', planted).some((p) => p.includes(problem)), markup).toBe(true);
      }
      expect(jsonHostProblems({ note: prose }).some((p) => p.includes(problem))).toBe(true);
      expect(markdownFragmentProblems(prose).some((p) => p.includes(problem))).toBe(true);
      expect(fileHostProblems('scan/a11ygate-scan.junit.xml', `<testsuite><!-- ${prose} --></testsuite>`).some((p) => p.includes(problem))).toBe(true);
      expect(textHostProblems(prose).some((p) => p.includes(problem))).toBe(true);
    }
    expect(numericIpProblems('Remote endpoint 192.168.1.1')).toEqual(['192.168.1.1']);
    expect(numericIpProblems('axe-core 4.14 and 4.10.2')).toEqual([]);
  });

  it('uses the parsed IPv4 range for short forms without a host cue', () => {
    for (const ip of ['10.1', '100.64.1', '100.127.65535', '127.1', '169.254.1', '172.31.1',
      '192.1', '192.0.513', '192.168.1', '198.19.1', '198.51.25601', '203.0.28929']) {
      expect(numericIpProblems(`Connect to ${ip} for setup`), ip).toEqual([ip]);
    }
    for (const version of ['4.14', '100.63.65535', '100.128.0', '169.253.1', '172.32.1',
      '192.0.257', '198.20.1']) {
      expect(numericIpProblems(`Version ${version} is available`), version).toEqual([]);
    }
  });

  it.each(['10.1', '100.64.1'])('rejects bare short IPv4 literal %s in generated axe snippets', async (ip) => {
    const name = 'engines/axe.json';
    const snippet = `<input placeholder="Connect to ${ip} for setup">`;
    const planted = withEntry(await packEntries(), name, (source) => {
      const axe = JSON.parse(source);
      const result = axe[0];
      result.native.violations[0].nodes[0].html = snippet;
      result.findings[0].snippet = snippet;
      result.findings[0].compatibility.html = snippet;
      return JSON.stringify(axe);
    });
    const problems = evidencePackHostProblems(planted);
    for (const field of ['native.violations[0].nodes[0].html', 'findings[0].snippet', 'findings[0].compatibility.html']) {
      expect(problems.some((p) => p.includes(`${name} $[0].${field}: IP literal ${ip} (`)), field).toBe(true);
    }
  });

  // The axe normalizer always preserves the original Finding, whose url comes from the axe result.
  it('requires compatibility.url on each committed axe finding', async () => {
    const name = 'engines/axe.json';
    const entry = (await packEntries()).find((e) => e.path === name)!;
    const axe = JSON.parse(text(entry));
    const i = axe.findIndex((result: { findings: unknown[] }) => result.findings.length > 0);
    expect(axe[i].findings[0].compatibility.url).toMatch(/^http:/);
    delete axe[i].findings[0].compatibility.url;
    expect(fileHostProblems(name, JSON.stringify(axe))).toContain(`${name} $[${i}].findings[0].compatibility.url: missing scanned field`);
  });

  it('rejects guidance inside Markdown CDATA and other delimiter-ended HTML blocks', async () => {
    const name = 'scan/a11ygate-scan.md';
    const md = text((await packEntries()).find((e) => e.path === name)!);
    for (const [open, close] of [
      ['<![CDATA[', ']]>'], ['<?sample', '?>'], ['<!SAMPLE', '>'],
      ['<!--', '-->'], ['<script>', '</script>'], ['<pre>', '</pre>'],
      ['<style>', '</style>'], ['<textarea>', '</textarea>'],
    ]) {
      const planted = md.replace(/(^## Findings by WCAG criterion[\s\S]*?)(?=^## Scope and boundaries)/m, `${open}\n\n$1${close}\n\n`);
      expect(planted).not.toBe(md);
      expect(fileHostProblems(name, planted).some((p) => p.includes('code/HTML block line') && p.includes('dequeuniversity.com')), open).toBe(true);
    }
  });

  it('rejects a JUnit startUrl property moved inside system-out', async () => {
    const name = 'scan/a11ygate-scan.junit.xml';
    const junit = text((await packEntries()).find((e) => e.path === name)!);
    const property = junit.match(/^    <property name="startUrl"[^\n]+\n/m)![0];
    const planted = junit.replace(property, '').replace('</testsuite>', `<system-out><properties>${property}</properties></system-out></testsuite>`);
    expect(fileHostProblems(name, planted)).toEqual(expect.arrayContaining([
      `${name}: property is not at its location (testsuite > properties > property)`,
      `${name}: expected 1 startUrl property field, found 0`,
    ]));
  });

  it('rejects JUnit guidance followed by a comment and more failure content', async () => {
    const name = 'scan/a11ygate-scan.junit.xml';
    const junit = text((await packEntries()).find((e) => e.path === name)!);
    for (const tail of ['<!-- note -->\nMore failure text', '<!-- note -->', '<![CDATA[More failure text]]>']) {
      const planted = junit.replace('</failure>', `${tail}</failure>`);
      expect(planted).not.toBe(junit);
      expect(fileHostProblems(name, planted).some((p) => p.includes('<failure> text') && p.includes('dequeuniversity.com')), tail).toBe(true);
    }
  });
});
