# Weak accessible text (advisory)

Automated testing only. Not a WCAG audit, certification or legal advice.

The `ci` gate (`a11ygate [ci]`, which the GitHub Action also runs) adds an advisory section,
**Weak accessible text (advisory)**, to its Markdown summary. That summary is what `--markdown` writes, what
the Action posts as its pull request comment and, when no `--markdown` file is given, what the CLI prints
(with `--markdown <file>`, stdout carries the summary without this section; see [size limits](#size-limits)).
The section lists accessible
names that look like placeholders or generic words, for example an image whose alt text is now `image`,
or a link whose only text is `click here`.

**It is advisory only.** It never changes the verdict, the exit code, the SARIF / JUnit / GitLab Code
Quality results or the new / fixed / still-open counts. It does not say a fix is wrong; it asks a person to
look. When nothing is flagged, the section is left out (there is no empty heading).

It is deterministic: plain text rules in [`lib/weak-text.ts`](../lib/weak-text.ts). No model, network call,
API key or environment variable is needed.

## What is checked

Only axe rules about missing names are in scope: `image-alt`, `input-image-alt`, `area-alt`, `object-alt`,
`role-img-alt`, `svg-img-alt`, `button-name`, `input-button-name`, `link-name`, `label`, `select-name`,
`frame-title`, `summary-name` and the `aria-*-name` rules. Two kinds of elements are checked:

1. **Reported elements**: new and still-open findings for those rules. The name is read from the
   finding's HTML snippet. Usually there is no name here, because axe reports these elements for having none.
2. **Elements whose finding disappeared**: a baseline finding that is now reported as fixed. The same element
   is looked up in the current axe JSON's `passes` array, and its new name is checked. "The same element"
   needs exact evidence: the same rule and page state (query and hash included) **and the same axe target**.
   The target is compared as axe wrote it, structure included: each selector string verbatim (whitespace
   included, because spaces inside quoted attribute values are significant), which part is a separate frame,
   and which parts are a path through shadow roots. axe writes a button inside `<iframe id="host">` as
   `["#host", "button"]` and a button inside the shadow root of `<div id="host">` as `[["#host", "button"]]`;
   both flatten to the gate's selector text `#host button`, so the flat text alone is not compared. The
   baseline finding's target is read back from the baseline JSON's `violations`: if the same flat selector
   appears there with two different structures, or with no recorded structure (see below), the match is
   skipped. The gate's fingerprint is not enough either, because it drops positional and
   generated parts: `.card:nth-child(1) button` and `.card:nth-child(2) button` share one fingerprint, and
   matching on it could show a sibling's name for the element that was fixed. When there is no exact match,
   or two documents give the same target different markup, nothing is shown. axe-core and `@axe-core/playwright` include `passes` by
   default. `a11ygate scan` keeps a small, optional copy of name-rule `passes` in its JSON report
   (`results[].passes`), so `a11ygate ci --current a11ygate-scan.json --baseline <older a11ygate-scan.json>`
   works too. Only pass nodes whose name this checker would flag are kept (strong names are never stored),
   at most 100 per page. Because the scan JSON's `target` is flat, `a11ygate scan` also writes the original
   nested axe target as `axeTarget` on every node with a shadow-DOM path, and marks each result with
   `nestedTargets: true`. Both fields are optional and advisory only; the gate does not read them. A scan JSON
   from an earlier version has neither, so its frame and shadow structure is unknown, and fixed elements from it
   are not attributed (no warning rather than a possibly wrong one). Raw axe JSON keeps nested targets itself. A node whose snippet is longer than 300 characters or whose selector is longer than
   300 characters is dropped whole, never cut, so the report's redaction of registered credentials always
   sees complete values. If the scan JSON with this evidence would be larger than the 8 MB input limit of
   `ci`/`report`, all of it is removed, so the evidence can never make a scan JSON unreadable by the gate.
   If your current JSON has no `passes` (for example, you removed it to save space), this part is skipped.

The name is read from the snippet in this order: `aria-label`, `alt` (img, area, input type=image),
`value` (input buttons), the SVG's own `<title>` (the first `<title>` that is a direct child of the root
`<svg>`; titles inside `<g>`, `<defs>` or other descendants, and commented-out titles, do not name the SVG and
are ignored; several direct titles, as used for languages, or unbalanced SVG markup make the reader skip the
snippet), the visible text (including the `alt` of inner images,
skipping `aria-hidden="true"` content), then `title`. Visible text is only used when the element's role takes
its name from its contents (links, buttons, `summary`, and ARIA roles such as `link`, `button`, `tab`,
`menuitem`, `option`, `treeitem`): `<div role="img" title="Office floor plan">icon</div>` is read as
`Office floor plan`, like browsers do. Markup is read with a quote-aware tokenizer, so text inside a quoted
attribute value (`data-note="aria-hidden=true"`) is never taken for an attribute. The reader stays quiet (nothing is reported) when the snippet
alone cannot settle the name:

- `aria-labelledby` on the element, or a form field (`input`, `select`, `textarea`) without `aria-label`,
  since a `<label>` elsewhere in the page may name it;
- inner content that changes the name in ways a text reader cannot follow: hidden content (`hidden`,
  `inert`, inline `display`/`visibility`/`clip`/positioning styles, `sr-only`/`visually-hidden` classes),
  nested `aria-label`, `aria-labelledby`, `role` or `title`, `aria-hidden` other than `true`, nested `<svg>`
  that is not `aria-hidden`, embedded controls, and unbalanced or stray markup;
- visible text from a cut-off snippet (axe shortens long markup). A name from the start tag (`aria-label`,
  `alt`, `value`) is still used when the start tag itself is complete.

A name is flagged only when the **whole** name matches one of these:

| Kind | Examples | Why it is shown |
| --- | --- | --- |
| generic | `image`, `photo`, `icon`, `logo` on an image; `button`, `btn` on a button; `link` on a link; `text field`, `dropdown` on a field; `spacer`, `alt text` on anything | names the kind of element, not its content or purpose |
| vague-link | `click here`, `here`, `more`, `read more`, `learn more` | does not say where the link goes or what the control does |
| placeholder | whole names `TODO`, `TBD`, `lorem ipsum`, `untitled`, `test`, `asdf`, `undefined`, `null`, `N/A`; phrase patterns: a name starting with `TODO:`/`FIXME(`/`lorem ipsum dolor`, or containing `insert alt text here`/`alt text goes here` | looks like placeholder or test text |
| file-name | `img_1234.png`, `DSC01234`, `PXL_2026…`, a long hex hash, alt equal to the image's own file name when that name looks machine-made (has a digit, `_`, `-` or `.`) | looks like a file name |
| no-letters | `...`, `!!!`, `×`, `→`, an emoji alone | no letters or digits |
| element-type | the element's own tag or role, for example `iframe` on an iframe or `dialog` on a dialog | repeats what assistive technology already announces |

Longer names that only contain such a word are not flagged: `Read more about pricing`, `Company logo: Acme`,
`Todo list`, `Lorem Ipsum generator`, `Search`, `Add to cart`, `Close` and `Menu` all pass. A word that names
a kind of element is only flagged on that kind: `Photo` on a camera-mode button, `Link` in an editor toolbar
or `Input` on a source selector are purpose labels and pass. An image whose alt is `Café` passes even if the
file is `cafe.jpg`.

## Example

```md
## Weak accessible text (advisory)

Advisory only: this section never changes the verdict, exit code or counts. A deterministic text heuristic flagged accessible names that look like placeholders or generic words. It reads text only and cannot judge images, visual design or page context, so a person should confirm each item.

Flagged accessible names: 2.

- **image-alt** on `http://127.0.0.1:4173/products` — `img.hero` — finding no longer reported; current name (alt) is "image": repeats the element type or role, which assistive technology already announces.
- **link-name** on `http://127.0.0.1:4173/products` — `a.pricing` — finding no longer reported; current name (text) is "click here": vague on its own; it does not say where the link goes or what the control does.
```

The JSON result (`--json`) gets an additive `weakText` object (`advisory: true`, `notice`, `total`,
`warnings[]` and, past 200 warnings, `omitted`) only when something is flagged. Existing fields are unchanged.

## Size limits

- The Markdown section lists at most 25 names, then says how many more there are. The JSON keeps the first 200.
- When `--markdown <file>` is given (the Action always does this), the CLI's stdout carries the summary
  without this section, so stdout size, and the Action's child-process status, never depend on it.
- If a PR comment must be cut to fit GitHub's limit, it is cut at a whole line and always keeps the closing
  disclaimers. If the cut removes this section, one line with the number of flagged names is kept instead.

## Turning it off

It is on by default. Any one of these turns it off for the `ci` gate and the Action:

- `.a11ygate.yml`: `noWeakTextWarning: true`
- flag: `a11ygate ci --no-weak-text-warning`

The flag wins over YAML (see [configuration](configuration.md)). There is deliberately no environment
variable for this switch.

## Known limits

- It is a heuristic over text only. It cannot see the image, the visual design or the surrounding page, so it
  cannot tell whether a name is accurate. `Photo` may be fine on a photo-sharing button, and a long name can
  still be wrong. Both false positives and misses are expected.
- The word lists are short and English only. Text in other languages is never flagged for being in another
  language (letters are matched with Unicode classes), but weak names in other languages, such as Hebrew
  `לחץ כאן`, are not detected either.
- Names that come from elsewhere in the page (`aria-labelledby`, `<label for>`, `document-title`) are not
  read. Snippets with hidden or nested-name content, and cut-off visible text, are skipped, so some weak
  names are missed.
- Elements whose finding disappeared are checked only when the current axe JSON contains `passes`, and only
  when the current pass has exactly the same axe target (selector text and frame/shadow structure) as the
  baseline finding. If axe picks a different selector after the fix (for example, a generated id changed, or
  the element moved), the fixed element is not checked. Scan JSON written by an earlier A11yGate version does
  not record frame/shadow structure, so fixed elements from it are not checked. Hiding or removing an element
  is not judged here.
- Scan JSON evidence is bounded: past 100 potentially weak names on one page (in axe's order), later ones on
  that page are not kept; snippets or selectors over 300 characters are not kept; and on very large scans
  whose JSON would pass 8 MB, the evidence is dropped entirely. In those cases some fixed elements with weak
  names are not shown. Raw axe JSON passed to `ci` directly is read in full (within the same 8 MB limit).
- The evidence filter runs with the checker of the A11yGate version that produced the scan JSON.
- The section is part of the `ci` gate summary and the PR comment. The `a11ygate scan` and `a11ygate report`
  Markdown/HTML reports do not render it; pass the scan JSON to `a11ygate ci` to see it.
