/**
 * Weak accessible text (advisory). A deterministic, text-only heuristic that flags accessible names
 * that look like placeholders or generic words ("image", "click here", "img_1234.png", "TODO", "...").
 *
 * Advisory only: it never changes a verdict, an exit code, SARIF/JUnit results or new/fixed/still-open
 * counts. No model, network or environment access. It reads text only and cannot judge what an image
 * shows or what the surrounding page says, so a human confirms each warning.
 *
 * Conservative by design: only whole-name matches against a short closed English list (plus file-name
 * and "no letters or digits" patterns). Text in other languages is never flagged for being non-English:
 * letters and digits are matched with Unicode classes, and the word lists only contain English words.
 * See docs/weak-text-warning.md.
 */

/** axe rules whose violation means "this element has no usable accessible name". */
export const WEAK_TEXT_RULES: readonly string[] = [
  'area-alt', 'aria-command-name', 'aria-dialog-name', 'aria-input-field-name', 'aria-meter-name', 'aria-progressbar-name',
  'aria-toggle-field-name', 'aria-tooltip-name', 'aria-treeitem-name', 'button-name', 'frame-title', 'image-alt',
  'input-button-name', 'input-image-alt', 'label', 'link-name', 'object-alt', 'role-img-alt', 'select-name', 'summary-name',
  'svg-img-alt',
];
const RULES = new Set(WEAK_TEXT_RULES);

export const WEAK_TEXT_NOTICE = 'Advisory only: this section never changes the verdict, exit code or counts. A deterministic text heuristic flagged accessible names that look like placeholders or generic words. It reads text only and cannot judge images, visual design or page context, so a person should confirm each item.';

export type WeakTextKind = 'generic' | 'vague-link' | 'placeholder' | 'file-name' | 'no-letters' | 'element-type';

/** One-line "why" per kind; shown in the report. */
export const WEAK_TEXT_WHY: Record<WeakTextKind, string> = {
  generic: 'a generic word that names the kind of element, not its content or purpose',
  'vague-link': 'vague on its own; it does not say where the link goes or what the control does',
  placeholder: 'looks like placeholder or test text left in place of a real name',
  'file-name': 'looks like a file name, not a description',
  'no-letters': 'has no letters or digits, so assistive technology announces symbols or nothing useful',
  'element-type': 'repeats the element type or role, which assistive technology already announces',
};

/** Whole-name matches (after lower-casing, collapsing spaces and trimming end punctuation). */
const GENERIC = new Set([
  'image', 'images', 'img', 'picture', 'pic', 'photo', 'photograph', 'graphic', 'icon', 'logo', 'thumbnail', 'spacer',
  'button', 'btn', 'link', 'hyperlink', 'input', 'field', 'text field', 'textbox', 'text box', 'form field', 'dropdown',
  'drop down', 'element', 'svg', 'iframe', 'frame', 'object', 'graphic image', 'image link', 'link image', 'icon image',
  'image icon', 'alt', 'alt text', 'aria label', 'aria-label',
]);
const VAGUE = new Set([
  'click here', 'here', 'click', 'click me', 'more', 'read more', 'learn more', 'see more', 'more info', 'more information',
  'this', 'this link', 'link here', 'go here', 'tap here', 'press here', 'continue reading',
]);
const PLACEHOLDER = new Set([
  'todo', 'to do', 'tbd', 'tbc', 'fixme', 'xxx', 'placeholder', 'untitled', 'no title', 'test', 'testing', 'test test',
  'asdf', 'asdfgh', 'asdfghjkl', 'qwerty', 'foo', 'foobar', 'dummy', 'sample text', 'lorem', 'lorem ipsum',
  'n/a', 'null', 'undefined', 'nan', 'changeme', 'change me',
]);
/** Patterns that may appear inside a longer name. All are clearly placeholder phrasing. */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /\blorem ipsum\b/,
  /^(todo|fixme|tbd|xxx)\s*[:(]/,
  /\btodo\(a11ygate\)/,
  /\b(insert|add|enter|put|your|write)( an?| the)? (alt( text)?|label|description|caption|title|name)( text)? here\b/,
  /\b(alt text|description|label|caption) (goes )?here\b/,
  /^(image|img|alt|label) (placeholder|missing|tbd|todo)$/,
  /^untitled[-_ ]?\d*$/,
];
const FILE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico|tiff?|heic)$/i;
const CAMERA_NAME = /^(img|image|dsc|dscn|dscf|dcim|pxl|pic|photo|screenshot|screen shot|capture|untitled|file|banner|hero|icon|logo)[-_ ]?\d{2,}[\w-]*$/i;
const HASHY = /^[a-f0-9]{16,}$/i;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Implicit role words per tag, used for "name equals its element type". */
const TAG_WORDS: Record<string, string[]> = {
  a: ['link', 'anchor'], area: ['area', 'link'], button: ['button'], img: ['img', 'image'], input: ['input'],
  select: ['select', 'combobox', 'listbox'], svg: ['svg', 'graphic'], iframe: ['iframe', 'frame'], frame: ['frame'],
  object: ['object'], summary: ['summary'], textarea: ['textarea'],
};

export function normalizeName(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export type WeakTextContext = { tag?: string; role?: string; src?: string };

/**
 * Returns why `text` is weak, or null when it looks fine (or is empty: a missing name is axe's job, and
 * alt="" is a legitimate decorative marker). Whole-name matching keeps "Read more about pricing",
 * "Search", "Add to cart", "Close" and "Menu" unflagged.
 */
export function weakTextReason(text: string, context: WeakTextContext = {}): WeakTextKind | null {
  const name = normalizeName(text);
  if (!name) return null;
  if (!LETTER_OR_DIGIT.test(name)) return 'no-letters';
  const lower = name.toLowerCase();
  const bare = lower.replace(/^[\s"'“”‘’«»([{]+|[\s"'“”‘’«»)\]}.,:;!?…]+$/gu, '').replace(/\s+/g, ' ');
  if (!bare) return 'no-letters';
  const tag = context.tag?.toLowerCase();
  const role = context.role?.toLowerCase();
  if ((tag && (TAG_WORDS[tag] ?? [tag]).includes(bare)) || (role && bare === role)) return 'element-type';
  if (PLACEHOLDER.has(bare) || PLACEHOLDER_PATTERNS.some((re) => re.test(bare))) return 'placeholder';
  if (VAGUE.has(bare)) return 'vague-link';
  if (GENERIC.has(bare)) return 'generic';
  if (FILE_EXT.test(bare) && !/\s/.test(bare)) return 'file-name';
  if (CAMERA_NAME.test(bare) || HASHY.test(bare)) return 'file-name';
  if (context.src) {
    const file = decodeSafe(context.src.split(/[?#]/)[0]!.split('/').pop() ?? '').toLowerCase();
    const stem = file.replace(/\.[a-z0-9]{2,5}$/, '');
    if (file && (bare === file || (stem.length > 2 && bare === stem))) return 'file-name';
  }
  return null;
}

function decodeSafe(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

// ---------------------------------------------------------------------------------------------
// Reading a candidate accessible name from an axe node's `html` snippet (regex only, no DOM).

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (match, code: string) => {
    const lower = code.toLowerCase();
    if (lower in ENTITIES) return ENTITIES[lower]!;
    if (lower.startsWith('#x')) return safeChar(parseInt(lower.slice(2), 16), match);
    if (lower.startsWith('#')) return safeChar(parseInt(lower.slice(1), 10), match);
    return match;
  });
}
function safeChar(code: number, fallback: string): string {
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

function attributes(startTag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const body = startTag.replace(/^<[^\s/>]+/, '').replace(/\/?>$/, '');
  for (const m of body.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const key = m[1]!.toLowerCase();
    if (!(key in attrs)) attrs[key] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function visibleText(inner: string): string {
  const withoutHidden = inner
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<([a-z][\w-]*)\b[^>]*\baria-hidden\s*=\s*["']?true["']?[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  // An <img> inside a link/button contributes its alt to the name.
  const withAlt = withoutHidden.replace(/<img\b[^>]*>/gi, (tag) => ` ${attributes(tag).alt ?? ''} `);
  return normalizeName(decodeEntities(withAlt.replace(/<[^>]*>/g, ' ')));
}

export type SnippetName = { text: string; tag: string; role?: string; src?: string; source: string };

/**
 * Best-effort accessible name from a snippet. Returns null when the name cannot be read from the
 * snippet alone (aria-labelledby, <label for>, document title, truncated markup), so the checker stays
 * quiet when unsure.
 */
export function accessibleTextFromHtml(html: string): SnippetName | null {
  const source = String(html ?? '').trim();
  const start = /^<([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(source);
  if (!start) return null;
  const tag = start[1]!.toLowerCase();
  if (tag === 'html' || tag === 'head' || tag === 'body') return null;
  const attrs = attributes(start[0]);
  const role = attrs.role?.trim().split(/\s+/)[0]?.toLowerCase() || undefined;
  const base = { tag, ...(role ? { role } : {}), ...(attrs.src ? { src: attrs.src } : {}) };
  if (attrs['aria-labelledby']?.trim()) return null;
  if (attrs['aria-label']?.trim()) return { ...base, text: attrs['aria-label'], source: 'aria-label' };
  if ((tag === 'img' || tag === 'area' || (tag === 'input' && attrs.type?.toLowerCase() === 'image')) && attrs.alt !== undefined) {
    return attrs.alt.trim() ? { ...base, text: attrs.alt, source: 'alt' } : null;
  }
  if (tag === 'input' && ['button', 'submit', 'reset'].includes(attrs.type?.toLowerCase() ?? '') && attrs.value?.trim()) {
    return { ...base, text: attrs.value, source: 'value' };
  }
  const voidish = /^(img|input|area|iframe|frame|select|textarea|object|embed)$/.test(tag);
  if (!voidish) {
    const closing = source.toLowerCase().lastIndexOf(`</${tag}`);
    // Truncated snippets (axe shortens long markup) are skipped: the visible text may be incomplete.
    if (closing >= start[0].length) {
      const inner = source.slice(start[0].length, closing);
      if (tag === 'svg') {
        const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(inner)?.[1];
        if (title && visibleText(title)) return { ...base, text: visibleText(title), source: 'svg title' };
      } else {
        const text = visibleText(inner);
        if (text) return { ...base, text, source: 'text' };
      }
    }
  }
  if (attrs.title?.trim()) return { ...base, text: attrs.title, source: 'title' };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Collection for the gate report.

export type WeakTextWarning = {
  /** reported: the element axe currently reports; fixed: a baseline finding that is now gone and the element passes. */
  scope: 'reported' | 'fixed';
  ruleId: string;
  url: string;
  path: string;
  selector: string;
  fingerprint: string;
  text: string;
  source: string;
  kind: WeakTextKind;
  why: string;
};

type FindingLike = { ruleId: string; url: string; path: string; selector: string; html: string; fingerprint: string };
export type PassNode = { ruleId: string; url: string; selector: string; html: string };

function check(scope: WeakTextWarning['scope'], f: { ruleId: string; url: string; path: string; selector: string; fingerprint: string }, html: string): WeakTextWarning | null {
  const name = accessibleTextFromHtml(html);
  if (!name) return null;
  const kind = weakTextReason(name.text, name);
  if (!kind) return null;
  return { scope, ruleId: f.ruleId, url: f.url, path: f.path, selector: f.selector, fingerprint: f.fingerprint, text: normalizeName(name.text).slice(0, 120), source: name.source, kind, why: WEAK_TEXT_WHY[kind] };
}

/**
 * Advisory warnings for name-type rules. `reported` = new + still-open findings; `fixed` = baseline findings
 * no longer reported; `passes` = name-rule pass nodes from the current axe JSON (see namePassNodes).
 * `fingerprintOf` must be the gate's own fingerprint function so a fixed finding maps to the same element.
 */
export function collectWeakText(input: {
  reported: readonly FindingLike[];
  fixed: readonly FindingLike[];
  passes: readonly PassNode[];
  fingerprintOf: (ruleId: string, selector: string, url: string) => string;
}): WeakTextWarning[] {
  const out: WeakTextWarning[] = [];
  for (const f of input.reported) {
    if (!RULES.has(f.ruleId)) continue;
    const w = check('reported', f, f.html);
    if (w) out.push(w);
  }
  const passByFingerprint = new Map<string, PassNode>();
  for (const p of input.passes) {
    const key = input.fingerprintOf(p.ruleId, p.selector, p.url);
    if (!passByFingerprint.has(key)) passByFingerprint.set(key, p);
  }
  for (const f of input.fixed) {
    if (!RULES.has(f.ruleId)) continue;
    const pass = passByFingerprint.get(f.fingerprint);
    if (!pass) continue;
    const w = check('fixed', f, pass.html);
    if (w) out.push(w);
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.ruleId.localeCompare(b.ruleId) || a.selector.localeCompare(b.selector) || a.scope.localeCompare(b.scope));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Name-rule `passes` nodes from raw axe JSON documents (one result, an array, or a { results } envelope).
 * Lenient and side-effect free: anything malformed is ignored, so the gate's own parsing and validation
 * are unchanged. `passes` is optional; axe-core and @axe-core/playwright include it by default.
 */
export function namePassNodes(documents: readonly { text: string }[]): PassNode[] {
  const out: PassNode[] = [];
  for (const document of documents) {
    let parsed: unknown;
    try { parsed = JSON.parse(String(document.text).replace(/^﻿/, '')); } catch { continue; }
    if (isRecord(parsed) && !Array.isArray(parsed.violations) && Array.isArray(parsed.results)) parsed = parsed.results;
    for (const result of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!isRecord(result) || typeof result.url !== 'string' || !Array.isArray(result.passes)) continue;
      for (const rule of result.passes) {
        if (!isRecord(rule) || typeof rule.id !== 'string' || !RULES.has(rule.id) || !Array.isArray(rule.nodes)) continue;
        for (const node of rule.nodes) {
          if (!isRecord(node) || typeof node.html !== 'string' || !Array.isArray(node.target)) continue;
          const parts = node.target.map((part) => Array.isArray(part) ? part.map(String).join(' ') : typeof part === 'string' ? part : '');
          if (!parts.length || parts.some((part) => !part.trim())) continue;
          out.push({ ruleId: rule.id, url: result.url, selector: parts.join(' '), html: node.html });
        }
      }
    }
  }
  return out;
}
