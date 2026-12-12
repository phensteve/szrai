/**
 * Line splitting used by the diff view. CRLF/CR are normalized to LF and a
 * single trailing newline is ignored, so line-ending-only changes render as
 * no change at all.
 */
export function diffLinesOf(content: string): string[] {
  if (!content) return [];
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * True only when two versions would show at least one added or removed line.
 *
 * Used to suppress approval prompts (and pointless writes) for edits that are
 * effectively no-ops: identical content, CRLF↔LF churn, or a lone trailing
 * newline. Real in-line whitespace edits still return true and are preserved.
 */
export function hasVisibleChange(before: string, after: string): boolean {
  if (before === after) return false;
  const a = diffLinesOf(before);
  const b = diffLinesOf(after);
  if (a.length !== b.length) return true;
  return a.some((line, index) => line !== b[index]);
}
