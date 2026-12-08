import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { AUTOMATED_TESTING_DISCLAIMER } from '../lib/copy';
import { namedDestinationPages } from '../lib/scan/pdf-dests';
import { AXE_TAGS } from '../lib/scan/report';
import { pdfSourceHtml } from '../lib/scan/report-pdf';
import { pdfInfo, rejoinLigatures } from '../tests/pdf-info';
import { COMMIT, reportPdfFixture } from '../tests/report-pdf-fixture';
import { seedProLicense } from '../tests/license-fixture';

const run = promisify(execFile);
const cli = path.resolve(__dirname, '../packages/cli/dist/cli.mjs');

// AC-21 runs after Chromium is installed in CI. The synthetic scan requires no web server.
test.describe('a11ygate report pdf', () => {
  test.describe.configure({ timeout: 60_000 });
  let dir: string;
  let bytes: Buffer;
  let info: Awaited<ReturnType<typeof pdfInfo>>;
  let pages: string[];

  async function printReport(file: string) {
    // A seeded license keeps this independent of enforcementEnabled in config/pricing-tiers.json.
    const env: NodeJS.ProcessEnv = { ...process.env, ...seedProLicense(dir) };
    delete env.FORCE_COLOR;
    const { stdout, stderr } = await run(process.execPath, [cli, 'report', 'pdf', '.', '-o', file, '--commit', COMMIT], {
      cwd: dir,
      env,
      timeout: 45_000,
    });
    expect(stderr).toBe('');
    expect(stdout).toContain(`Wrote ${file}`);
    expect(stdout).toContain(AUTOMATED_TESTING_DISCLAIMER);
  }

  test.beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-pdf-'));
    await writeFile(path.join(dir, 'a11ygate-scan.json'), JSON.stringify(reportPdfFixture(), null, 2));
    await printReport('report.pdf');
    bytes = await readFile(path.join(dir, 'report.pdf'));
    info = await pdfInfo(bytes);
    pages = info.pages.map(rejoinLigatures);
  });

  test.afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test('(a) the disclaimer is on every page, the cover has site, scan date, commit, engines and scope', () => {
    expect(pages.length).toBeGreaterThan(1);
    for (const [i, text] of pages.entries()) {
      expect(text, `page ${i + 1}`).toContain(AUTOMATED_TESTING_DISCLAIMER);
      expect(text, `page ${i + 1}`).toContain(`Page ${i + 1} of ${pages.length}`);
    }
    const cover = pages[0] as string;
    expect(cover).toContain('A11yGate accessibility scan report');
    expect(cover).toMatch(/Site https:\/\/site\.test\//);
    expect(cover).toContain('Scan date 2026-11-14T10:00:00.000Z');
    expect(cover).toContain(`Commit ${COMMIT}`);
    expect(cover).toMatch(/Engines axe-core 4\.14\.0/);
    expect(cover).toContain('Scope 6 pages scanned (at most 20), 1 failed, 1 links skipped; same origin as');
    // pdfjs may split monospaced runs into several items, so compare without spaces.
    expect(cover.replace(/ /g, '')).toContain('sameoriginashttps://site.testVerdict');
    // Cover is its own page; the TOC follows on page 2.
    expect(cover).not.toContain('Executive summary');
    expect(pages[1]).toContain('Contents');
  });

  test('(a) the table of contents page numbers point at the pages where each section starts', () => {
    const toc = pages[1] as string;
    const dests = namedDestinationPages(bytes);
    const headings: Record<string, string> = { summary: 'Executive summary', 'how-to-fix': 'How to fix', limits: 'What automated testing does not cover' };
    for (const [id, heading] of Object.entries(headings)) {
      const n = dests.get(id) as number;
      expect(n, id).toBeGreaterThan(2);
      expect(toc).toMatch(new RegExp(`${heading}[^]*?page ${n}\\b`));
      expect(pages[n - 1], `${id} on page ${n}`).toContain(heading);
    }
    expect(toc).not.toContain('page 0');
  });

  test('(b) page count is in the expected range for the fixture', () => {
    // Cover + TOC + summary/top fixes + by WCAG/page + how-to-fix (4 rules) + limits.
    expect(pages.length).toBeGreaterThanOrEqual(6);
    expect(pages.length).toBeLessThanOrEqual(14);
  });

  test('(d) title and language metadata are set, the PDF is tagged with an outline, text is not rasterised', () => {
    expect(info.info.Title).toBe('A11yGate accessibility scan report — https://site.test/');
    expect(info.info.Language).toBe('en');
    expect(info.markInfo?.Marked).toBe(true);
    expect(bytes.toString('latin1')).toContain('/StructTreeRoot');
    expect(info.outline?.length).toBeGreaterThan(0);
    // Selectable text: every page has extractable text, and no page is a single full-page image.
    expect(bytes.toString('latin1')).not.toMatch(/\/Subtype\s*\/Image/);
  });

  test('is deterministic apart from timestamps', async () => {
    await printReport('again.pdf');
    const again = await readFile(path.join(dir, 'again.pdf'));
    const strip = (b: Buffer) => b.toString('latin1').replace(/\/(CreationDate|ModDate)\s*\([^)]*\)/g, '').replace(/<xmp:[^>]*>[^<]*<\/xmp:[^>]*>/g, '');
    expect(strip(again)).toBe(strip(bytes));
  });

  test('(c) the PDF source HTML scans clean with A11yGate axe (dogfood)', async ({ browser }) => {
    const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
    for (const media of ['screen', 'print'] as const) {
      const context = await browser.newContext({ bypassCSP: true, colorScheme: 'light', serviceWorkers: 'block' });
      try {
        await context.route('**/*', (route) => route.abort());
        const tab = await context.newPage();
        await tab.emulateMedia({ media });
        await tab.setContent(pdfSourceHtml(reportPdfFixture(), { commit: COMMIT }, { tocPages: Object.fromEntries(namedDestinationPages(bytes)) }));
        await tab.addScriptTag({ content: axeSource });
        const result = await tab.evaluate(async (tags) => {
          const axe = (window as unknown as { axe: { run: (ctx: Document, opts: unknown) => Promise<{ violations: { id: string }[] }> } }).axe;
          return axe.run(document, { runOnly: { type: 'tag', values: tags } });
        }, [...AXE_TAGS]);
        expect(result.violations.map((x) => `${media}: ${x.id}`)).toEqual([]);
      } finally {
        await context.close();
      }
    }
  });
});
