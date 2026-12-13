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

/** At most this many rows are rendered in Markdown (the summary, the PR comment and CLI stdout). */
export const WEAK_TEXT_MAX_ROWS = 25;
/** At most this many warnings are kept in the JSON result; the rest are counted in `omitted`. */
export const WEAK_TEXT_MAX_JSON = 200;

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

/**
 * Whole-name matches (after lower-casing, collapsing spaces and trimming end punctuation), grouped by the
 * element kind they describe. A word that names a kind is only weak on an element of that kind (or when the
 * element is unknown): "Photo" on a camera-mode button, "Link" in an editor toolbar or "Input" on a source
 * selector are purpose labels, while "photo" as an image's alt or "link" as a link's text are not.
 */
type ElementKind = 'image' | 'button' | 'link' | 'field';
const GENERIC_BY_KIND: ReadonlyMap<ElementKind, ReadonlySet<string>> = new Map<ElementKind, ReadonlySet<string>>([
  ['image', new Set(['image', 'images', 'img', 'picture', 'pic', 'photo', 'photograph', 'graphic', 'icon', 'logo', 'thumbnail',
    'graphic image', 'icon image', 'image icon'])],
  ['button', new Set(['button', 'btn'])],
  ['link', new Set(['link', 'hyperlink', 'image link', 'link image'])],
  ['field', new Set(['field', 'text field', 'textbox', 'text box', 'form field', 'dropdown', 'drop down'])],
]);
/** Weak on any element. */
const GENERIC_ANY = new Set(['spacer', 'element', 'svg', 'iframe', 'object', 'alt', 'alt text', 'aria label', 'aria-label']);
const VAGUE = new Set([
  'click here', 'here', 'click', 'click me', 'more', 'read more', 'learn more', 'see more', 'more info', 'more information',
  'this', 'this link', 'link here', 'go here', 'tap here', 'press here', 'continue reading',
]);
const PLACEHOLDER = new Set([
  'todo', 'to do', 'tbd', 'tbc', 'fixme', 'xxx', 'placeholder', 'untitled', 'no title', 'test', 'testing', 'test test',
  'asdf', 'asdfgh', 'asdfghjkl', 'qwerty', 'foo', 'foobar', 'dummy', 'sample text', 'lorem', 'lorem ipsum',
  'n/a', 'null', 'undefined', 'nan', 'changeme', 'change me',
]);
/**
 * Phrase patterns: a name that starts with a placeholder marker ("TODO:", "lorem ipsum dolor") or contains
 * template phrasing ("insert alt text here"). "Lorem Ipsum generator" is not matched.
 */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^lorem ipsum dolor\b/,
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
/** A stem that looks machine-made: it has a digit or a file-name separator. "Café" from cafe.jpg is not one. */
const FILE_STEM = /[\d_.-]/;

/** Implicit role words per tag, used for "name equals its element type". A Map, so tag names such as
 * "constructor" never reach Object.prototype. */
const TAG_WORDS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ['a', ['link', 'anchor']], ['area', ['area', 'link']], ['button', ['button']], ['img', ['img', 'image']], ['input', ['input']],
  ['select', ['select', 'combobox', 'listbox']], ['svg', ['svg', 'graphic']], ['iframe', ['iframe', 'frame']], ['frame', ['frame']],
  ['object', ['object']], ['summary', ['summary']], ['textarea', ['textarea']],
]);

const KIND_BY_TAG: ReadonlyMap<string, ElementKind> = new Map<string, ElementKind>([
  ['img', 'image'], ['svg', 'image'], ['object', 'image'], ['picture', 'image'], ['canvas', 'image'],
  ['a', 'link'], ['area', 'link'], ['button', 'button'], ['summary', 'button'],
  ['input', 'field'], ['select', 'field'], ['textarea', 'field'],
]);
const KIND_BY_ROLE: ReadonlyMap<string, ElementKind> = new Map<string, ElementKind>([
  ['img', 'image'], ['image', 'image'], ['graphics-document', 'image'], ['graphics-symbol', 'image'],
  ['link', 'link'], ['button', 'button'], ['menuitem', 'button'], ['tab', 'button'], ['switch', 'button'],
  ['textbox', 'field'], ['searchbox', 'field'], ['combobox', 'field'], ['listbox', 'field'], ['spinbutton', 'field'],
]);

function elementKind(context: WeakTextContext): ElementKind | null {
  if (context.kind) return context.kind;
  const role = context.role?.toLowerCase();
  if (role && KIND_BY_ROLE.has(role)) return KIND_BY_ROLE.get(role)!;
  const tag = context.tag?.toLowerCase();
  if (!tag) return null;
  if (tag === 'input') {
    const type = context.type?.toLowerCase() ?? '';
    if (type === 'image') return 'image';
    if (['button', 'submit', 'reset'].includes(type)) return 'button';
  }
  return KIND_BY_TAG.get(tag) ?? null;
}

export function normalizeName(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export type WeakTextContext = {
  tag?: string;
  role?: string;
  src?: string;
  /** input type, used to tell image/button inputs from fields. */
  type?: string;
  /** Overrides tag/role, e.g. 'image' when a link's whole name is the alt of an image inside it. */
  kind?: ElementKind;
};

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
  const tag = typeof context.tag === 'string' ? context.tag.toLowerCase() : undefined;
  const role = typeof context.role === 'string' ? context.role.toLowerCase() : undefined;
  if ((tag && (TAG_WORDS.get(tag) ?? [tag]).includes(bare)) || (role && bare === role)) return 'element-type';
  if (PLACEHOLDER.has(bare) || PLACEHOLDER_PATTERNS.some((re) => re.test(bare))) return 'placeholder';
  if (VAGUE.has(bare)) return 'vague-link';
  if (GENERIC_ANY.has(bare)) return 'generic';
  const kind = elementKind(context);
  for (const [wordKind, words] of GENERIC_BY_KIND) {
    if ((kind === null || kind === wordKind) && words.has(bare)) return 'generic';
  }
  if (FILE_EXT.test(bare) && !/\s/.test(bare)) return 'file-name';
  if (CAMERA_NAME.test(bare) || HASHY.test(bare)) return 'file-name';
  if (typeof context.src === 'string' && context.src) {
    const file = decodeSafe(context.src.split(/[?#]/)[0]!.split('/').pop() ?? '').toLowerCase();
    const stem = file.replace(/\.[a-z0-9]{2,5}$/, '');
    if (file && (bare === file || (stem.length > 2 && FILE_STEM.test(stem) && bare === stem))) return 'file-name';
  }
  return null;
}

function decodeSafe(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

// ---------------------------------------------------------------------------------------------
// Reading a candidate accessible name from an axe node's `html` snippet (regex only, no DOM).

const ENTITIES: ReadonlyMap<string, string> = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' '], ['#39', "'"]]);
function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (match, code: string) => {
    const lower = code.toLowerCase();
    const named = ENTITIES.get(lower);
    if (named !== undefined) return named;
    if (lower.startsWith('#x')) return safeChar(parseInt(lower.slice(2), 16), match);
    if (lower.startsWith('#')) return safeChar(parseInt(lower.slice(1), 10), match);
    return match;
  });
}
function safeChar(code: number, fallback: string): string {
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

type Attributes = { get(key: string): string | undefined };
function attributes(startTag: string): Attributes {
  const attrs = new Map<string, string>();
  const body = startTag.replace(/^<[^\s/>]+/, '').replace(/\/?>$/, '');
  for (const m of body.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const key = m[1]!.toLowerCase();
    if (!attrs.has(key)) attrs.set(key, decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return attrs;
}

/** Inner elements whose contribution to the name a snippet cannot resolve: embedded controls, scripts,
 * templates, slots and nested graphics. */
const UNRESOLVED_TAGS = new Set(['input', 'select', 'textarea', 'object', 'iframe', 'embed', 'slot', 'canvas', 'svg', 'math',
  'script', 'style', 'template', 'noscript', 'video', 'audio', 'button', 'label', 'output', 'meter', 'progress']);
/** Attributes on an inner element that change (or may change) what it contributes to the name. */
const UNRESOLVED_ATTRS = ['hidden', 'aria-label', 'aria-labelledby', 'aria-describedby', 'role', 'inert', 'title'];
const HIDING_STYLE = /(display|visibility|clip|content-visibility|opacity|font-size\s*:\s*0|text-indent|position\s*:\s*(absolute|fixed))/i;
const HIDING_CLASS = /(^|\s)(sr-only|visually-hidden|visuallyhidden|screen-reader[\w-]*|a11y-hidden|hidden|offscreen|invisible|hide[\w-]*)(\s|$)/i;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/**
 * Visible text of inner markup plus whether all of it came from the alt of inner images; null when unsure.
 * A small quote-aware tokenizer: attribute values are read as values (text such as data-note="aria-hidden=true"
 * inside a quoted value never counts as an attribute), tags must balance, and anything whose contribution to
 * the name cannot be resolved from the snippet alone makes the reader return null.
 */
function visibleText(inner: string): { text: string; fromImgAlt: boolean } | null {
  const token = /<!--[\s\S]*?-->|<\/([a-z][\w:-]*)\s*>|<([a-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</gi;
  const stack: { tag: string; hidden: boolean }[] = [];
  const withAlt: string[] = [];
  const withoutAlt: string[] = [];
  for (const m of inner.matchAll(token)) {
    const [whole, endTag, startTag, rest, text] = m;
    const hidden = stack.length > 0 && stack[stack.length - 1]!.hidden;
    if (whole.startsWith('<!--')) continue;
    if (endTag !== undefined) {
      const top = stack.pop();
      if (!top || top.tag !== endTag.toLowerCase()) return null;
      continue;
    }
    if (startTag !== undefined) {
      const tag = startTag.toLowerCase();
      const attrs = attributes(whole);
      const selfClosed = /\/\s*$/.test(rest ?? '');
      const ariaHidden = attrs.get('aria-hidden');
      let hides = hidden;
      if (!hidden) {
        if (ariaHidden !== undefined) {
          if (ariaHidden.trim().toLowerCase() !== 'true') return null;
          hides = true;
        } else {
          if (UNRESOLVED_TAGS.has(tag) || UNRESOLVED_ATTRS.some((a) => attrs.get(a) !== undefined)) return null;
          if (HIDING_STYLE.test(attrs.get('style') ?? '') || HIDING_CLASS.test(attrs.get('class') ?? '')) return null;
          if (tag === 'img') {
            const alt = attrs.get('alt') ?? '';
            withAlt.push(alt);
          }
        }
      }
      if (!VOID_TAGS.has(tag) && !selfClosed) stack.push({ tag, hidden: hides });
      continue;
    }
    if (text !== undefined) {
      if (!hidden) {
        const decoded = decodeEntities(text);
        withAlt.push(decoded);
        withoutAlt.push(decoded);
      }
      continue;
    }
    return null; // a stray "<"
  }
  if (stack.length) return null;
  const all = normalizeName(withAlt.join(' '));
  return { text: all, fromImgAlt: !!all && !normalizeName(withoutAlt.join(' ')) };
}

/**
 * The markup inside the SVG's own <title>: the first <title> that is a direct child of the root <svg>.
 * Titles inside <g>, <defs>, <symbol> or other descendants name those descendants, and commented-out titles
 * name nothing, so both are ignored. undefined: no direct <title>; null: unsure (unbalanced or unexpected
 * markup, CDATA, or several direct titles, which SVG allows for different languages).
 */
function svgOwnTitle(inner: string): string | null | undefined {
  const token = /<!--[\s\S]*?-->|<\/([a-z][\w:-]*)\s*>|<([a-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</gi;
  const stack: string[] = [];
  let titleStart = -1;
  let found: string | undefined;
  for (const m of inner.matchAll(token)) {
    const [whole, endTag, startTag, rest] = m;
    if (whole.startsWith('<!--')) continue;
    if (endTag !== undefined) {
      const tag = endTag.toLowerCase();
      if (stack.pop() !== tag) return null;
      if (tag === 'title' && stack.length === 0 && titleStart >= 0) {
        if (found !== undefined) return null;
        found = inner.slice(titleStart, m.index);
        titleStart = -1;
      }
      continue;
    }
    if (startTag !== undefined) {
      const tag = startTag.toLowerCase();
      if (/\/\s*$/.test(rest ?? '')) continue; // self-closed, as SVG allows
      if (tag === 'title' && stack.length === 0) titleStart = m.index + whole.length;
      stack.push(tag);
      continue;
    }
    if (whole === '<') return null; // a stray "<" or CDATA
  }
  if (stack.length) return null;
  return found;
}

export type SnippetName = { text: string; tag: string; role?: string; src?: string; type?: string; kind?: ElementKind; source: string };

/** Form fields take their name from a <label> elsewhere in the page, so only aria-label is trusted. */
const FIELD_TAGS = new Set(['input', 'select', 'textarea']);
/** ARIA roles whose accessible name may come from their contents (WAI-ARIA "name from: contents"). */
const CONTENT_ROLES = new Set(['button', 'cell', 'checkbox', 'columnheader', 'gridcell', 'heading', 'link', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'row', 'rowheader', 'switch', 'tab', 'tooltip', 'treeitem']);
/** Elements whose implicit role takes its name from contents. */
const CONTENT_TAGS = new Set(['a', 'button', 'summary']);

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
  const role = attrs.get('role')?.trim().split(/\s+/)[0]?.toLowerCase() || undefined;
  const type = attrs.get('type')?.trim().toLowerCase() || undefined;
  const src = attrs.get('src');
  const base = { tag, ...(role ? { role } : {}), ...(src ? { src } : {}), ...(type ? { type } : {}) };
  if (attrs.get('aria-labelledby')?.trim()) return null;
  const ariaLabel = attrs.get('aria-label');
  if (ariaLabel?.trim()) return { ...base, text: ariaLabel, source: 'aria-label' };
  const alt = attrs.get('alt');
  if ((tag === 'img' || tag === 'area' || (tag === 'input' && type === 'image')) && alt !== undefined) {
    return alt.trim() ? { ...base, text: alt, source: 'alt' } : null;
  }
  const value = attrs.get('value');
  if (tag === 'input' && ['button', 'submit', 'reset'].includes(type ?? '') && value?.trim()) {
    return { ...base, text: value, source: 'value' };
  }
  if (FIELD_TAGS.has(tag)) return null;
  const voidish = /^(img|area|iframe|frame|object|embed)$/.test(tag);
  // Contents only name an element whose role allows it: <div role="img" title="Floor plan">icon</div> is named
  // "Floor plan" by browsers, not "icon". An explicit role decides; otherwise the tag's implicit role does.
  const nameFromContents = role ? CONTENT_ROLES.has(role) : CONTENT_TAGS.has(tag);
  if (!voidish && (tag === 'svg' || nameFromContents)) {
    const closing = source.toLowerCase().lastIndexOf(`</${tag}`);
    // A cut-off snippet (axe shortens long markup) can still give a start-tag name above, but its visible
    // text may be incomplete, so it is not read and the reader stays quiet.
    if (closing < start[0].length) return null;
    const inner = source.slice(start[0].length, closing);
    if (tag === 'svg') {
      const own = svgOwnTitle(inner);
      if (own === null) return null;
      if (own !== undefined) {
        const titleText = visibleText(own);
        if (titleText === null) return null;
        if (titleText.text) return { ...base, text: titleText.text, source: 'svg title' };
      }
    } else {
      const visible = visibleText(inner);
      if (visible === null) return null;
      if (visible.text) return { ...base, text: visible.text, source: visible.fromImgAlt ? 'img alt' : 'text', ...(visible.fromImgAlt ? { kind: 'image' as const } : {}) };
    }
  }
  const title = attrs.get('title');
  if (title?.trim()) return { ...base, text: title, source: 'title' };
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
/**
 * A current pass node. `target` is the node's structural identity (see targetKey), or null when the input does
 * not record which parts of the selector cross a frame and which cross a shadow root; such nodes are never matched.
 */
export type PassNode = { ruleId: string; url: string; selector: string; target: string | null; html: string };
/** Baseline violation nodes of name rules: `rule \0 url \0 flat selector` → the structural identities seen. */
export type TargetIndex = ReadonlyMap<string, ReadonlySet<string | null>>;

function check(scope: WeakTextWarning['scope'], f: { ruleId: string; url: string; path: string; selector: string; fingerprint: string }, html: string): WeakTextWarning | null {
  const name = accessibleTextFromHtml(html);
  if (!name) return null;
  const kind = weakTextReason(name.text, name);
  if (!kind) return null;
  return { scope, ruleId: f.ruleId, url: f.url, path: f.path, selector: clip(f.selector, 200), fingerprint: f.fingerprint, text: clip(normalizeName(name.text), 120), source: name.source, kind, why: WEAK_TEXT_WHY[kind] };
}

/**
 * Structural identity of an axe target: canonical JSON that keeps the frame and shadow-DOM structure. In axe,
 * each top-level part is one frame (`["#host", "button"]` = a button inside the iframe #host), and a nested
 * array is a path through shadow roots (`[["#host", "button"]]` = a button in #host's shadow root). Both
 * flatten to the same selector text, `#host button`, so the flat text alone cannot tell them apart. Strings
 * are kept verbatim (whitespace inside quoted attribute values is significant). A one-item shadow path is the
 * same as a plain string. Returns null for anything malformed (never coerces).
 */
export function targetKey(target: unknown): string | null {
  if (!Array.isArray(target) || target.length === 0) return null;
  const parts: (string | string[])[] = [];
  for (const part of target as unknown[]) {
    if (typeof part === 'string' && part.trim()) { parts.push(part); continue; }
    if (Array.isArray(part) && part.length > 0 && part.every((p) => typeof p === 'string' && p.trim())) {
      parts.push(part.length === 1 ? part[0] as string : [...part as string[]]);
      continue;
    }
    return null;
  }
  return JSON.stringify(parts);
}

/** The gate's flat selector for a target (parse.ts: shadow paths joined by a space, then frames by a space). */
function flatSelector(target: readonly unknown[]): string {
  return target.map((part) => Array.isArray(part) ? part.join(' ') : part).join(' ');
}

/**
 * The structural identity of one node in one result, or null when it cannot be known. Raw axe JSON keeps
 * nested targets, so its `target` is used as is. `a11ygate scan` writes flat `target` strings; since this
 * version it also writes the axe target in `axeTarget` wherever it has a shadow path and marks the result with
 * `nestedTargets: true`. A flat scan result without that mark (an older scan) cannot tell a shadow path from a
 * descendant selector, so its nodes have no identity and are never matched.
 */
function nodeTargetKey(result: Record<string, unknown>, node: Record<string, unknown>): string | null {
  if (!Array.isArray(node.target)) return null;
  if (node.axeTarget !== undefined) {
    const key = targetKey(node.axeTarget);
    // The recorded structure must describe the same flat selector, or the node is not trusted.
    if (!key || !Array.isArray(node.axeTarget) || targetKey(node.target) === null || flatSelector(node.axeTarget) !== flatSelector(node.target)) return null;
    return key;
  }
  const flattenedByScan = isRecord(result.scanConfig) && result.scanConfig.source === 'a11ygate scan';
  if (flattenedByScan && result.nestedTargets !== true) return null;
  return targetKey(node.target);
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function indexKey(ruleId: string, url: string, selector: string): string {
  return `${ruleId}\u0000${url}\u0000${selector}`;
}

/**
 * Advisory warnings for name-type rules. `reported` = new + still-open findings; `fixed` = baseline findings
 * no longer reported; `passes` = name-rule pass nodes from the current axe JSON (see namePassNodes);
 * `baselineTargets` = structural identities of the baseline's name-rule violation nodes (see violationTargets).
 * `fingerprintOf` must be the gate's own fingerprint function so a fixed finding maps to the same element.
 */
export function collectWeakText(input: {
  reported: readonly FindingLike[];
  fixed: readonly FindingLike[];
  passes: readonly PassNode[];
  baselineTargets: TargetIndex;
  fingerprintOf: (ruleId: string, selector: string, url: string) => string;
}): WeakTextWarning[] {
  const out: WeakTextWarning[] = [];
  for (const f of input.reported) {
    if (!RULES.has(f.ruleId)) continue;
    const w = check('reported', f, f.html);
    if (w) out.push(w);
  }
  // A fixed finding is attributed to a pass node only with exact evidence: the same page state (the gate's
  // fingerprint) AND the same axe target structure, compared verbatim. Fingerprints drop positional and
  // generated parts (`.card:nth-child(1) button` and `.card:nth-child(2) button` share one), and the flat
  // selector text drops frame and shadow boundaries (an iframe's button and a shadow root's button can both be
  // `#host button`), so either alone could show another element's name. Ambiguous or unknown: no warning.
  const passesByKey = new Map<string, Set<string>>();
  for (const p of input.passes) {
    if (p.target === null) continue;
    const key = `${input.fingerprintOf(p.ruleId, p.selector, p.url)}\u0000${p.target}`;
    const snippets = passesByKey.get(key) ?? new Set<string>();
    snippets.add(p.html);
    passesByKey.set(key, snippets);
  }
  for (const f of input.fixed) {
    if (!RULES.has(f.ruleId)) continue;
    // The baseline must name exactly one known structure for this finding's flat selector.
    const targets = input.baselineTargets.get(indexKey(f.ruleId, f.url, f.selector));
    if (!targets || targets.size !== 1) continue;
    const target = [...targets][0];
    if (target === null || target === undefined) continue;
    const snippets = passesByKey.get(`${f.fingerprint}\u0000${target}`);
    // Missing, or one target with different markup (two documents for one state disagree): stay quiet.
    if (!snippets || snippets.size !== 1) continue;
    const w = check('fixed', f, [...snippets][0]!);
    if (w) out.push(w);
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.ruleId.localeCompare(b.ruleId) || a.selector.localeCompare(b.selector) || a.scope.localeCompare(b.scope));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Every result object in raw axe JSON documents (one result, an array, or a { results } envelope); lenient. */
function eachResult(documents: readonly { text: string }[], visit: (result: Record<string, unknown>) => void): void {
  for (const document of documents) {
    let parsed: unknown;
    try { parsed = JSON.parse(String(document.text).replace(/^﻿/, '')); } catch { continue; }
    if (isRecord(parsed) && !Array.isArray(parsed.violations) && Array.isArray(parsed.results)) parsed = parsed.results;
    for (const result of Array.isArray(parsed) ? parsed : [parsed]) {
      if (isRecord(result) && typeof result.url === 'string') visit(result);
    }
  }
}

/** Name-rule nodes of one list (`violations` or `passes`) of a result; anything malformed is skipped. */
function eachNameNode(result: Record<string, unknown>, list: unknown, visit: (ruleId: string, node: Record<string, unknown>, selector: string) => void): void {
  if (!Array.isArray(list)) return;
  for (const rule of list) {
    if (!isRecord(rule) || typeof rule.id !== 'string' || !RULES.has(rule.id) || !Array.isArray(rule.nodes)) continue;
    for (const node of rule.nodes) {
      if (!isRecord(node) || typeof node.html !== 'string' || !Array.isArray(node.target)) continue;
      // Only plain strings (or arrays of strings, for shadow DOM) are read; anything else skips the node
      // without coercion, so odd optional evidence can never throw.
      const parts = node.target.map((part: unknown) => typeof part === 'string' ? part
        : Array.isArray(part) && part.every((p) => typeof p === 'string') ? part.join(' ') : '');
      if (!parts.length || parts.some((part) => !part.trim())) continue;
      visit(rule.id, node, parts.join(' '));
    }
  }
}

/**
 * Name-rule `passes` nodes from raw axe JSON documents (one result, an array, or a { results } envelope).
 * Lenient and side-effect free: anything malformed is ignored, so the gate's own parsing and validation
 * are unchanged. `passes` is optional; axe-core and @axe-core/playwright include it by default.
 */
export function namePassNodes(documents: readonly { text: string }[]): PassNode[] {
  const out: PassNode[] = [];
  eachResult(documents, (result) => {
    eachNameNode(result, result.passes, (ruleId, node, selector) => {
      out.push({ ruleId, url: result.url as string, selector, target: nodeTargetKey(result, node), html: node.html as string });
    });
  });
  return out;
}

/**
 * Structural identities of the name-rule violation nodes in the baseline documents, keyed by rule, page URL
 * and the gate's flat selector, so a fixed finding (which only carries the flat selector) can be traced back
 * to its axe target. A flat selector that maps to more than one structure, or to an unknown one, is ambiguous.
 */
export function violationTargets(documents: readonly { text: string }[]): TargetIndex {
  const out = new Map<string, Set<string | null>>();
  eachResult(documents, (result) => {
    eachNameNode(result, result.violations, (ruleId, node, selector) => {
      const key = indexKey(ruleId, result.url as string, selector);
      const targets = out.get(key) ?? new Set<string | null>();
      targets.add(nodeTargetKey(result, node));
      out.set(key, targets);
    });
  });
  return out;
}
