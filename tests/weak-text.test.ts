import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gateFingerprint } from '@/lib/compare';
import { DISCLAIMER, LEGAL_DISCLAIMER } from '@/lib/copy';
import { prSummaryMarkdown, weakTextSection } from '@/lib/export-markdown';
import { diffScans } from '@/lib/diff';
import { accessibleTextFromHtml, collectWeakText, namePassNodes, targetKey, violationTargets, WEAK_TEXT_RULES, weakTextReason } from '@/lib/weak-text';
import { run } from '@/packages/cli/src/run';
import { parseArgs } from '@/packages/cli/src/args';
import { loadEffectiveConfig } from '@/packages/cli/src/effective-config';
import { buildCommentBody } from '@/action/comment.mjs';
import type { Finding } from '@/lib/types';
import { makeFinding } from './helpers';

const FIXTURES = path.join(__dirname, 'fixtures', 'weak-text');
const HEADING = '## Weak accessible text (advisory)';
const env = (vars: Record<string, string> = {}) => vars as NodeJS.ProcessEnv;

describe('weakTextReason (checker)', () => {
  it.each([
    ['image', 'generic'], ['Image', 'generic'], ['icon', 'generic'], ['button', 'generic'], ['link', 'generic'],
    ['Logo', 'generic'], ['  img  ', 'generic'], ['spacer', 'generic'], ['alt text', 'generic'],
    ['click here', 'vague-link'], ['Click here!', 'vague-link'], ['here', 'vague-link'], ['Read more', 'vague-link'],
    ['read more…', 'vague-link'], ['Learn more', 'vague-link'], ['more', 'vague-link'],
    ['TODO', 'placeholder'], ['tbd', 'placeholder'], ['TODO: describe hero', 'placeholder'], ['TODO(a11ygate) confirm', 'placeholder'],
    ['Lorem ipsum dolor sit amet', 'placeholder'], ['untitled', 'placeholder'], ['Untitled-1', 'placeholder'], ['test', 'placeholder'],
    ['asdf', 'placeholder'], ['undefined', 'placeholder'], ['null', 'placeholder'], ['N/A', 'placeholder'],
    ['Insert alt text here', 'placeholder'], ['alt text goes here', 'placeholder'], ['placeholder', 'placeholder'],
    ['img_1234.png', 'file-name'], ['IMG_1234.JPG', 'file-name'], ['hero-banner.webp', 'file-name'], ['DSC01234', 'file-name'],
    ['PXL_20261201_101010', 'file-name'], ['3f2a9c0d4b5e6f7a8b9c', 'file-name'],
    ['...', 'no-letters'], ['!!!', 'no-letters'], ['---', 'no-letters'], ['×', 'no-letters'], ['→', 'no-letters'], ['🔍', 'no-letters'],
  ] as const)('flags %j as %s', (text, kind) => {
    expect(weakTextReason(text)).toBe(kind);
  });

  it.each([
    'Search', 'Add to cart', 'Close', 'Menu', 'Read more about pricing', 'Learn more about our refund policy', 'Home',
    'Submit', 'Next', 'Previous page', 'Name', 'Email address', 'Title', 'Description', 'URL', 'Select', 'Details',
    'Logo of Acme Corp', 'Company logo: Acme', 'Photo of the team at the 2026 offsite', 'Icon set download', 'Todo list',
    'Add todo', 'Test results for March', 'Download report.pdf', 'https://example.com', 'A', 'X', 'Go', '2026',
    'Button mushrooms, 250 g', 'Image gallery of the new kitchen',
    // Non-English text is never flagged for being non-English.
    'חיפוש', 'סגור', 'הוסף לעגלה', 'קרא עוד על המחירים', 'بحث', 'Поиск', '検索', '搜索', 'Ελληνικά', 'Suche', 'Rechercher', 'Buscar',
    // Empty names are axe's job (and alt="" is a legitimate decorative marker).
    '', '   ',
  ])('does not flag %j', (text) => {
    expect(weakTextReason(text)).toBeNull();
  });

  it('flags a name equal to the element tag or role, and alt equal to the image file name', () => {
    expect(weakTextReason('iframe', { tag: 'iframe' })).toBe('element-type');
    expect(weakTextReason('Frame', { tag: 'iframe' })).toBe('element-type');
    expect(weakTextReason('dialog', { role: 'dialog' })).toBe('element-type');
    expect(weakTextReason('combobox', { tag: 'select' })).toBe('element-type');
    expect(weakTextReason('hero-banner', { tag: 'img', src: '/assets/hero-banner.jpg?v=2' })).toBe('file-name');
    expect(weakTextReason('Hero banner', { tag: 'img', src: '/assets/hero-banner.jpg' })).toBeNull();
    expect(weakTextReason('Menu', { tag: 'button' })).toBeNull();
    expect(weakTextReason('A', { tag: 'a' })).toBeNull();
  });

  it('only flags a word that names an element kind on that kind of element (context)', () => {
    // Purpose labels on other kinds of control are not flagged.
    expect(weakTextReason('Photo', { tag: 'button' })).toBeNull();
    expect(weakTextReason('Image', { tag: 'button' })).toBeNull();
    expect(weakTextReason('Link', { tag: 'button' })).toBeNull();
    expect(weakTextReason('Link', { tag: 'span', role: 'button' })).toBeNull();
    expect(weakTextReason('Input', { tag: 'select' })).toBeNull();
    expect(weakTextReason('Button', { tag: 'a' })).toBeNull();
    // The same words on their own kind are flagged.
    expect(weakTextReason('Photo', { tag: 'img' })).toBe('generic');
    expect(weakTextReason('icon', { tag: 'svg', role: 'img' })).toBe('generic');
    expect(weakTextReason('logo', { tag: 'a', kind: 'image' })).toBe('generic');
    expect(weakTextReason('hyperlink', { tag: 'a' })).toBe('generic');
    expect(weakTextReason('btn', { tag: 'input', type: 'submit' })).toBe('generic');
    expect(weakTextReason('photo', { tag: 'input', type: 'image' })).toBe('generic');
    expect(weakTextReason('text field', { tag: 'div', role: 'textbox' })).toBe('generic');
    // Words that are weak on any element.
    expect(weakTextReason('spacer', { tag: 'button' })).toBe('generic');
    expect(weakTextReason('alt text', { tag: 'a' })).toBe('generic');
  });

  it('matches the image file name only for machine-made stems, and phrase patterns as phrases', () => {
    expect(weakTextReason('Café', { tag: 'img', src: '/img/caf%C3%A9.jpg' })).toBeNull();
    expect(weakTextReason('תל אביב', { tag: 'img', src: '/img/%D7%AA%D7%9C%20%D7%90%D7%91%D7%99%D7%91.jpg' })).toBeNull();
    expect(weakTextReason('team', { tag: 'img', src: '/img/team.png' })).toBeNull();
    expect(weakTextReason('team-2026', { tag: 'img', src: '/img/team-2026.png' })).toBe('file-name');
    expect(weakTextReason('team.png', { tag: 'img', src: '/img/team.png' })).toBe('file-name');
    expect(weakTextReason('Lorem Ipsum generator')).toBeNull();
    expect(weakTextReason('About lorem ipsum')).toBeNull();
    expect(weakTextReason('Lorem ipsum')).toBe('placeholder');
    expect(weakTextReason('Lorem ipsum dolor sit amet')).toBe('placeholder');
  });

  it('never reads Object.prototype for tag, role or entity names', () => {
    for (const tag of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(() => weakTextReason('image', { tag, role: tag })).not.toThrow();
      expect(weakTextReason('Add to cart', { tag, role: tag })).toBeNull();
    }
    expect(() => accessibleTextFromHtml('<constructor role="img">image</constructor>')).not.toThrow();
    expect(accessibleTextFromHtml('<a href="/x">&constructor;&toString;</a>')).toMatchObject({ text: '&constructor;&toString;' });
    expect(accessibleTextFromHtml('<a constructor="1" href="/x">Pricing</a>')).toMatchObject({ text: 'Pricing' });
  });

  it('is deterministic and pure', () => {
    const inputs = ['image', 'Search', 'click here', 'חיפוש', '...'];
    expect(inputs.map((t) => weakTextReason(t))).toEqual(inputs.map((t) => weakTextReason(t)));
  });
});

describe('accessibleTextFromHtml (snippet reader)', () => {
  it.each([
    ['<img src="a.png" alt="image">', 'image', 'alt'],
    ['<img src="a.png" aria-label="Team photo" alt="x">', 'Team photo', 'aria-label'],
    ['<a href="/p">click <b>here</b></a>', 'click here', 'text'],
    ['<a href="/p"><img src="i.png" alt="link"></a>', 'link', 'img alt'],
    ['<button><svg aria-hidden="true"><title>icon</title></svg>Add to cart</button>', 'Add to cart', 'text'],
    ['<input type="submit" value="button">', 'button', 'value'],
    ['<input type="image" src="go.png" alt="go.png">', 'go.png', 'alt'],
    ['<svg role="img"><title>graphic</title><path d=""></path></svg>', 'graphic', 'svg title'],
    ['<iframe src="/map" title="iframe"></iframe>', 'iframe', 'title'],
    // Entities are decoded once (no double decoding); NFKC folds the ellipsis character to three dots.
    ['<a href="/x">&amp;hellip;&#8230;</a>', '&hellip;...', 'text'],
    // Round 2: quoted attribute values are values, not attributes (Chromium: "Save document More").
    ['<button><span data-note="aria-hidden=true">Save document</span> More</button>', 'Save document More', 'text'],
    ['<a href="/x"><span data-x=\'<b role="img">\'>Pricing</span> details</a>', 'Pricing details', 'text'],
    // Round 2: role="img" does not take its name from contents (Chromium: "Office floor plan").
    ['<div role="img" title="Office floor plan">icon</div>', 'Office floor plan', 'title'],
    ['<span role="link" tabindex="0">read more</span>', 'read more', 'text'],
    // Round 3: only the SVG's own (direct child) <title> names it; nested and commented titles do not.
    ['<svg id="t" role="img" title="Office floor plan"><g><title>image</title></g></svg>', 'Office floor plan', 'title'],
    ['<svg role="img" title="Office floor plan"><defs><title>icon</title></defs><path d=""/></svg>', 'Office floor plan', 'title'],
    ['<svg role="img" title="Office floor plan"><!-- <title>image</title> --><path d=""></path></svg>', 'Office floor plan', 'title'],
    ['<svg role="img"><g><title>Bar chart</title></g><title>graphic</title></svg>', 'graphic', 'svg title'],
    ['<svg role="img"><!-- old: <title>Quarterly sales</title> --><title>image</title><path d=""/></svg>', 'image', 'svg title'],
  ])('%s → %j', (html, text, source) => {
    expect(accessibleTextFromHtml(html)).toMatchObject({ text, source });
  });

  it.each([
    '<img src="a.png">', '<img src="a.png" alt="">', '<a href="/x" aria-labelledby="t1">here</a>', '<html lang="en">',
    '<a href="/x">this text is cut off because axe trunc', 'not html', '<input type="text">', '<button></button>',
    // Nested names and hidden content a regex cannot resolve (the accessible name would differ).
    '<button>Click here<img aria-label="for pricing"></button>', '<button>More<span hidden> products</span></button>',
    '<a href="/x">Read more<span class="sr-only"> about pricing</span></a>', '<a href="/x">More<span style="display:none">x</span></a>',
    '<button>Click here<span role="img" aria-label="cart">🛒</span></button>', '<button>Click here <input value="x"></button>',
    '<a href="/x">More<span aria-hidden="false">x</span></a>',
    // Round 2: no name from contents for these roles, unbalanced or stray markup, nested graphics and titles.
    '<div role="img">icon</div>', '<span role="img"><b>image</b></span>', '<div role="progressbar">loading</div>',
    '<button role="img">icon</button>', '<a href="/x"><b>here</a>', '<a href="/x">here < there</a>',
    '<button><svg><title>icon</title></svg></button>', '<a href="/x"><span title="Pricing">here</span></a>',
    // Round 3: an SVG with only nested titles has no name in the snippet; several own titles or broken markup is unsure.
    '<svg id="t" role="img"><g><title>image</title></g></svg>', '<svg role="img"><defs><title>icon</title></defs></svg>',
    '<svg role="img"><!-- <title>image</title> --></svg>', '<svg role="img"><title lang="en">image</title><title lang="he">תמונה</title></svg>',
    '<svg role="img"><g><title>image</title></svg>', '<svg role="img"><title><![CDATA[image]]></title></svg>',
    // Form fields: an external <label> may name them, so title/text are not trusted.
    '<input type="text" title="button">', '<select title="Input"><option>Input</option></select>', '<textarea title="test"></textarea>',
  ])('returns null when the name cannot be read: %s', (html) => {
    expect(accessibleTextFromHtml(html)).toBeNull();
  });
});

describe('collectWeakText', () => {
  const f = (over: Partial<Finding> & Pick<Finding, 'fingerprint' | 'ruleId'>) => makeFinding({ url: 'https://shop.test/p', path: '/p', ...over });
  type PlainPass = { ruleId: string; url: string; selector: string; html: string };
  /** Single-frame, light-DOM targets: each selector is its whole axe target (`[selector]`) on both sides. */
  const collect = (input: { reported: Finding[]; fixed: Finding[]; passes: PlainPass[]; fingerprintOf: typeof gateFingerprint }) => collectWeakText({
    ...input,
    passes: input.passes.map((p) => ({ ...p, target: targetKey([p.selector]) })),
    baselineTargets: new Map(input.fixed.map((x) => [`${x.ruleId}\u0000${x.url}\u0000${x.selector}`, new Set([targetKey([x.selector])])])),
  });

  it('checks reported name-rule findings and fixed findings via current passes; ignores other rules', () => {
    const reported = [
      f({ ruleId: 'link-name', selector: 'a.a', fingerprint: 'link-name|a.a|/p', html: '<a href="/x" title="link"></a>' }),
      f({ ruleId: 'color-contrast', selector: '.c', fingerprint: 'color-contrast|.c|/p', html: '<a href="/x">click here</a>' }),
    ];
    const fixed = [
      f({ ruleId: 'image-alt', selector: 'img.hero', fingerprint: gateFingerprint('image-alt', 'img.hero', 'https://shop.test/p'), html: '<img class="hero" src="h.jpg">' }),
      f({ ruleId: 'button-name', selector: '.ok', fingerprint: gateFingerprint('button-name', '.ok', 'https://shop.test/p'), html: '<button class="ok"></button>' }),
      f({ ruleId: 'image-alt', selector: 'img.gone', fingerprint: gateFingerprint('image-alt', 'img.gone', 'https://shop.test/p'), html: '<img class="gone">' }),
    ];
    const passes = [
      { ruleId: 'image-alt', url: 'http://localhost:3000/p', selector: 'img.hero', html: '<img class="hero" src="h.jpg" alt="h.jpg">' },
      { ruleId: 'button-name', url: 'https://shop.test/p', selector: '.ok', html: '<button class="ok">Close</button>' },
    ];
    const warnings = collect({ reported, fixed, passes, fingerprintOf: gateFingerprint });
    expect(warnings.map((w) => [w.scope, w.ruleId, w.selector, w.text, w.kind])).toEqual([
      ['fixed', 'image-alt', 'img.hero', 'h.jpg', 'file-name'],
      ['reported', 'link-name', 'a.a', 'link', 'element-type'],
    ]);
  });

  it('keeps query/hash page states apart, like the gate fingerprint', () => {
    const fixed = [f({ ruleId: 'image-alt', url: 'https://shop.test/p?tab=2', selector: 'img', fingerprint: gateFingerprint('image-alt', 'img', 'https://shop.test/p?tab=2'), html: '<img>' })];
    const other = [{ ruleId: 'image-alt', url: 'https://shop.test/p', selector: 'img', html: '<img alt="image">' }];
    const same = [{ ruleId: 'image-alt', url: 'https://shop.test/p?tab=2', selector: 'img', html: '<img alt="image">' }];
    expect(collect({ reported: [], fixed, passes: other, fingerprintOf: gateFingerprint })).toEqual([]);
    expect(collect({ reported: [], fixed, passes: same, fingerprintOf: gateFingerprint })).toHaveLength(1);
  });

  it('repeated controls: never shows a sibling\'s name for a fixed finding, whatever the pass order (round 3, finding 1)', () => {
    const url = 'https://shop.test/cart';
    const first = '.card:nth-child(1) button';
    const second = '.card:nth-child(2) button';
    // Both positions share one gate fingerprint; that is why fingerprint-only matching was unsafe.
    expect(gateFingerprint('button-name', first, url)).toBe(gateFingerprint('button-name', second, url));
    const fixedAt = (selector: string) => [f({ ruleId: 'button-name', url, path: '/cart', selector, fingerprint: gateFingerprint('button-name', selector, url), html: '<button></button>' })];
    const strong = { ruleId: 'button-name', url, selector: first, html: '<button>Checkout</button>' };
    const weak = { ruleId: 'button-name', url, selector: second, html: '<button>button</button>' };
    for (const passes of [[weak, strong], [strong, weak]]) {
      // The first card was fixed with a real name: no warning, even though a weak sibling passes too.
      expect(collect({ reported: [], fixed: fixedAt(first), passes, fingerprintOf: gateFingerprint })).toEqual([]);
      // The second card was fixed with "button": the warning names that card, not the first one.
      const warnings = collect({ reported: [], fixed: fixedAt(second), passes, fingerprintOf: gateFingerprint });
      expect(warnings.map((w) => [w.selector, w.text])).toEqual([[second, 'button']]);
    }
    // Stored scan evidence keeps only weak names, so the strong pass can be missing: still no attribution.
    expect(collect({ reported: [], fixed: fixedAt(first), passes: [weak], fingerprintOf: gateFingerprint })).toEqual([]);
    // Generated ids are dropped from fingerprints as well; a different id is a different element here.
    const fixedId = [f({ ruleId: 'button-name', url, path: '/cart', selector: '#react-1a2b3c button', fingerprint: gateFingerprint('button-name', '#react-1a2b3c button', url), html: '<button></button>' })];
    expect(collect({ reported: [], fixed: fixedId, passes: [{ ...weak, selector: '#react-9f8e7d button' }], fingerprintOf: gateFingerprint })).toEqual([]);
    // Selectors are compared verbatim: a different combinator or different whitespace is a different selector.
    expect(collect({ reported: [], fixed: fixedAt('.card:nth-child(2)>button'), passes: [weak], fingerprintOf: gateFingerprint })).toHaveLength(0);
    expect(collect({ reported: [], fixed: fixedAt('.list >  .card:nth-child(2) button'), passes: [{ ...weak, selector: '.list > .card:nth-child(2) button' }], fingerprintOf: gateFingerprint })).toHaveLength(0);
    expect(collect({ reported: [], fixed: fixedAt('.list > .card:nth-child(2) button'), passes: [{ ...weak, selector: '.list > .card:nth-child(2) button' }], fingerprintOf: gateFingerprint })).toHaveLength(1);
    // One selector with two different snippets (two documents disagree): ambiguous, so nothing is shown.
    expect(collect({ reported: [], fixed: fixedAt(second), passes: [weak, { ...weak, html: '<button>Remove item</button>' }], fingerprintOf: gateFingerprint })).toEqual([]);
  });

  it('whitespace inside quoted attribute values is significant: no attribution across them (round 4 finding)', () => {
    const url = 'https://shop.test/zones';
    const fixedSel = 'button[data-code="Zone  A"]';
    const weakSel = 'button[data-code="Zone A"]';
    const fixed = [f({ ruleId: 'button-name', url, path: '/zones', selector: fixedSel, fingerprint: gateFingerprint('button-name', fixedSel, url), html: '<button data-code="Zone  A"></button>' })];
    // Only the weak sibling is in the current evidence (scan JSON keeps weak names only).
    const passes = [{ ruleId: 'button-name', url, selector: weakSel, html: '<button data-code="Zone A">button</button>' }];
    expect(collect({ reported: [], fixed, passes, fingerprintOf: gateFingerprint })).toEqual([]);
    // Control: the identical selector is attributed.
    expect(collect({ reported: [], fixed, passes: [{ ...passes[0]!, selector: fixedSel }], fingerprintOf: gateFingerprint }).map((w) => [w.selector, w.text])).toEqual([[fixedSel, 'button']]);
  });

  it('reads name-rule passes leniently from single, array and envelope documents', () => {
    const result = (url: string) => ({ url, violations: [], passes: [
      { id: 'image-alt', nodes: [{ target: ['img.a'], html: '<img alt="x">' }, { target: [['#host', 'img.b']], html: '<img>' }, { target: [], html: '' }, null] },
      { id: 'color-contrast', nodes: [{ target: ['p'], html: '<p>x</p>' }] },
      'junk',
    ] });
    const nodes = namePassNodes([
      { text: JSON.stringify(result('https://a.test/')) },
      { text: '﻿' + JSON.stringify([result('https://b.test/')]) },
      { text: JSON.stringify({ results: [result('https://c.test/')] }) },
      { text: '{not json' },
      { text: JSON.stringify({ url: 'https://d.test/', violations: [], passes: 'nope' }) },
    ]);
    expect(nodes.map((n) => `${n.url} ${n.selector}`)).toEqual([
      'https://a.test/ img.a', 'https://a.test/ #host img.b', 'https://b.test/ img.a', 'https://b.test/ #host img.b',
      'https://c.test/ img.a', 'https://c.test/ #host img.b',
    ]);
    // Odd targets are skipped without coercion (no throw on objects with a null toString).
    const odd = namePassNodes([{ text: JSON.stringify({ url: 'https://e.test/', violations: [], passes: [{ id: 'image-alt', nodes: [
      { target: [[{ toString: null }]], html: '<img alt="image">' }, { target: [{ toString: null }], html: '<img alt="image">' },
      { target: [42], html: '<img alt="image">' }, { target: ['img.ok'], html: '<img alt="image">' },
    ] }] }) }]);
    expect(odd.map((n) => n.selector)).toEqual(['img.ok']);
    expect(WEAK_TEXT_RULES).toContain('image-alt');
    expect(WEAK_TEXT_RULES).not.toContain('color-contrast');
  });
});

describe('markdown section', () => {
  const diff = diffScans([], []);
  const base = { projectName: 'Demo', verdict: 'PASS' as const, threshold: 'serious' as const, diff, generatedAt: '2026-12-13T00:00:00.000Z', reason: 'r' };
  const warning = { scope: 'fixed' as const, ruleId: 'image-alt', url: 'https://shop.test/p', path: '/p', selector: 'img`x', fingerprint: 'fp', text: 'image', source: 'alt', kind: 'generic' as const, why: 'a generic word that names the kind of element, not its content or purpose' };

  it('renders no section (no empty heading) without warnings, and identical output to omitting the field', () => {
    expect(weakTextSection(undefined)).toEqual([]);
    expect(weakTextSection([])).toEqual([]);
    expect(prSummaryMarkdown({ ...base, weakText: [] })).toBe(prSummaryMarkdown(base));
    expect(prSummaryMarkdown(base)).not.toContain('Weak accessible text');
  });

  it('renders the advisory section with page, selector, rule, text and why, keeping the disclaimers', () => {
    const md = prSummaryMarkdown({ ...base, weakText: [warning] });
    expect(md).toContain(HEADING);
    expect(md).toContain('never changes the verdict, exit code or counts');
    expect(md).toContain('- **image-alt** on `https://shop.test/p` — `img\'x` — finding no longer reported; current name (alt) is "image": a generic word');
    expect(md).toContain(DISCLAIMER);
    expect(md).toContain(LEGAL_DISCLAIMER);
    expect(md).not.toMatch(/fake|certif(ied|y) (the )?fix|blocked/i);
    // Only the section is added.
    expect(md.replace(weakTextSection([warning]).join('\n') + '\n', '')).toBe(prSummaryMarkdown(base));
  });

  it('the PR comment body renders with and without warnings', () => {
    const withWarnings = buildCommentBody(prSummaryMarkdown({ ...base, weakText: [warning] }));
    const without = buildCommentBody(prSummaryMarkdown(base));
    expect(withWarnings.startsWith('<!-- a11ygate -->')).toBe(true);
    expect(withWarnings).toContain(HEADING);
    expect(withWarnings).toContain('| New | 0 |');
    expect(without.startsWith('<!-- a11ygate -->')).toBe(true);
    expect(without).not.toContain('Weak accessible text');
    expect(without).toContain('| New | 0 |');
  });
});

describe('CLI gate integration and invariance', () => {
  const dirs: string[] = [];
  afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });
  const now = () => new Date('2026-12-13T09:30:00.000Z');

  async function gate(current: string, extra: string[] = [], opts: { yaml?: string; env?: Record<string, string> } = {}) {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-weak-')); dirs.push(cwd);
    await copyFile(path.join(FIXTURES, 'baseline.json'), path.join(cwd, 'baseline.json'));
    await copyFile(path.join(FIXTURES, current), path.join(cwd, 'current.json'));
    if (opts.yaml !== undefined) await writeFile(path.join(cwd, '.a11ygate.yml'), opts.yaml);
    let stdout = '';
    const code = await run(['--current', 'current.json', '--baseline', 'baseline.json', '--markdown', 'summary.md', '--json', 'result.json', '--out-dir', 'out', '--format', 'sarif,junit,gitlab-codequality', ...extra],
      { cwd, now, env: env(opts.env), stdout: (c) => { stdout += c; }, stderr: () => {} });
    const read = (name: string) => readFile(path.join(cwd, name), 'utf8');
    return { code, stdout, markdown: await read('summary.md'), json: JSON.parse(await read('result.json')), sarif: await read('out/a11ygate.sarif'), junit: await read('out/a11ygate.junit.xml'), codequality: await read('out/a11ygate.gitlab-codequality.json') };
  }

  it('posts the advisory section for weak names on fixed findings and in JSON', async () => {
    const r = await gate('current.json');
    expect(r.code).toBe(0);
    expect(r.json.verdict).toBe('PASS');
    expect(r.markdown).toContain(HEADING);
    expect(r.markdown).toContain('- **image-alt** on `http://127.0.0.1:4173/products` — `img.hero` — finding no longer reported; current name (alt) is "image"');
    expect(r.markdown).toContain('- **link-name** on `http://127.0.0.1:4173/products` — `a.pricing` — finding no longer reported; current name (text) is "click here"');
    expect(r.markdown).not.toContain('Add to cart');
    // stdout carries the summary without the advisory section when --markdown writes it to a file.
    expect(r.stdout).toBe(r.markdown.replace(/## Weak accessible text \(advisory\)\n[\s\S]*?\n\n(?=## Manual evidence)/, ''));
    expect(r.stdout).not.toContain('Weak accessible text');
    expect(r.json.weakText).toMatchObject({ advisory: true, total: 2 });
    expect(r.json.weakText).not.toHaveProperty('omitted');
    expect(r.json.weakText.warnings.map((w: { ruleId: string; kind: string }) => `${w.ruleId}:${w.kind}`)).toEqual(['image-alt:element-type', 'link-name:vague-link']);
  });

  it('exit code, verdict, reason, counts, findings, SARIF, JUnit and Code Quality are identical with and without warnings', async () => {
    const withWarnings = await gate('current.json');
    const variants = [await gate('current.json', ['--no-weak-text-warning']), await gate('current-no-passes.json')];
    for (const r of variants) {
      expect(r.markdown).not.toContain('Weak accessible text');
      expect(r.json).not.toHaveProperty('weakText');
      expect(r.code).toBe(withWarnings.code);
      expect(r.stdout).toBe(withWarnings.stdout);
      const { weakText: _w, ...rest } = withWarnings.json;
      void _w;
      expect(r.json).toEqual(rest);
      expect(r.sarif).toBe(withWarnings.sarif);
      expect(r.junit).toBe(withWarnings.junit);
      expect(r.codequality).toBe(withWarnings.codequality);
      expect(withWarnings.markdown.replace(/## Weak accessible text \(advisory\)\n[\s\S]*?\n\n(?=## Manual evidence)/, '')).toBe(r.markdown);
    }
    expect(withWarnings.json.counts).toEqual({ new: 0, fixed: 3, stillOpen: 1 });
    expect(withWarnings.json.verdict).toBe('PASS');
  });

  it('does not change a failing gate either: exit 1 / FAIL with and without warnings', async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-weak-')); dirs.push(cwd);
    await copyFile(path.join(FIXTURES, 'baseline.json'), path.join(cwd, 'baseline.json'));
    const regressed = JSON.parse(await readFile(path.join(FIXTURES, 'current.json'), 'utf8'));
    regressed[0].violations[0].nodes.push({ target: ['.sale'], html: '<span class="sale">-20%</span>' });
    await writeFile(path.join(cwd, 'current.json'), JSON.stringify(regressed));
    const runOnce = async (extra: string[]) => {
      let out = '';
      const code = await run(['--current', 'current.json', '--baseline', 'baseline.json', '--json', '-', ...extra], { cwd, now, env: env(), stdout: (c) => { out += c; }, stderr: () => {} });
      return { code, json: JSON.parse(out) };
    };
    const on = await runOnce([]);
    const off = await runOnce(['--no-weak-text-warning']);
    expect(on.json.weakText.warnings).toHaveLength(2);
    expect(on.code).toBe(1);
    expect(off.code).toBe(1);
    expect(on.json.verdict).toBe('FAIL');
    const { weakText: _w, ...rest } = on.json;
    void _w;
    expect(off.json).toEqual(rest);
    expect(on.json.counts).toEqual({ new: 1, fixed: 3, stillOpen: 1 });
  });

  it('can be disabled from .a11ygate.yml and the flag only (no environment variable)', async () => {
    expect((await gate('current.json', [], { yaml: 'noWeakTextWarning: true\n' })).markdown).not.toContain('Weak accessible text');
    // There is deliberately no environment variable for this switch.
    expect((await gate('current.json', [], { env: { A11YGATE_NO_WEAK_TEXT_WARNING: 'true' } })).markdown).toContain(HEADING);
    expect(loadEffectiveConfig('ci', [], { repoConfig: null, env: env({ A11YGATE_NO_WEAK_TEXT_WARNING: 'true' }) }).sources.noWeakTextWarning).toBe('default');
    expect((await gate('current.json', [], { yaml: 'noWeakTextWarning: false\n' })).markdown).toContain(HEADING);
    const config = loadEffectiveConfig('ci', ['--current', 'c.json'], { repoConfig: 'noWeakTextWarning: true\n', env: {} });
    expect(config.sources.noWeakTextWarning).toBe('.a11ygate.yml');
    expect(parseArgs(config.argv)).toMatchObject({ ok: true, options: { noWeakTextWarning: true } });
    expect(() => loadEffectiveConfig('ci', ['--no-weak-text-warning=true'], { repoConfig: null, env: {} })).toThrow('takes no value');
    expect(loadEffectiveConfig('scan', [], { repoConfig: 'url: https://site.test/\nnoWeakTextWarning: true\n', env: {} }).argv).not.toContain('--no-weak-text-warning');
  });
});

describe('targetKey and violationTargets (round 5 finding)', () => {
  it('keeps frame and shadow structure apart and verbatim; malformed targets have no identity', () => {
    expect(targetKey(['#host', 'button'])).not.toBe(targetKey([['#host', 'button']]));
    expect(targetKey([['#host', 'button']])).not.toBe(targetKey(['#host button']));
    expect(targetKey([['button']])).toBe(targetKey(['button']));
    expect(targetKey(['a[title="x  y"]'])).not.toBe(targetKey(['a[title="x y"]']));
    for (const bad of [[], 'button', [''], [[]], [['#host', 42]], [{ toString: null }], null]) expect(targetKey(bad)).toBeNull();
  });

  it('indexes baseline name-rule violations by rule, page and flat selector; flat scans without the mark are unknown', () => {
    const v = (target: unknown) => ({ id: 'button-name', nodes: [{ target, html: '<button></button>' }] });
    const index = violationTargets([
      { text: JSON.stringify({ url: 'https://a.test/', violations: [v(['#host', 'button']), v([['#host', 'button']]), { id: 'color-contrast', nodes: [{ target: ['p'], html: '<p/>' }] }] }) },
      { text: JSON.stringify({ results: [{ url: 'https://b.test/', scanConfig: { source: 'a11ygate scan' }, violations: [v(['#host button'])] }] }) },
      { text: JSON.stringify({ results: [{ url: 'https://c.test/', scanConfig: { source: 'a11ygate scan' }, nestedTargets: true, violations: [v(['#host button'])] }] }) },
      { text: '{not json' },
    ]);
    expect([...index.keys()].map((k) => k.split('\u0000').join(' | '))).toEqual([
      'button-name | https://a.test/ | #host button', 'button-name | https://b.test/ | #host button', 'button-name | https://c.test/ | #host button',
    ]);
    // Two structures behind one flat selector: ambiguous. A legacy flat scan: unknown. A marked scan: known.
    expect(index.get('button-name\u0000https://a.test/\u0000#host button')!.size).toBe(2);
    expect([...index.get('button-name\u0000https://b.test/\u0000#host button')!]).toEqual([null]);
    expect([...index.get('button-name\u0000https://c.test/\u0000#host button')!]).toEqual([targetKey(['#host button'])]);
  });
});
