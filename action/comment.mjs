export const MARKER = '<!-- a11ygate -->';

const MAX_COMMENT_LENGTH = 65_000;

const MAX_FOOTER_LENGTH = 4_000;
const TRUNCATED_NOTE = '_Summary truncated to fit the GitHub comment limit._';
const ADVISORY_COUNT = /^Flagged accessible names: (\d+)\.$/m;

/**
 * The PR comment body. When the summary is longer than GitHub allows, it is cut at a whole line, and the
 * closing disclaimer block (the text after the last blank line) is always kept. If the cut removed the
 * advisory weak-accessible-text count, a one-line advisory note with that count is kept instead.
 */
export function buildCommentBody(markdown) {
  const trimmed = String(markdown ?? '').trim();
  const body = `${MARKER}\n${trimmed}\n`;
  if (body.length <= MAX_COMMENT_LENGTH) return body;
  const split = trimmed.lastIndexOf('\n\n');
  const footer = split >= 0 && trimmed.length - split - 2 <= MAX_FOOTER_LENGTH ? trimmed.slice(split + 2) : '';
  const head = footer ? trimmed.slice(0, split) : trimmed;
  const count = ADVISORY_COUNT.exec(head)?.[1];
  const advisory = count
    ? `_Weak accessible text (advisory): ${count} flagged accessible names are not shown because of the comment limit; see the job summary or the JSON result. Advisory only; it never changes the verdict, exit code or counts._`
    : '';
  const tail = (keptAdvisory) => [TRUNCATED_NOTE, ...(advisory && !keptAdvisory ? [advisory] : []), ...(footer ? [footer] : [])].join('\n\n');
  // Reserve room for the longest tail, then cut the head back to a whole line.
  const room = Math.max(0, MAX_COMMENT_LENGTH - MARKER.length - tail(false).length - 4);
  let kept = head.slice(0, room);
  if (kept.length < head.length) {
    const lineEnd = kept.lastIndexOf('\n');
    kept = lineEnd > 0 ? kept.slice(0, lineEnd) : kept;
  }
  kept = kept.trimEnd();
  return `${MARKER}\n${kept}\n\n${tail(ADVISORY_COUNT.test(kept))}\n`;
}

export function findA11yComment(comments) {
  if (!Array.isArray(comments)) return null;
  for (const comment of comments) {
    if (!comment || typeof comment.body !== 'string' || typeof comment.id !== 'number') continue;
    if (comment.body.includes(MARKER)) return comment;
  }
  return null;
}
