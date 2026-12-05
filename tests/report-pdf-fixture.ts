import { buildScanReport, type ScanReport } from '@/lib/scan/report';
import type { AxeResults } from '@/lib/types';

const ORIGIN = 'https://site.test';
export const COMMIT = '0123456789abcdef0123456789abcdef01234567';
type Violation = AxeResults['violations'][number];
const v = (id: string, impact: Violation['impact'], tags: string[], help: string, targets: string[]): Violation => ({
  id, impact, tags, help, helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${id}`, nodes: targets.map((t) => ({ target: [t], html: `<${t}>` })),
});
const IMAGE_ALT = v('image-alt', 'critical', ['wcag2a', 'wcag111'], 'Images must have alternative text', ['img']);
const CONTRAST = v('color-contrast', 'serious', ['wcag2aa', 'wcag143'], 'Elements must meet minimum color contrast ratio thresholds', ['p.faint', 'a.nav']);
const REGION = v('region', 'moderate', ['best-practice'], 'All page content should be contained by landmarks', ['div', 'section.hero', 'footer']);
const LABEL = v('label', 'critical', ['wcag2a', 'wcag412'], 'Form elements must have labels', ['input#q']);

function page(p: string, violations: Violation[]) {
  const url = `${ORIGIN}${p}`;
  return { url, finalUrl: url, status: 200, scanStatus: 'complete' as const, result: { url, timestamp: '2026-11-14T10:00:00.000Z', testEngine: { version: '4.14.0' }, violations, toolOptions: {}, scanConfig: {}, scanStatus: 'complete' } as AxeResults };
}

/** Fixture: 6 pages, 4 rules, one failed page and one robots-skipped link. */
export function reportPdfFixture(): ScanReport {
  const pages = [
    page('/', [IMAGE_ALT, REGION, CONTRAST]), page('/about', [CONTRAST, REGION]), page('/contact', [REGION, LABEL]),
    page('/shop', [IMAGE_ALT, CONTRAST, REGION]), page('/shop/cart', [LABEL, REGION]), page('/help', []),
  ];
  return buildScanReport({
    crawl: { pages: [...pages, { url: `${ORIGIN}/gone`, finalUrl: `${ORIGIN}/gone`, status: 404, scanStatus: 'failed', error: 'HTTP 404' }], skipped: [{ url: `${ORIGIN}/private/`, reason: 'robots' }] },
    version: '0.2.0', scannedAt: '2026-11-14T10:00:00.000Z', startUrl: `${ORIGIN}/`, failOn: 'serious',
    maxPages: 20, delayMs: 1000, userAgent: 'A11yGate/test', robotsNote: 'robots.txt honoured.',
  });
}
