# Weak accessible text (advisory)

Automated testing only. Not a WCAG audit, certification or legal advice.

The `ci` gate (`a11ygate [ci]`, which the GitHub Action also runs) adds an advisory section,
**Weak accessible text (advisory)**, to its Markdown summary. That summary is what the CLI prints, what
`--markdown` writes and what the Action posts as its pull request comment. The section lists accessible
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
   (the same A11yGate fingerprint: rule, normalised selector and page) is looked up in the current axe JSON's
   `passes` array, and its new name is checked. axe-core and `@axe-core/playwright` include `passes` by
   default. If your current JSON has no `passes` (for example, you removed it to save space), this part is
   skipped.

The name is read from the snippet in this order: `aria-label`, `alt` (img, area, input type=image),
`value` (input buttons), the `<title>` of an `<svg>`, the visible text (including the `alt` of inner images,
skipping `aria-hidden` content), then `title`. When the name cannot be read from the snippet alone, for
example `aria-labelledby`, `<label for>` or truncated markup, nothing is reported.

A name is flagged only when the **whole** name matches one of these:

| Kind | Examples | Why it is shown |
| --- | --- | --- |
| generic | `image`, `icon`, `logo`, `button`, `link`, `graphic`, `spacer`, `alt text` | names the kind of element, not its content or purpose |
| vague-link | `click here`, `here`, `more`, `read more`, `learn more` | does not say where the link goes or what the control does |
| placeholder | `TODO`, `TBD`, `TODO: …`, `lorem ipsum …`, `untitled`, `test`, `asdf`, `undefined`, `null`, `N/A`, `insert alt text here` | looks like placeholder or test text |
| file-name | `img_1234.png`, `DSC01234`, `PXL_2026…`, a long hex hash, alt equal to the image's own file name | looks like a file name |
| no-letters | `...`, `!!!`, `×`, `→`, an emoji alone | no letters or digits |
| element-type | the element's own tag or role, for example `iframe` on an iframe or `dialog` on a dialog | repeats what assistive technology already announces |

Longer names that only contain such a word are not flagged: `Read more about pricing`, `Company logo: Acme`,
`Todo list`, `Search`, `Add to cart`, `Close` and `Menu` all pass.

## Example

```md
## Weak accessible text (advisory)

Advisory only: this section never changes the verdict, exit code or counts. A deterministic text heuristic flagged accessible names that look like placeholders or generic words. It reads text only and cannot judge images, visual design or page context, so a person should confirm each item.

- **image-alt** on `http://127.0.0.1:4173/products` — `img.hero` — finding no longer reported; current name (alt) is "image": repeats the element type or role, which assistive technology already announces.
- **link-name** on `http://127.0.0.1:4173/products` — `a.pricing` — finding no longer reported; current name (text) is "click here": vague on its own; it does not say where the link goes or what the control does.
```

The JSON result (`--json`) gets an additive `weakText` object (`advisory: true`, `notice`, `warnings[]`) only
when something is flagged. Existing fields are unchanged.

## Turning it off

It is on by default. Any one of these turns it off for the `ci` gate and the Action:

- `.a11ygate.yml`: `noWeakTextWarning: true`
- environment: `A11YGATE_NO_WEAK_TEXT_WARNING=true`
- flag: `a11ygate ci --no-weak-text-warning`

The usual precedence applies: flag > environment > YAML > default (see [configuration](configuration.md)).

## Known limits

- It is a heuristic over text only. It cannot see the image, the visual design or the surrounding page, so it
  cannot tell whether a name is accurate. `Photo` may be fine on a photo-sharing button, and a long name can
  still be wrong. Both false positives and misses are expected.
- The word lists are short and English only. Text in other languages is never flagged for being in another
  language (letters are matched with Unicode classes), but weak names in other languages, such as Hebrew
  `לחץ כאן`, are not detected either.
- Names that come from elsewhere in the page (`aria-labelledby`, `<label for>`, `document-title`) are not
  read. Truncated snippets are skipped.
- Elements whose finding disappeared are checked only when the current axe JSON contains `passes`, and only
  when the element keeps the same fingerprint. Hiding or removing an element is not judged here.
- `a11ygate scan` reports do not include this section: the scanner does not keep axe `passes`.
