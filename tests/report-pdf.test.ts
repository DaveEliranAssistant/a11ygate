import { describe, expect, it } from 'vitest';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { pdfFooterTemplate, pdfSourceHtml, tocEntries } from '@/lib/scan/report-pdf';
import { scanHtmlV2 } from '@/lib/scan/report-html-v2';
import { parseReportPdfArgs, runReportPdf } from '@/packages/cli/src/report-pdf';
import { run } from '@/packages/cli/src/run';
import { COMMIT, reportPdfFixture } from './report-pdf-fixture';

describe('report pdf source and arguments (no browser)', () => {
  it('replaces the v2 header with a cover and TOC, keeps the rest of report v2', () => {
    const r = reportPdfFixture();
    const html = pdfSourceHtml(r, { commit: COMMIT }, { tocPages: { summary: 3 } });
    const v2 = scanHtmlV2(r);
    expect(html).toContain('<header class="cover">');
    expect(html).toContain(`<p class="disclaimer" id="disclaimer">${AUTOMATED_TESTING_DISCLAIMER}</p>`);
    expect(html).toContain(`<dt>Commit</dt><dd><code>${COMMIT}</code></dd>`);
    expect(html).toContain('<span class="num">page 3</span>');
    expect(tocEntries(html)).toEqual([]);
    expect(tocEntries(v2).map((e) => e.id)).toEqual(['summary', 'top-fixes', 'shared-components', 'by-wcag', 'by-page', 'how-to-fix', 'limits']);
    expect(html.slice(html.indexOf('<main>'))).toBe(v2.slice(v2.indexOf('<main>')));
    expect(pdfSourceHtml(r)).toContain('<dt>Commit</dt><dd>not recorded</dd>');
    expect(pdfSourceHtml(r)).not.toMatch(/<script|https?:\/\/(?!site\.test|dequeuniversity\.com|www\.w3\.org)/);
    expect(pdfFooterTemplate()).toContain(AUTOMATED_TESTING_DISCLAIMER);
    expect(pdfFooterTemplate()).toContain('Page <span class="pageNumber"></span> of <span class="totalPages"></span>');
  });

  it('parses arguments', () => {
    expect(parseReportPdfArgs(['out', '-o', 'r.pdf', '--commit', 'ABCDEF1'])).toEqual({ ok: true, options: { input: 'out', out: 'r.pdf', commit: 'abcdef1', help: false, warnings: [] } });
    expect(parseReportPdfArgs(['out'])).toMatchObject({ ok: true, options: { out: 'a11ygate-report.pdf' } });
    expect(parseReportPdfArgs([])).toMatchObject({ ok: false });
    expect(parseReportPdfArgs(['out', '--commit', 'nope'])).toMatchObject({ ok: false, error: expect.stringContaining('--commit') });
    expect(parseReportPdfArgs(['out', '--report-lang', 'de'])).toMatchObject({ ok: false });
    expect(parseReportPdfArgs(['out', '--bogus'])).toMatchObject({ ok: false });
  });

  it('help and errors exit 0 and 2', async () => {
    let out = '';
    expect(await run(['report', 'pdf', '--help'], { stdout: (s: string) => { out += s; } } as never)).toBe(0);
    expect(out).toContain('a11ygate report pdf <scan.json|out-dir>');
    expect(out).toContain(AUTOMATED_TESTING_DISCLAIMER);
    let err = '';
    expect(await runReportPdf(['/no/such/dir'], { stderr: (s) => { err += s; }, gitHead: async () => null })).toBe(2);
    expect(err).toContain('Could not read report');
  });
});
