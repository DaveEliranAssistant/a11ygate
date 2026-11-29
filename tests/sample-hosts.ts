// A11Y-R79 (c) / A11Y-R82: STRUCTURAL host check of the sample deliverables pack (docs/samples). Pure functions, no
// Chromium: used by e2e/samples.spec.ts on the rebuilt + committed pack and by tests/sample-hosts.test.ts (vitest).
//
// The check PARSES each file instead of pattern-matching the raw text:
//  - HTML (report.html, the evidence pack's report.html and scan/a11ygate-scan.html): parse5 (spec-compliant HTML
//    parser, devDependency only), then every text node, attribute value and comment is visited with its ancestors.
//  - JSON (manifest.json, engines/axe.json, scan/a11ygate-scan.json, scan/a11ygate-scan.sarif, screenshot-checks.json):
//    JSON.parse, then a tree walk with the normalised path of each value ($.a.b[].c).
//  - JUnit XML: @xmldom/xmldom DOMParser (devDependency only), then elements and attributes.
//  - Markdown (report.md, scan/a11ygate-scan.md): split into sections by headings, then by line.
//  - PDF text and README.md: plain text (PDFs carry no reference links at all).
//
// Rule (a): a FIXED list of scanned-URL fields per file type must be PRESENT and its value must be exactly
// http://127.0.0.1:4173[/...] (a string, literal origin; no other IP spelling, no scheme-less value, no null/array/number).
// A missing required field is a problem.
//
// | File type                         | Scanned-URL fields (value must be http://127.0.0.1:4173[/...])                 | Required            |
// | --------------------------------- | ------------------------------------------------------------------------------- | ------------------- |
// | report.html, scan/…-scan.html (v2)| <title> after " — "; header <p>Start URL: <code>URL</code></p>;                | title, Start URL,   |
// |                                   | section#by-page > section > h3 > <code>URL</code> (" (n)")                      | ≥1 by-page heading  |
// | evidence pack report.html         | <title> after " — "; <li>Start URL: <code>URL</code></li>;                     | title, Start URL,   |
// |                                   | <li>Origin: <code>URL</code></li>; table "Pages" tbody row cell 1 <code>URL</code>| Origin, ≥1 Pages row|
// | report.md / scan/…-scan.md        | "# A11yGate … — URL"; "- Start URL: `URL`"; "- Origin: `URL`"; page table rows  | heading, ≥1 page row|
// |                                   | "| URL | 200 |"; finding lines "… on `URL` — …" under "## Findings by …"        | report.md: Start URL, Origin |
// | scan/…-scan.junit.xml             | property[name=startUrl]@value; testcase@classname; failure line "- URL — …"     | startUrl, ≥1 testcase |
// | manifest.json                     | $.scope.startUrl, $.scope.origin, $.scope.pages[].url                           | startUrl, origin    |
// | engines/axe.json                  | $[].url, $[].native.url, $[].findings[].url, $[].findings[].compatibility.url   | $[].url, $[].native.url, $[].findings[]*.{url,compatibility.url} |
// | scan/a11ygate-scan.json           | $.startUrl, $.origin, $.pages[].url, $.pages[].finalUrl, $.findings[].pageUrl,  | startUrl, origin    |
// |                                   | $.results[].url, $.sharedComponentGroups[].pages[], …examples[].pageUrl;        |                     |
// |                                   | $.findings[].baselineFingerprint (JSON string, element 0)                       |                     |
// | scan/a11ygate-scan.sarif          | $.runs[].properties.startUrl, results[].properties.pageUrl, logicalLocations of | runs[].properties.startUrl |
// |                                   | kind "url" (name, fullyQualifiedName), message.text "… on URL",                 |                     |
// |                                   | (partial)fingerprints.a11ygate (JSON, element 0), artifactLocation.uri          |                     |
// |                                   | "a11ygate-pages/127.0.0.1-4173/<path>"                                          |                     |
// | screenshot-checks.json            | $.startUrl (optional)                                                           | –                   |
//
// Rule (b): every OTHER URL-like value anywhere in the file (attributes, text, comments, JSON strings and keys) must
// sit inside an EXPLICIT reference element/section, and be a reference URL on one of the four reference hosts:
//  - www.w3.org (WCAG Understanding / standards), dequeuniversity.com (axe-core rule help), json.schemastore.org
//    (SARIF schema), a11ygate.vercel.app (tool site / user agent).
//  - Reference elements: HTML v2 only `main > section#how-to-fix > section > ul` right after
//    `<p><strong>References:</strong></p>`, `li > a@href`; Markdown only the trailing "[rule guidance](URL)" of a full
//    finding line under a "## Findings by" heading; JUnit only the last "  guidance: URL" line of a <failure> directly
//    inside a <testcase>; JSON only the REFERENCE_PATHS of that file type (helpUrl, helpUri, $schema, informationUri,
//    userAgent at their fixed paths).
//  - A reference host outside a reference element fails; a non-reference host anywhere fails; IP literals in any
//    spelling other than the literal 127.0.0.1 (bracketed IPv6, IPv4-mapped, decimal 2130706433, hex, octal 0177.0.0.1,
//    short 127.1) fail everywhere except as the exact scanned-field value (where they fail rule (a) instead).
//    Protocol-relative `//host` is a URL. A bare "127.0.0.1" / "127.0.0.1:4173" mention (README, SARIF artifact path)
//    is not a URL to another host and passes.
//
// A11Y-R82 rerun (judge 1 of 2026-11-29), closing each finding's class:
//  - URL-like = the regex tokens above OR any value / token that the WHATWG URL parser (`new URL(v, base)`, as a
//    browser does) resolves to a host of its OWN against an http:, https: or file: base with a sentinel host
//    (`///host`, `\\host`, `/\host`, `HtTp:host`, tab/newline inside the scheme, entity-encoded forms after decoding).
//    The sentinel means the demo host spelled with its own authority (`///127.0.0.1:4173/`) outside a scanned field
//    is a URL too; only relative values (`about.html`, `#x`) keep the base host.
//  - Numeric IP literals: see numericIpProblems() for the documented rule (127.0.0.0/8 in any spelling anywhere;
//    32-bit decimal integers only in host-like context, so counts and timestamps in running text pass).
//  - Required fields are required at their EXACT location: Start URL / Origin in body > header > p (report v2) or in
//    the ul right after <h2>Scope scanned</h2> (evidence report), exactly once; Pages table and by-page section
//    in <main>; JSON fields for EVERY array element ("[]" non-empty, "[]*" may be empty) plus count checks against
//    pagesScanned / counts.findings; every JUnit testcase in the testsuite with a classname, tests=N matching, and
//    every failure with a "- URL — …" line.
//  - JSON paths are arrays of keys, never joined strings: a literal key "native.violations[].helpUrl" is one key.
//  - Markdown fenced / indented code blocks and HTML blocks open no section and hold no field or reference.
//  - JUnit processing instructions, DOCTYPE ids / internal subset, comments, CDATA and all attributes are walked;
//    only a TEXT node of a <failure> holds failure fields / the guidance reference. HTML DOCTYPE ids are walked too.
//
// Rule (c): PNG screenshots (docs/samples/*.png) are OUT OF SCOPE for the host check: their pixels are not OCR'd. They
// are checked only for the SAMPLE marking (screenshot-checks.json: banner, disclaimer and watermark were visible on the
// captured page, plus the PNG's SHA-256), in e2e/samples.spec.ts. See also docs/samples/README.md.
import { DOMParser } from '@xmldom/xmldom';
import { parse as parseHtml, parseFragment } from 'parse5';
import { readZip } from '../lib/evidence/zip';

export const SAMPLE_HOST = '127.0.0.1:4173';
export const REFERENCE_HOSTS = ['www.w3.org', 'dequeuniversity.com', 'json.schemastore.org', 'a11ygate.vercel.app'] as const;

// ---------------------------------------------------------------------------------------------------------------
// URL-like token detection (what counts as "a URL-like value"). Used on every value the structural walk visits.
// ---------------------------------------------------------------------------------------------------------------

/** IP literals that are not the literal 127.0.0.1: bracketed IPv6 (incl. IPv4-mapped) anywhere, and hex IPv4 forms. */
const IP_LITERAL = /\[[0-9a-f]*:[0-9a-f:.]*(?:%[0-9a-z%._~-]*)?\]|(?<![\w.])0x[0-9a-f]+(?:\.(?:0x[0-9a-f]+|\d+)){0,3}(?=[:/]|$)/gi;
const LOOPBACK_ALIASES = /localhost|\[::1\]|0\.0\.0\.0/i;
/** The demo app origin, as a LITERAL prefix of the raw string (before `new URL()` could normalise 127.1 etc.). */
const SCANNED_RAW = /^http:\/\/127\.0\.0\.1:4173(?:[/?#][^\s\\@]*)?$/;

// Bracketed IPv6 hosts (`[2001:db8::1]`, `user@[::1]:4173`) are part of the authority, so they are always tokens.
const AUTHORITY = '(?:[^\\s"\'<>()\\[\\]`\\\\/?#,]|\\[[^\\]\\s"\'<>]*\\]?)+';
const URL_TOKEN = new RegExp(
  [
    `\\b[a-z][a-z0-9+.-]*:[\\\\/]{2}(${AUTHORITY})`, // scheme://host (also scheme:\\\\host)
    `\\b(?:https?|wss?|ftp):[\\\\/]?(?![\\\\/])(${AUTHORITY})`, // http:host, http:/host
    `(?<![\\w:\\\\/])[\\\\/]{2}(?=[a-z0-9\\[])(${AUTHORITY})`, // //host (protocol-relative)
  ].join('|'),
  'gi',
);
const URL_REST = /[^\s"'<>)\]`\\]*/y;
const TLDS = 'com|org|net|io|dev|app|co|uk|de|fr|il|eu|us|gov|edu|info|biz|ai|me|ly|xyz|site|tech|online|cloud|page|example|test|invalid|local|internal';
// Scheme-less numeric hosts with a port in any IPv4 spelling: hex (0x7f.1:4173), >= 3 dotted parts or a first part
// of >= 3 digits (127.1:9, 0177.0.0.1:4173) with any port, decimal >= 5 digits (2130706433:9), and other dotted
// forms with a port of >= 2 digits (10.1:80). Times (09:00), ratios (4.5:1, 3:1) and clauses (9.4.1.2) are not hosts.
const NUMERIC_HOST_PORT = String.raw`(?<![\w.:/@-])(?:0x[0-9a-f]+(?:\.(?:0x[0-9a-f]+|\d+)){0,3}:\d{1,5}|\d+(?:\.(?:0x[0-9a-f]+|\d+)){2,3}:\d{1,5}|\d{3,}\.(?:0x[0-9a-f]+|\d+):\d{1,5}|\d{5,}:\d{1,5}|\d+\.(?:0x[0-9a-f]+|\d+):\d{2,5})(?![\w.:])`;
const BARE_HOST = new RegExp(`(?<![\\w.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLDS})(?![\\w-])(?::\\d+)?|(?<![\\w.])\\d{1,3}(?:\\.\\d{1,3}){3}(?=[:/-]\\w)(?::\\d+)?|${NUMERIC_HOST_PORT}`, 'gi');

type UrlToken = { raw: string; host: string; index: number; bare: boolean };

/** Undo the encodings a browser (or a JS string) would undo, so `&#47;&#47;host` and `https:\/\/host` are seen. */
export function decodeForHostCheck(text: string): string {
  return text
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&(?:sol|solidus);/gi, '/').replace(/&colon;/gi, ':').replace(/&bsol;/gi, '\\').replace(/&period;/gi, '.')
    .replace(/\\u00(2f|3a|5c)/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x(2f|3a|5c)/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\//g, '/');
}

/** Every URL-like token in a string: scheme://host, //host, http:host, bare hostnames with a TLD, bare IPv4 with a
 * port/path and scheme-less numeric hosts with a port. `host` is the raw authority (userinfo/port included). */
export function urlTokens(text: string): UrlToken[] {
  const tokens: UrlToken[] = [];
  const covered: [number, number][] = [];
  for (const m of text.matchAll(URL_TOKEN)) {
    URL_REST.lastIndex = m.index! + m[0].length;
    const raw = m[0] + (URL_REST.exec(text)?.[0] ?? '');
    tokens.push({ raw, host: (m[1] ?? m[2] ?? m[3])!.toLowerCase(), index: m.index!, bare: false });
    covered.push([m.index!, m.index! + raw.length]);
  }
  for (const m of text.matchAll(BARE_HOST)) {
    if (covered.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    tokens.push({ raw: m[0], host: m[0].toLowerCase(), index: m.index!, bare: true });
  }
  return tokens.sort((a, b) => a.index - b.index);
}

/** True only for the string http://127.0.0.1:4173[/...] (literal raw string, then confirmed by `new URL()`). */
export function isScannedOk(url: unknown): boolean {
  if (typeof url !== 'string' || !SCANNED_RAW.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && u.host === SAMPLE_HOST && u.username === '' && u.password === '';
  } catch {
    return false;
  }
}

/** A bare (scheme-less) host token is fine only if it is the literal demo host (README mention, SARIF path). */
const bareOk = (host: string) => host === '127.0.0.1' || host === SAMPLE_HOST;

/** Reference URL shapes per reference host (rule b). A reference element holding anything else is a problem. */
const AXE_HELP = /^https:\/\/dequeuniversity\.com\/rules\/axe\/\d+\.\d+\/[a-z0-9-]+\?application=[a-z0-9-]+$/;
const W3C_UNDERSTANDING = /^https:\/\/www\.w3\.org\/WAI\/WCAG2\d\/Understanding\/[a-z0-9-]+\.html$/;
const isReferenceUrl = (url: string, hosts: readonly string[]): boolean => {
  if (!/^https:\/\//.test(url)) return false;
  let host: string;
  try {
    const u = new URL(url);
    if (u.username || u.password || u.port) return false;
    host = u.host;
  } catch {
    return false;
  }
  if (!hosts.includes(host) || !(REFERENCE_HOSTS as readonly string[]).includes(host)) return false;
  if (!url.startsWith(`https://${host}/`) && url !== `https://${host}`) return false;
  return !/[\s\\@]/.test(url);
};

/**
 * Problems of one value that is NOT a scanned field. `reference` = the value sits in a reference element and may be a
 * reference URL on `reference` hosts (each URL token must be one); otherwise no URL token may appear at all, except a
 * bare literal 127.0.0.1 mention and, in plain text (`allowScanned`), the literal demo-app URL.
 */
function otherProblems(value: string, where: string, opts: { reference?: readonly string[]; allowScanned?: boolean } = {}): string[] {
  const text = decodeForHostCheck(value);
  const problems: string[] = [];
  if (LOOPBACK_ALIASES.test(text)) problems.push(`${where}: mentions localhost / ::1 / 0.0.0.0`);
  for (const m of text.matchAll(IP_LITERAL)) problems.push(`${where}: IP literal ${m[0]} (only http://${SAMPLE_HOST} may be scanned)`);
  const flagged: [number, number][] = [];
  for (const t of urlTokens(text)) {
    if (t.bare && bareOk(t.host)) continue;
    if (!t.bare && opts.allowScanned && isScannedOk(t.raw)) continue;
    if (!t.bare && opts.reference && isReferenceUrl(t.raw, opts.reference)) continue;
    problems.push(`${where}: ${t.raw}`);
    flagged.push([t.index, t.index + t.raw.length]);
  }
  for (const ip of numericIpProblems(text, /^\$\.findings\[\d+\]\.wcag\[\d+\]\.en301549$/.test(where))) problems.push(`${where}: IP literal ${ip} (only http://${SAMPLE_HOST} may be scanned)`);
  // URL-parser resolution (A11Y-R82): the whole value (the parser strips tab/newline inside it) and every token.
  const allowed = (v: string) => (opts.allowScanned && isScannedOk(v)) || (opts.reference !== undefined && isReferenceUrl(v, opts.reference));
  // Both the decoded text and the RAW value: decoding JS escapes turns `\/evil.zip/` into a relative path, but a
  // browser resolves the raw attribute `\/evil.zip/` to //evil.zip/. Raw-value offsets do not map to `flagged`.
  const candidates: [string, number][] = [];
  for (const [src, offsets] of [[text, true], [value, value === text]] as const) {
    const trimmed = src.trim();
    candidates.push([trimmed, offsets ? src.indexOf(trimmed) : -1e9]);
    for (const m of src.matchAll(RESOLVE_TOKEN)) if (m[0] !== trimmed) candidates.push([m[0], offsets ? m.index! : -1e9]);
  }
  const seen = new Set<string>();
  for (const [v, at] of candidates) {
    if (seen.has(v)) continue;
    seen.add(v);
    // Speed only: the parser is run just for values that CAN carry an authority (see canCarryAuthority).
    const host = v && canCarryAuthority(v) ? resolvedForeignHost(v) : undefined;
    if (!host || allowed(v)) continue;
    if (flagged.some(([a, b]) => a < at + v.length && b > at)) continue; // already reported as a URL token
    problems.push(`${where}: ${JSON.stringify(v.slice(0, 160))} resolves to host ${host} (only http://${SAMPLE_HOST} may be scanned)`);
    flagged.push([at, at + v.length]);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// A11Y-R82 rerun: URL-parser resolution and numeric IP forms (close the CLASS, not the single example).
// ---------------------------------------------------------------------------------------------------------------

/**
 * Bases a sample file can be opened from. A value that the WHATWG URL parser (`new URL(value, base)`, the parser
 * browsers use) resolves to ANY host other than 127.0.0.1:4173 against ANY of these bases is a URL to another host:
 * `///evil.zip/`, `\\host`, `/\host`, `HtTp:host` (a host from an https: or file: page), schemes with a tab or
 * newline inside (stripped by the parser), entity-encoded variants after parse5 / decodeForHostCheck decoding.
 */
// The bases use a SENTINEL host (base.invalid), not the demo host: a value that names its OWN host (any host,
// including 127.0.0.1:4173 spelled `///127.0.0.1:4173/` or `\\127.0.0.1:4173`) resolves away from the sentinel, so
// it is a URL; a relative value (`about.html`, `#x`, `a11ygate-pages/127.0.0.1-4173/x`) keeps the sentinel host.
const RESOLVE_BASES = ['http://base.invalid/samples/', 'https://base.invalid/samples/', 'file:///samples/report.html'];
const baseHost = (base: string) => new URL(base).host;
/**
 * WHATWG URL parsing (https://url.spec.whatwg.org/#concept-basic-url-parser): after stripping leading/trailing C0
 * controls and spaces and removing every ASCII tab/newline, a value can name a host only if it starts with a scheme
 * (`foo:`, incl. `http:host`) or with two slashes/backslashes in any mix (`//`, `\\\\`, `/\\`, `\\/`, `///`). Any other
 * value is a path / query / fragment relative to the base and keeps the base host. Exact, not a heuristic.
 */
export const canCarryAuthority = (value: string): boolean =>
  /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(value.replace(/^[\u0000-\u0020]+/, '').replace(/[\t\n\r]/g, ''));
/** The host a value resolves to on its own (independent of the page it is opened from), or undefined. */
export function resolvedForeignHost(value: string): string | undefined {
  for (const base of RESOLVE_BASES) {
    let u: URL;
    try {
      u = new URL(value, base);
    } catch {
      continue;
    }
    if (u.host && u.host !== baseHost(base)) return u.host;
  }
  return undefined;
}
/** Candidate tokens for URL resolution: runs between whitespace and delimiters that cannot end a link target. */
const RESOLVE_TOKEN = /[^\s"'<>()[\]{}`,;|]+/g;

/**
 * WHATWG IPv4 parse of a numeric host (`127.1`, `0177.0.0.1`, `0x7f.1`, `2130706433`, `017700000001`): parts are
 * decimal, 0x-hex or 0-prefixed octal; the last part fills the remaining bytes. Undefined if it is not an IPv4 form.
 */
export function parseIpv4(token: string): { value: number; parts: number; radix: boolean } | undefined {
  const parts = token.split('.');
  if (parts.length > 4 || parts.some((x) => x === '')) return undefined;
  let radix = false;
  const nums: number[] = [];
  for (const part of parts) {
    let n: number;
    if (/^0x[0-9a-f]*$/i.test(part)) {
      radix = true;
      n = part.length === 2 ? 0 : parseInt(part.slice(2), 16);
    } else if (/^0[0-7]+$/.test(part)) {
      radix = true;
      n = parseInt(part.slice(1), 8);
    } else if (/^(?:0|[1-9]\d*)$/.test(part)) n = Number(part);
    else return undefined;
    nums.push(n);
  }
  const last = nums.pop()!;
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return undefined;
  return { value: nums.reduce((acc, n, i) => acc + n * 256 ** (3 - i), 0) + last, parts: parts.length, radix };
}
const NUMERIC_CANDIDATE = /(?<![\w.%-])(?:0x[0-9a-f]*|\d+)(?:\.(?:0x[0-9a-f]*|\d+)){0,3}(?![\w%-]|\.\w)/gi;
const IPV6_CANDIDATE = /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f.]*(?:%[\w.~-]+)?(?![\w:])/gi;
// Selected blocks from the IANA IPv4 Special-Purpose Address Registry, as [network value, prefix length].
const SHORT_IPV4_HOST_RANGES = [
  [0x0a000000, 8],  // 10.0.0.0/8 (private use)
  [0x64400000, 10], // 100.64.0.0/10 (shared address space)
  [0x7f000000, 8],  // 127.0.0.0/8 (loopback)
  [0xa9fe0000, 16], // 169.254.0.0/16 (link-local)
  [0xac100000, 12], // 172.16.0.0/12 (private use)
  [0xc0000000, 24], // 192.0.0.0/24 (IETF protocol assignments)
  [0xc0000200, 24], // 192.0.2.0/24 (documentation)
  [0xc0a80000, 16], // 192.168.0.0/16 (private use)
  [0xc6120000, 15], // 198.18.0.0/15 (benchmarking)
  [0xc6336400, 24], // 198.51.100.0/24 (documentation)
  [0xcb007100, 24], // 203.0.113.0/24 (documentation)
];
/**
 * Numeric IP literals in a value that is not a scanned field. The rule (A11Y-R82):
 *  - any numeric spelling that parses (WHATWG IPv4) into 127.0.0.0/8 fails ANYWHERE, except the literal "127.0.0.1":
 *    127.1, 127.0.1, 0177.0.0.1, 2130706433, 017700000001, 0x7f000001, 127.0.0.2;
 *  - any hex (0x..) IPv4 form fails anywhere; any multi-part form with an octal (0-prefixed) part fails anywhere;
 *  - a bare 32-bit decimal integer >= 2^24 fails in HOST-LIKE context: the whole value, followed by ":digit" or "/",
 *    or preceded by "@", "/" or "\". Counts, durations and timestamps inside running text (e.g. 1795651200 after
 *    "SOURCE_DATE_EPOCH=") are not hosts and pass;
 *  - a dotted quad fails anywhere, with the existing exact demo-host mention exception and EN 301 549
 *    clause lists (four-part numbers starting with 9, introduced by "EN 301 549" or in the scan JSON clause field);
 *  - two- and three-part IPv4 forms fail anywhere when the parsed value falls in SHORT_IPV4_HOST_RANGES.
 *    Other plain decimal short forms require a host cue: after "address", "host" or "IP" (with optional colon or equals),
 *    before a port of at least two digits, or after "@", "/" or "\". This allows versions and WCAG criteria.
 *    Axe rule-help, Mozilla and A11yGate version segments and CSS font line heights are exempt from the slash cue.
 *    Single-digit ratios such as 4.5:1 pass.
 *  - the decimal integer exemption is the CSS sentinel "z-index:2147483647" (INT32_MAX, used by the SAMPLE watermark);
 *  - unbracketed IPv6 (a "::" form with a hex digit, or 7 colons, e.g. ::ffff:7f00:1) fails anywhere.
 */
export function numericIpProblems(value: string, en301549Field = false): string[] {
  const out: string[] = [];
  const whole = value.trim();
  for (const m of value.matchAll(NUMERIC_CANDIDATE)) {
    const tok = m[0];
    if (tok === '127.0.0.1') continue;
    const ip = parseIpv4(tok);
    if (!ip) continue;
    const before = value.slice(0, m.index!);
    const after = value.slice(m.index! + tok.length);
    const hostBefore = /[@/\\]$/.test(before);
    // The one exemption: the CSS sentinel `z-index:2147483647` (INT32_MAX) of the SAMPLE watermark.
    if (tok === '2147483647' && /z-index:\s*$/.test(before)) continue;
    const clause = ip.parts === 4 && /^9\./.test(tok) && ((en301549Field && whole === tok) ||
      /\bEN 301 549(?:\s+9(?:\.\d+){3}(?:\s*,|\s+and))*\s+$/.test(before));
    const slashIsVersionOrLineHeight = hostBefore && before.endsWith('/') && ((/\/rules\/axe\/$/.test(before) && after.startsWith('/')) ||
      /(?:Mozilla|A11yGate)\/$/.test(before) || /\bfont:[^;{}]*\dpx\/$/.test(before));
    const shortHost = ip.parts >= 2 && ip.parts <= 3 && (SHORT_IPV4_HOST_RANGES.some(([network, prefix]) =>
      ip.value >= network && ip.value < network + 2 ** (32 - prefix)) ||
      /\b(?:address|host|ip)\s*[:=]?\s*$/i.test(before) || /^:\d{2}/.test(after) ||
      (hostBefore && !slashIsVersionOrLineHeight));
    const loopback = ip.value >= 0x7f000000 && ip.value <= 0x7fffffff;
    if (
      loopback || /0x/i.test(tok) || (ip.radix && ip.parts > 1) ||
      (ip.parts === 1 && ip.value >= 2 ** 24 && (whole === tok || /^(?::\d|\/)/.test(after) || hostBefore)) ||
      (ip.parts === 4 && (!clause || /^(?::\d|\/\w)/.test(after) || hostBefore)) ||
      shortHost
    ) out.push(tok);
  }
  for (const m of value.matchAll(IPV6_CANDIDATE)) {
    const tok = m[0];
    if ((tok.includes('::') || (tok.match(/:/g) ?? []).length >= 7) && /[0-9a-f]/i.test(tok)) out.push(tok);
  }
  return out;
}

const scannedProblem = (label: string, value: unknown): string[] =>
  isScannedOk(value) ? [] : [`${label} is not ${SAMPLE_HOST}: ${typeof value === 'string' ? JSON.stringify(value.slice(0, 160)) : `<non-string ${JSON.stringify(value)}>`}`];

const uniq = (xs: string[]) => [...new Set(xs)];

// ---------------------------------------------------------------------------------------------------------------
// Plain text (PDF text, README.md): no reference elements; URL tokens must be the literal demo-app URL.
// ---------------------------------------------------------------------------------------------------------------

/** Problems in plain text (PDF text, README): every URL-like token must be the literal demo-app URL. */
export function textHostProblems(input: string): string[] {
  return uniq(otherProblems(input, 'text', { allowScanned: true }).map((p) => p.replace(/^text: /, '')));
}

// ---------------------------------------------------------------------------------------------------------------
// HTML (parse5)
// ---------------------------------------------------------------------------------------------------------------

type HNode = {
  nodeName: string;
  tagName?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: HNode[];
  content?: HNode;
  parentNode?: HNode | null;
  value?: string;
  data?: string;
};
export type HtmlKind = 'report-v2' | 'evidence-report' | 'fragment';
const attr = (n: HNode, name: string) => n.attrs?.find((a) => a.name === name)?.value;
const kids = (n: HNode) => n.childNodes ?? [];
const elems = (n: HNode) => kids(n).filter((c) => c.tagName);
const textOf = (n: HNode): string => (n.nodeName === '#text' ? n.value ?? '' : kids(n).map(textOf).join(''));
const isTag = (n: HNode | undefined | null, tag: string) => n?.tagName === tag;
/** `<code>` with exactly one text child and no attributes → its text, else undefined. */
const codeText = (n: HNode | undefined): string | undefined =>
  isTag(n, 'code') && !n!.attrs?.length && kids(n!).length === 1 && kids(n!)[0]!.nodeName === '#text' ? kids(n!)[0]!.value : undefined;
const nonBlank = (n: HNode) => !(n.nodeName === '#text' && !n.value!.trim());

/** Previous element sibling. */
const prevElem = (n: HNode): HNode | undefined => {
  const sib = n.parentNode ? elems(n.parentNode) : [];
  return sib[sib.indexOf(n) - 1];
};
/** Exact location of a "Start URL:" / "Origin:" field: report v2 `body > header > p`; evidence report
 * `main > ul > li` where the ul directly follows `<h2>Scope scanned</h2>`. */
function fieldLocationOk(n: HNode, kind: HtmlKind): boolean {
  const parent = n.parentNode;
  if (kind === 'report-v2') return isTag(n, 'p') && isTag(parent, 'header') && isTag(parent!.parentNode, 'body');
  if (kind === 'evidence-report') {
    const h2 = parent ? prevElem(parent) : undefined;
    return isTag(n, 'li') && isTag(parent, 'ul') && isTag(parent!.parentNode, 'main') && isTag(h2, 'h2') && textOf(h2!) === 'Scope scanned';
  }
  return true;
}

function walkHtml(node: HNode, visit: (n: HNode) => void) {
  visit(node);
  for (const c of kids(node)) walkHtml(c, visit);
  if (node.content) walkHtml(node.content, visit);
}

/**
 * Structural HTML check. Scanned-field text nodes are recorded (rule a) and then skipped by the generic visit; the
 * href of a reference link is allowed only inside the one how-to-fix section (rule b); everything else is "other".
 */
export function htmlHostProblems(html: string, kind: HtmlKind): { problems: string[]; scanned: string[] } {
  const root = (kind === 'fragment' ? parseFragment(html) : parseHtml(html)) as unknown as HNode;
  const problems: string[] = [];
  const scanned: string[] = [];
  const consumed = new Set<HNode>(); // text nodes holding a scanned-field value
  const referenceAnchors = new Set<HNode>();
  const all: HNode[] = [];
  walkHtml(root, (n) => all.push(n));
  const field = (label: string, textNode: HNode | undefined, value: string | undefined) => {
    problems.push(...scannedProblem(label, value ?? ''));
    if (value !== undefined) scanned.push(value);
    if (textNode) consumed.add(textNode);
  };

  // <title>: "<label> — URL"
  const titles = all.filter((n) => isTag(n, 'title'));
  for (const t of titles) {
    const tn = kids(t)[0];
    const m = (tn?.value ?? '').match(/^A11yGate (?:accessibility scan report|evidence pack) — ([\s\S]*)$/);
    if (!m || kids(t).length !== 1) problems.push(`title is not ${SAMPLE_HOST}: ${JSON.stringify(textOf(t))}`);
    else {
      field('title', undefined, m[1]);
      problems.push(...otherProblems(tn!.value!.slice(0, -m[1]!.length), 'title'));
      consumed.add(tn!);
    }
  }
  if (kind !== 'fragment' && titles.length !== 1) problems.push(`expected 1 title field, found ${titles.length}`);

  // "Start URL: <code>URL</code>" / "Origin: <code>URL</code>" in a <p> (report v2 header) or <li> (evidence scope).
  const labelled = (label: string) => all.filter((n) => (isTag(n, 'p') || isTag(n, 'li')) && /^\s*/.test(textOf(n)) && textOf(n).trimStart().startsWith(`${label}:`));
  for (const label of ['Start URL', 'Origin']) {
    const found = labelled(label);
    for (const n of found) {
      const parts = kids(n).filter(nonBlank);
      const ok = parts.length === 2 && parts[0]!.nodeName === '#text' && parts[0]!.value!.trim() === `${label}:` && codeText(parts[1]) !== undefined;
      if (ok) field(label, kids(parts[1]!)[0], codeText(parts[1]));
      else problems.push(`${label} is not ${SAMPLE_HOST}: ${JSON.stringify(textOf(n).slice(0, 160))} (field must be "${label}: <code>URL</code>")`);
      // A11Y-R82: the field must sit at its EXACT location, not anywhere in the document.
      if (kind !== 'fragment' && !fieldLocationOk(n, kind)) {
        problems.push(`${label} field is not at its location (${kind === 'report-v2' ? 'body > header > p' : 'main > h2 "Scope scanned" + ul > li'})`);
      }
    }
    const required = kind === 'evidence-report' || (kind === 'report-v2' && label === 'Start URL');
    if (required && found.length === 0) problems.push(`no ${label} field found`);
    else if (required && found.length !== 1) problems.push(`expected 1 ${label} field, found ${found.length}`);
  }

  // Evidence report: table captioned "Pages", first cell of each body row.
  if (kind === 'evidence-report') {
    const tables = all.filter((n) => isTag(n, 'table') && elems(n).some((c) => isTag(c, 'caption') && textOf(c).trim() === 'Pages'));
    if (tables.length !== 1) problems.push(`expected 1 Pages table, found ${tables.length}`);
    for (const t of tables) if (!isTag(t.parentNode, 'main')) problems.push('Pages table is not at its location (main > table)');
    let rows = 0;
    for (const t of tables) {
      for (const tbody of elems(t).filter((c) => isTag(c, 'tbody'))) {
        for (const tr of elems(tbody)) {
          rows++;
          const cell = elems(tr)[0];
          const code = cell && elems(cell).length === 1 && kids(cell).length === 1 ? elems(cell)[0] : undefined;
          if (codeText(code) === undefined) problems.push(`Pages cell is not ${SAMPLE_HOST}: ${JSON.stringify(cell ? textOf(cell) : '')}`);
          else field('Pages cell', kids(code!)[0], codeText(code));
        }
      }
    }
    if (rows === 0) problems.push('no Pages cell found');
  }

  // Report v2: section#by-page > section > h3 > <code>URL</code> " (n)".
  if (kind === 'report-v2') {
    const byPage = all.filter((n) => isTag(n, 'section') && attr(n, 'id') === 'by-page');
    if (byPage.length !== 1) problems.push(`expected 1 by-page section, found ${byPage.length}`);
    for (const s of byPage) if (!isTag(s.parentNode, 'main')) problems.push('by-page section is not at its location (main > section#by-page)');
    let headings = 0;
    for (const s of byPage) {
      for (const page of elems(s).filter((c) => isTag(c, 'section'))) {
        const h3 = elems(page)[0];
        headings++;
        const parts = h3 ? kids(h3) : [];
        const ok = isTag(h3, 'h3') && parts.length === 2 && codeText(parts[0]) !== undefined && /^ \(\d+\)$/.test(parts[1]?.value ?? '');
        if (ok) field('page heading', kids(parts[0]!)[0], codeText(parts[0]));
        else problems.push(`page heading is not ${SAMPLE_HOST}: ${JSON.stringify(h3 ? textOf(h3).slice(0, 160) : '')}`);
      }
    }
    if (headings === 0) problems.push('no page heading found');
  }

  // Reference elements: main > section#how-to-fix > section > (p "References:") + ul > li > a@href.
  const howToFix = all.filter((n) => isTag(n, 'section') && attr(n, 'id') === 'how-to-fix');
  if (howToFix.length > 1) problems.push('more than one how-to-fix section');
  for (const s of howToFix) {
    const parentOk = kind === 'fragment' ? !s.parentNode?.tagName || isTag(s.parentNode, 'main') : isTag(s.parentNode, 'main');
    if (howToFix.length !== 1 || !parentOk || kind === 'evidence-report' || attr(s, 'aria-labelledby') !== 'how-to-fix-h') continue;
    for (const rule of elems(s).filter((c) => isTag(c, 'section'))) {
      const children = elems(rule);
      children.forEach((p, i) => {
        if (!isTag(p, 'p') || textOf(p) !== 'References:' || !isTag(elems(p)[0], 'strong')) return;
        const ul = children[i + 1];
        if (!isTag(ul, 'ul')) return;
        for (const li of kids(ul!)) {
          const a = isTag(li, 'li') && elems(li).length === 1 && kids(li).length === 1 ? elems(li)[0] : undefined;
          if (isTag(a, 'a') && a!.attrs!.length === 1 && attr(a!, 'href') !== undefined) referenceAnchors.add(a!);
        }
      });
    }
  }

  // Generic visit of every other value (rule b).
  for (const n of all) {
    // A11Y-R82: DOCTYPE public / system identifiers are values too (<!DOCTYPE html SYSTEM "https://host/x.dtd">).
    if (n.nodeName === '#documentType') {
      const d = n as HNode & { name?: string; publicId?: string; systemId?: string };
      for (const v of [d.name, d.publicId, d.systemId]) if (v) problems.push(...otherProblems(v, 'doctype'));
    }
    if (n.nodeName === '#text' && !consumed.has(n)) problems.push(...otherProblems(n.value ?? '', 'text'));
    if (n.nodeName === '#comment') problems.push(...otherProblems(n.data ?? '', 'comment'));
    for (const a of n.attrs ?? []) {
      const where = `<${n.tagName} ${a.name}>`;
      if (referenceAnchors.has(n) && a.name === 'href') {
        const ref = AXE_HELP.test(a.value) || W3C_UNDERSTANDING.test(a.value);
        if (!ref) problems.push(`${where}: ${a.value} (reference link is not a rule-help / W3C Understanding URL)`);
        else problems.push(...otherProblems(a.value, where, { reference: ['dequeuniversity.com', 'www.w3.org'] }));
      } else problems.push(...otherProblems(a.value, where));
    }
  }
  return { problems: uniq(problems), scanned };
}

/** HTML snippet check (no required fields): reference links only inside a top-level how-to-fix References list. */
export const htmlFragmentProblems = (html: string) => htmlHostProblems(html, 'fragment').problems;

// ---------------------------------------------------------------------------------------------------------------
// Markdown (split by headings, then by line)
// ---------------------------------------------------------------------------------------------------------------

export type MarkdownKind = 'evidence-report' | 'scan' | 'fragment';
const FINDING_LINE = /^- \[[a-z]+\] \*\*[a-z0-9-]+\*\* \([a-z]+\) on `([^`\n]*)` — (.*) — \[rule guidance\]\(([^)\s]*)\)$/;

export function markdownHostProblems(md: string, kind: MarkdownKind): { problems: string[]; scanned: string[] } {
  const problems: string[] = [];
  const scanned: string[] = [];
  const field = (label: string, value: string) => {
    problems.push(...scannedProblem(label, value));
    scanned.push(value);
  };
  // Sections: [heading line, body lines]. The preamble (before the first heading) has heading ''.
  // A11Y-R82: fenced code blocks (``` / ~~~), indented code blocks and HTML blocks (CommonMark block starts) do NOT
  // open sections, and nothing inside them is a field or a reference: their lines get the plain "other value" rule.
  const sections: { heading: string; lines: string[]; block: boolean[] }[] = [{ heading: '', lines: [], block: [] }];
  let fence: string | undefined;
  let htmlEnd: RegExp | 'blank' | undefined;
  let indented = false;
  let prevBlank = true;
  for (const line of md.split('\n')) {
    let block = true;
    const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`).test(line)) fence = undefined;
    } else if (htmlEnd) {
      if (htmlEnd === 'blank' ? !line.trim() : htmlEnd.test(line)) htmlEnd = undefined;
    } else if (indented && (/^(?: {4}|\t)/.test(line) || !line.trim())) {
      // still in the indented code block
    } else if (open) fence = open[1];
    else if (/^ {0,3}<(?:script|pre|style|textarea)(?:\s|>|$)/i.test(line)) htmlEnd = /<\/(?:script|pre|style|textarea)>/i.test(line) ? undefined : /<\/(?:script|pre|style|textarea)>/i;
    else if (/^ {0,3}<!--/.test(line)) htmlEnd = /-->/.test(line.replace(/^ {0,3}<!--/, '')) ? undefined : /-->/;
    else if (/^ {0,3}<\?/.test(line)) htmlEnd = /\?>/.test(line) ? undefined : /\?>/;
    else if (/^ {0,3}<![A-Z]/i.test(line)) htmlEnd = />/.test(line) ? undefined : />/;
    else if (/^ {0,3}<!\[CDATA\[/.test(line)) htmlEnd = /\]\]>/.test(line) ? undefined : /\]\]>/;
    else if (/^ {0,3}<(?:[?!]|\/?[a-z][a-z0-9-]*(?:\s|\/?>|$))/i.test(line)) htmlEnd = 'blank';
    else if (prevBlank && /^(?: {4}|\t)/.test(line) && line.trim()) indented = true;
    else {
      indented = false;
      block = false;
    }
    if (block && !/^(?: {4}|\t)/.test(line) && line.trim()) indented = false;
    prevBlank = !line.trim();
    if (!block && /^#{1,6} /.test(line)) sections.push({ heading: line, lines: [], block: [] });
    else {
      sections.at(-1)!.lines.push(line);
      sections.at(-1)!.block.push(block);
    }
  }
  const counts = { heading: 0, 'Start URL': 0, Origin: 0, 'page row': 0 };
  let h2 = '';
  for (const { heading, lines, block } of sections) {
    if (/^#{1,2} /.test(heading)) h2 = heading;
    if (heading.startsWith('# ')) {
      const m = heading.match(/^# A11yGate (?:site scan|evidence pack) — (.*)$/);
      counts.heading++;
      if (m) field('heading', m[1]!);
      else problems.push(`heading is not ${SAMPLE_HOST}: ${JSON.stringify(heading)}`);
    } else if (heading) problems.push(...otherProblems(heading, 'heading'));
    // Reference section: "## Findings by …" and its "###" subsections.
    const findings = h2.startsWith('## Findings by ') && /^#{2,3} /.test(heading);
    const pagesTable = heading === '## Pages' || heading === '## Scope scanned';
    for (const [li, line] of lines.entries()) {
      if (block[li]) {
        problems.push(...otherProblems(line, `code/HTML block line under ${JSON.stringify(heading || '(top)')}`));
        continue;
      }
      const label = line.match(/^- (Start URL|Origin): (.*)$/);
      if (label && heading === '## Scope scanned') {
        counts[label[1] as 'Start URL' | 'Origin']++;
        const v = label[2]!.match(/^`([^`]*)`$/)?.[1];
        if (v === undefined) problems.push(`${label[1]} is not ${SAMPLE_HOST}: ${JSON.stringify(label[2])}`);
        else field(label[1]!, v);
        continue;
      }
      const row = pagesTable ? line.match(/^\| ([^|]*?) \| (\d{3}) \|(.*)$/) : null;
      if (row) {
        counts['page row']++;
        field('page row', row[1]!);
        problems.push(...otherProblems(row[3]!, 'page row'));
        continue;
      }
      const f = findings ? line.match(FINDING_LINE) : null;
      if (f) {
        field('finding page', f[1]!);
        problems.push(...otherProblems(f[2]!, 'finding line'));
        if (!AXE_HELP.test(f[3]!)) problems.push(`finding line: ${f[3]} (reference link is not a rule-help URL)`);
        else problems.push(...otherProblems(f[3]!, 'rule guidance', { reference: ['dequeuniversity.com'] }));
        continue;
      }
      problems.push(...otherProblems(line, `line under ${JSON.stringify(heading || '(top)')}`));
    }
  }
  if (kind !== 'fragment') {
    if (counts.heading !== 1) problems.push(`expected 1 heading field, found ${counts.heading}`);
    if (counts['page row'] === 0) problems.push('no page row field found');
    if (kind === 'evidence-report') for (const l of ['Start URL', 'Origin'] as const) if (counts[l] !== 1) problems.push(counts[l] === 0 ? `no ${l} field found` : `expected 1 ${l} field, found ${counts[l]}`);
  }
  return { problems: uniq(problems), scanned };
}

export const markdownFragmentProblems = (md: string) => markdownHostProblems(md, 'fragment').problems;

// ---------------------------------------------------------------------------------------------------------------
// JUnit XML (@xmldom/xmldom)
// ---------------------------------------------------------------------------------------------------------------

type XNode = { nodeType: number; nodeName: string; nodeValue: string | null; parentNode: XNode | null; childNodes: ArrayLike<XNode>; attributes?: ArrayLike<{ name: string; value: string }>; getAttribute?: (n: string) => string | null };

export function junitHostProblems(xml: string): { problems: string[]; scanned: string[] } {
  const problems: string[] = [];
  const scanned: string[] = [];
  const field = (label: string, value: unknown) => {
    problems.push(...scannedProblem(label, value));
    if (typeof value === 'string') scanned.push(value);
  };
  let doc: XNode;
  try {
    doc = new DOMParser({ onError: (level: string, msg: string) => { if (level !== 'warning') throw new Error(msg); } }).parseFromString(xml, 'text/xml') as unknown as XNode;
  } catch (error) {
    return { problems: [`not well-formed XML (${(error as Error).message.split('\n')[0]})`], scanned };
  }
  const suite = (doc as unknown as { documentElement?: XNode }).documentElement;
  let startUrls = 0;
  let testcases = 0;
  let testcaseElements = 0;
  const visit = (n: XNode) => {
    const parent = n.parentNode;
    if (n.nodeType === 1 && n.nodeName === 'testcase') {
      testcaseElements++;
      // A11Y-R82: EVERY testcase sits directly in the testsuite and carries its page URL as classname.
      if (parent?.nodeName !== 'testsuite') problems.push('testcase is not at its location (testsuite > testcase)');
      if (n.getAttribute!('classname') === null) problems.push(`testcase ${JSON.stringify(n.getAttribute!('name'))} has no classname field`);
    }
    if (n.nodeType === 1 && n.nodeName === 'failure' && parent?.nodeName === 'testcase') {
      const body = Array.from(n.childNodes).filter((c) => c.nodeType === 3).map((c) => c.nodeValue ?? '').join('');
      if (!/^- \S+ — /m.test(body)) problems.push('failure has no "- URL — …" page line field');
    }
    // A11Y-R82: processing instructions (<?xml-stylesheet href=…?>), DOCTYPE public/system ids and internal subset
    // are values too, like comments, CDATA and every attribute.
    if (n.nodeType === 7 || n.nodeType === 10) {
      const x = n as XNode & { target?: string; data?: string; publicId?: string; systemId?: string; internalSubset?: string; name?: string };
      for (const v of [x.target, x.data, x.name, x.publicId, x.systemId, x.internalSubset]) if (v) problems.push(...otherProblems(v, n.nodeType === 7 ? 'processing instruction' : 'doctype'));
    }
    if (n.nodeType === 1) {
      const suiteProperty = n.nodeName === 'property' && parent?.nodeName === 'properties' &&
        suite?.nodeName === 'testsuite' && parent.parentNode === suite;
      if (n.nodeName === 'property' && !suiteProperty) problems.push('property is not at its location (testsuite > properties > property)');
      for (const a of Array.from(n.attributes ?? [])) {
        const where = `<${n.nodeName} ${a.name}>`;
        if (suiteProperty && a.name === 'value' && n.getAttribute!('name') === 'startUrl') {
          startUrls++;
          field('startUrl property', a.value);
        } else if (n.nodeName === 'testcase' && parent?.nodeName === 'testsuite' && a.name === 'classname') {
          testcases++;
          field('testcase classname', a.value);
        } else problems.push(...otherProblems(a.value, where));
      }
    } else if (n.nodeType === 3 || n.nodeType === 4 || n.nodeType === 8) {
      const text = n.nodeValue ?? '';
      // Only a TEXT node of the failure carries fields/references (not a comment or CDATA section inside it).
      if (n.nodeType === 3 && parent?.nodeName === 'failure' && parent.parentNode?.nodeName === 'testcase') {
        // Guidance must end the failure body, including sibling comments and CDATA.
        const isLastChild = Array.from(parent.childNodes).at(-1) === n;
        const lines = text.split('\n');
        lines.forEach((line, i) => {
          const page = line.match(/^- (\S+) — (.*)$/);
          const guidance = isLastChild && i === lines.length - 1 ? line.match(/^ {2}guidance: (\S+)$/) : null;
          if (page) {
            field('failure page', page[1]);
            problems.push(...otherProblems(page[2]!, 'failure line'));
          } else if (guidance) {
            if (!AXE_HELP.test(guidance[1]!)) problems.push(`failure guidance: ${guidance[1]} (reference link is not a rule-help URL)`);
            else problems.push(...otherProblems(guidance[1]!, 'failure guidance', { reference: ['dequeuniversity.com'] }));
          } else problems.push(...otherProblems(line, `<${parent.nodeName}> text`));
        });
      } else problems.push(...otherProblems(text, `<${parent?.nodeName ?? '?'}> text`));
    }
    for (const c of Array.from(n.childNodes ?? [])) visit(c);
  };
  visit(doc);
  if (startUrls !== 1) problems.push(`expected 1 startUrl property field, found ${startUrls}`);
  if (testcases === 0) problems.push('no testcase classname field found');
  if (testcases !== testcaseElements) problems.push(`expected a classname field on each of ${testcaseElements} testcases, found ${testcases}`);
  const declared = suite?.getAttribute?.('tests');
  if (suite?.nodeName !== 'testsuite' || declared === null || Number(declared) !== testcaseElements) problems.push(`testsuite tests=${JSON.stringify(declared)} does not match ${testcaseElements} testcases`);
  return { problems: uniq(problems), scanned };
}

// ---------------------------------------------------------------------------------------------------------------
// JSON (JSON.parse + tree walk)
// ---------------------------------------------------------------------------------------------------------------

export type JsonKind = 'manifest' | 'axe' | 'scan' | 'sarif' | 'screenshot-checks' | 'generic';
type JsonSpec = {
  /** Normalised path → scanned field. `embedded` fields hold a scanned URL inside a known string shape. */
  scanned: Record<string, 'url' | 'fingerprint' | 'message' | 'artifact' | 'logical'>;
  /** Normalised path → reference hosts. */
  reference: Record<string, readonly string[]>;
  /** Paths that must exist; `[]` = for every element of that (non-empty) array, `[]*` = for every element of that
   * array, which may be empty (a page without findings). */
  required: string[];
  /** A11Y-R82 count checks: [array path, number path]; the array must have exactly that many entries. */
  counts?: [string, string][];
};
// A11Y-R82: JSON paths are ARRAYS of keys (with ARR for "any array element"), never joined strings, so a literal key
// named "native.violations[].helpUrl" is one key and cannot inherit the nested reference or scanned exception.
const ARR = Symbol('[]');
const ARR_OPT = Symbol('[]*');
type Seg = string | typeof ARR | typeof ARR_OPT;
/** Parse a spec path ("$.a.b[].c", "$.x[]*.y"); spec keys never contain ".", "[" or "]". */
const specPath = (p: string): Seg[] => [...p.slice(1).matchAll(/\.([^.[\]*]+)|\[\](\*)?/g)].map((m) => m[1] ?? (m[2] ? ARR_OPT : ARR));
const samePath = (a: readonly Seg[], b: readonly Seg[]) => a.length === b.length && a.every((x, i) => x === b[i] || (x === ARR_OPT && b[i] === ARR) || (x === ARR && b[i] === ARR_OPT));
const parsedTables = new WeakMap<object, [Seg[], unknown][]>();
const lookup = <T>(table: Record<string, T>, segs: readonly Seg[]): T | undefined => {
  let parsed = parsedTables.get(table);
  if (!parsed) parsedTables.set(table, (parsed = Object.entries(table).map(([p, v]) => [specPath(p), v])));
  for (const [p, v] of parsed) if (samePath(p, segs)) return v as T;
  return undefined;
};
const getPath = (v: unknown, segs: readonly Seg[]): unknown => segs.reduce<unknown>((x, k) => (x && typeof x === 'object' && typeof k === 'string' && Object.hasOwn(x, k) ? (x as Record<string, unknown>)[k] : undefined), v);
const AXE_GROUPS = ['violations', 'passes', 'incomplete', 'inapplicable'];
const UA = ['a11ygate.vercel.app'];
const JSON_SPECS: Record<Exclude<JsonKind, 'generic'>, JsonSpec> = {
  manifest: {
    scanned: { '$.scope.startUrl': 'url', '$.scope.origin': 'url', '$.scope.pages[].url': 'url' }, reference: {},
    required: ['$.scope.startUrl', '$.scope.origin', '$.scope.pages[].url'], counts: [['$.scope.pages', '$.scope.pagesScanned']],
  },
  axe: {
    scanned: { '$[].url': 'url', '$[].native.url': 'url', '$[].findings[].url': 'url', '$[].findings[].compatibility.url': 'url' },
    reference: {
      ...Object.fromEntries(AXE_GROUPS.map((g) => [`$[].native.${g}[].helpUrl`, ['dequeuniversity.com']])),
      '$[].findings[].helpUrl': ['dequeuniversity.com'], '$[].findings[].compatibility.helpUrl': ['dequeuniversity.com'],
      '$[].native.testEnvironment.userAgent': UA,
    },
    required: ['$[].url', '$[].native.url', '$[].findings[]*.url', '$[].findings[]*.compatibility.url'],
  },
  scan: {
    scanned: {
      '$.startUrl': 'url', '$.origin': 'url', '$.pages[].url': 'url', '$.pages[].finalUrl': 'url', '$.findings[].pageUrl': 'url',
      '$.results[].url': 'url', '$.sharedComponentGroups[].pages[]': 'url', '$.sharedComponentGroups[].examples[].pageUrl': 'url',
      '$.findings[].baselineFingerprint': 'fingerprint',
    },
    reference: {
      '$.findings[].helpUrl': ['dequeuniversity.com'], ...Object.fromEntries(AXE_GROUPS.map((g) => [`$.results[].${g}[].helpUrl`, ['dequeuniversity.com']])),
      '$.options.userAgent': UA, '$.results[].scanConfig.userAgent': UA, '$.results[].testEnvironment.userAgent': UA,
    },
    required: ['$.startUrl', '$.origin', '$.pages[].url', '$.pages[].finalUrl', '$.findings[]*.pageUrl', '$.results[].url'],
    counts: [['$.pages', '$.counts.pagesScanned'], ['$.results', '$.counts.pagesScanned'], ['$.findings', '$.counts.findings']],
  },
  sarif: {
    scanned: {
      '$.runs[].properties.startUrl': 'url', '$.runs[].results[].properties.pageUrl': 'url', '$.runs[].results[].message.text': 'message',
      '$.runs[].results[].fingerprints.a11ygate': 'fingerprint', '$.runs[].results[].partialFingerprints.a11ygate': 'fingerprint',
      '$.runs[].results[].locations[].physicalLocation.artifactLocation.uri': 'artifact',
      '$.runs[].results[].locations[].logicalLocations[].fullyQualifiedName': 'logical', '$.runs[].results[].locations[].logicalLocations[].name': 'logical',
    },
    reference: {
      '$.$schema': ['json.schemastore.org'], '$.runs[].tool.driver.informationUri': ['a11ygate.vercel.app'],
      '$.runs[].tool.driver.rules[].helpUri': ['dequeuniversity.com'], '$.runs[].taxonomies[].informationUri': ['www.w3.org'],
    },
    required: ['$.runs[].properties.startUrl', '$.runs[].results[]*.properties.pageUrl', '$.runs[].results[]*.message.text'],
  },
  'screenshot-checks': { scanned: { '$.startUrl': 'url' }, reference: {}, required: [] },
};
/** Generic JSON (a JSON file that is not one of the sample types): fields by KEY name. */
export const SCANNED_KEYS: ReadonlySet<string> = new Set(['url', 'startUrl', 'pageUrl', 'finalUrl', 'origin', 'page', 'targetUrl', 'scannedUrl', 'siteUrl']);
export const REFERENCE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  helpUrl: ['dequeuniversity.com'], helpUri: ['dequeuniversity.com'], $schema: ['json.schemastore.org'],
  informationUri: ['a11ygate.vercel.app', 'www.w3.org'], userAgent: UA,
};
const UA_SHAPE = /^Mozilla\/5\.0 (?:\(compatible; )?A11yGate(?:\/[0-9.]+)?;? \(?\+https:\/\/a11ygate\.vercel\.app\)?[^/:]*$/;

/** Problems in a parsed JSON sample of `kind`, plus the scanned values found. */
export function jsonHostCheck(value: unknown, kind: JsonKind = 'generic'): { problems: string[]; scanned: string[] } {
  const spec = kind === 'generic' ? undefined : JSON_SPECS[kind];
  const problems: string[] = [];
  const scanned: string[] = [];
  const scannedValue = (path: string, v: unknown) => {
    if (!isScannedOk(v)) problems.push(`${path}: ${typeof v === 'string' ? v : `<non-string ${JSON.stringify(v)}>`}`);
    if (typeof v === 'string') scanned.push(v);
  };
  const embedded = (shape: string, path: string, v: unknown, parent: Record<string, unknown>) => {
    if (typeof v !== 'string') return problems.push(`${path}: <non-string ${JSON.stringify(v)}>`);
    if (shape === 'fingerprint') {
      let fp: unknown;
      try {
        fp = JSON.parse(v);
      } catch {
        fp = undefined;
      }
      if (!Array.isArray(fp)) return problems.push(`${path}: ${v}`);
      scannedValue(`${path}[0]`, fp[0]);
      problems.push(...otherProblems(JSON.stringify(fp.slice(1)), path));
    } else if (shape === 'message') {
      const m = v.match(/^([\s\S]*) on (\S+)$/);
      if (!m) return problems.push(...otherProblems(v, path));
      scannedValue(path, m[2]);
      problems.push(...otherProblems(m[1]!, path));
    } else if (shape === 'artifact') {
      if (!/^a11ygate-pages\/127\.0\.0\.1-4173\/[A-Za-z0-9._~\/-]*$/.test(v)) problems.push(`${path}: ${v}`);
    } else if (shape === 'logical') {
      if (parent.kind === 'url') scannedValue(path, v);
      else problems.push(...otherProblems(v, path));
    }
  };
  const walk = (v: unknown, path: string, segs: readonly Seg[], key: string | undefined, parent: Record<string, unknown> | undefined) => {
    const shape = spec ? lookup(spec.scanned, segs) : key !== undefined && SCANNED_KEYS.has(key) ? 'url' : undefined;
    if (shape === 'url') return scannedValue(path, v);
    if (shape) return embedded(shape, path, v, parent ?? {});
    const reference = spec ? lookup(spec.reference, segs) : key !== undefined && Object.hasOwn(REFERENCE_FIELDS, key) ? REFERENCE_FIELDS[key] : undefined;
    if (typeof v === 'string') {
      if (reference && key === 'userAgent' && spec && !UA_SHAPE.test(v)) problems.push(`${path}: ${v} (not the A11yGate user agent)`);
      problems.push(...otherProblems(v, path, { reference }));
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, [...segs, ARR], key, parent));
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        problems.push(...otherProblems(k, `${path} (key)`));
        walk(x, `${path}${/^[A-Za-z_$][\w$]*$/.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`}`, [...segs, k], k, v as Record<string, unknown>);
      }
    }
  };
  walk(value, '$', [], undefined, undefined);
  for (const req of spec?.required ?? []) {
    // Expand `[]` / `[]*` over the real arrays: EVERY element must have the field at its exact (key-array) path.
    const segs = specPath(req);
    const expand = (v: unknown, i: number, path: string) => {
      if (i === segs.length) return;
      const s = segs[i]!;
      if (s === ARR || s === ARR_OPT) {
        if (!Array.isArray(v) || (s === ARR && v.length === 0)) problems.push(`${path}: missing scanned field (expected ${s === ARR ? 'a non-empty ' : 'an '}array for ${req})`);
        else v.forEach((x, j) => expand(x, i + 1, `${path}[${j}]`));
        return;
      }
      if (!v || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, s)) problems.push(`${path}.${s}: missing scanned field`);
      else expand((v as Record<string, unknown>)[s], i + 1, `${path}.${s}`);
    };
    expand(value, 0, '$');
  }
  for (const [arrPath, numPath] of spec?.counts ?? []) {
    const arr = getPath(value, specPath(arrPath));
    const n = getPath(value, specPath(numPath));
    if (!Array.isArray(arr) || typeof n !== 'number' || arr.length !== n) {
      problems.push(`${arrPath}: expected ${numPath} (${JSON.stringify(n)}) entries, found ${Array.isArray(arr) ? arr.length : 'no array'}`);
    }
  }
  return { problems: uniq(problems), scanned };
}

/** Problems in a parsed JSON value (generic: scanned/reference fields by key name). */
export const jsonHostProblems = (value: unknown, kind: JsonKind = 'generic') => jsonHostCheck(value, kind).problems;

// ---------------------------------------------------------------------------------------------------------------
// Files and the evidence pack
// ---------------------------------------------------------------------------------------------------------------

export type FileKind = { type: 'html'; kind: HtmlKind } | { type: 'md'; kind: MarkdownKind } | { type: 'junit' } | { type: 'json'; kind: JsonKind } | { type: 'text' };
/** File type by sample path (`evidence-pack-sample.zip!/<entry>` for pack entries). */
export function fileKind(name: string): FileKind {
  const inPack = name.includes('!/');
  const base = name.replace(/^.*[/!]/, '');
  if (base === 'a11ygate-scan.html' || (base === 'report.html' && !inPack)) return { type: 'html', kind: 'report-v2' };
  if (base === 'report.html') return { type: 'html', kind: 'evidence-report' };
  if (/\.html?$/i.test(base)) return { type: 'html', kind: 'fragment' };
  if (base === 'a11ygate-scan.md') return { type: 'md', kind: 'scan' };
  if (base === 'report.md') return { type: 'md', kind: 'evidence-report' };
  if (/\.junit\.xml$/.test(base)) return { type: 'junit' };
  if (base === 'manifest.json') return { type: 'json', kind: 'manifest' };
  if (/(?:^|!\/)engines\/axe\.json$/.test(name)) return { type: 'json', kind: 'axe' };
  if (base === 'a11ygate-scan.json') return { type: 'json', kind: 'scan' };
  if (/\.sarif$/.test(base)) return { type: 'json', kind: 'sarif' };
  if (base === 'screenshot-checks.json') return { type: 'json', kind: 'screenshot-checks' };
  if (/\.json$/i.test(base)) return { type: 'json', kind: 'generic' };
  return { type: 'text' };
}

function fileCheck(name: string, data: Uint8Array | string): { problems: string[]; scanned: string[] } {
  if (/\.png$/i.test(name)) return { problems: [`${name}: PNG screenshots are out of scope for the host check (only the SAMPLE marking is checked)`], scanned: [] };
  const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
  const kind = fileKind(name);
  let result: { problems: string[]; scanned: string[] };
  if (kind.type === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return { problems: [`${name}: not valid JSON (${(error as Error).message})`], scanned: [] };
    }
    const r = jsonHostCheck(parsed, kind.kind);
    return { problems: r.problems.map((p) => `${name} ${p}`), scanned: r.scanned };
  }
  if (kind.type === 'html') result = htmlHostProblems(text, kind.kind);
  else if (kind.type === 'md') result = markdownHostProblems(text, kind.kind);
  else if (kind.type === 'junit') result = junitHostProblems(text);
  else result = { problems: textHostProblems(text), scanned: [] };
  return { problems: result.problems.map((p) => `${name}: ${p}`), scanned: result.scanned };
}

/** Host problems of one named sample file / zip entry, checked by its parsed structure. */
export const fileHostProblems = (name: string, data: Uint8Array | string): string[] => fileCheck(name, data).problems;

export type Entry = { path: string; data: Uint8Array };
export const PACK_ENTRIES = ['manifest.json', 'report.md', 'report.html', 'engines/axe.json', 'scan/a11ygate-scan.html', 'scan/a11ygate-scan.json', 'scan/a11ygate-scan.junit.xml', 'scan/a11ygate-scan.md', 'scan/a11ygate-scan.sarif'];

export const readZipEntries = (zip: Uint8Array): { path: string; data: Buffer }[] =>
  readZip(zip).map((e) => ({ path: e.path, data: Buffer.from(e.data) }));

/** Every scanned page / target URL of the evidence pack: the values of the fixed scanned fields of every entry, plus
 * the per-result fields of engines/axe.json. Throws if an expected entry or the axe result url is missing. */
export function scannedUrls(entries: readonly Entry[]): string[] {
  const get = (name: string) => {
    const entry = entries.find((e) => e.path === name);
    if (!entry) throw new Error(`evidence pack has no ${name}`);
    return entry.data;
  };
  const axe = JSON.parse(Buffer.from(get('engines/axe.json')).toString('utf8'));
  if (!Array.isArray(axe) || axe.length === 0) throw new Error('engines/axe.json has no axe results');
  axe.forEach((result, i) => {
    if (typeof result?.url !== 'string' || result.url.length === 0) throw new Error(`missing scanned URL at engines/axe.json[${i}].url`);
  });
  const urls: string[] = [];
  for (const name of ['engines/axe.json', 'scan/a11ygate-scan.json', 'scan/a11ygate-scan.sarif', 'scan/a11ygate-scan.junit.xml', 'scan/a11ygate-scan.md', 'scan/a11ygate-scan.html', 'report.md', 'report.html', 'manifest.json']) {
    urls.push(...fileCheck(`evidence-pack-sample.zip!/${name}`, get(name)).scanned);
  }
  return urls;
}

/** All host problems of an evidence pack: every entry (incl. engines/axe.json) by structure, plus the scanned URLs. */
export function evidencePackHostProblems(zip: Uint8Array | readonly Entry[]): string[] {
  const entries = zip instanceof Uint8Array ? readZipEntries(zip) : zip;
  if (entries.length === 0) return ['evidence pack has no entries'];
  const problems = entries.flatMap((e) => fileHostProblems(`evidence-pack-sample.zip!/${e.path}`, e.data));
  for (const e of entries) if (!PACK_ENTRIES.includes(e.path)) problems.push(`evidence pack has an unexpected entry ${e.path} (no field list for it)`);
  try {
    const urls = scannedUrls(entries);
    if (urls.length < 5) problems.push(`only ${urls.length} scanned URLs extracted`);
    for (const u of urls) if (!isScannedOk(u)) problems.push(`scanned URL not on ${SAMPLE_HOST}: ${u}`);
  } catch (error) {
    problems.push((error as Error).message);
  }
  return problems;
}
