const OPEN_TAGS = ['<thinking>', '<reasoning>', '<analysis>', '<think>'];
const CLOSE_TAGS = ['</thinking>', '</reasoning>', '</analysis>', '</think>'];

function findTag(text: string, tags: string[]): { index: number; tag: string } | null {
  const lower = text.toLowerCase();
  let match: { index: number; tag: string } | null = null;
  for (const tag of tags) {
    const index = lower.indexOf(tag);
    if (index >= 0 && (!match || index < match.index || (index === match.index && tag.length > match.tag.length))) {
      match = { index, tag };
    }
  }
  return match;
}

function partialTagLength(text: string, tags: string[]): number {
  const lower = text.toLowerCase();
  let length = 0;
  for (const tag of tags) {
    const maxLength = Math.min(lower.length, tag.length - 1);
    for (let candidate = maxLength; candidate > length; candidate -= 1) {
      if (lower.endsWith(tag.slice(0, candidate))) {
        length = candidate;
        break;
      }
    }
  }
  return length;
}

/** Filters tagged private-reasoning blocks without leaking markers split across stream chunks. */
export function createVisibleTextFilter(revealThought = false): (chunk: string, final?: boolean) => string {
  if (revealThought) return (chunk) => chunk;
  let buffer = '';
  let insideThought = false;

  return (chunk, final = false) => {
    buffer += chunk;
    let visible = '';
    while (buffer) {
      const tags = insideThought ? CLOSE_TAGS : OPEN_TAGS;
      const match = findTag(buffer, tags);
      if (match) {
        if (!insideThought) visible += buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match.tag.length);
        insideThought = !insideThought;
        continue;
      }
      if (final) {
        if (!insideThought) visible += buffer;
        buffer = '';
        break;
      }
      const safeLength = buffer.length - partialTagLength(buffer, tags);
      if (!insideThought) visible += buffer.slice(0, safeLength);
      buffer = buffer.slice(safeLength);
      break;
    }
    return visible;
  };
}

/**
 * Recover the inner text of think blocks (terminated or not) that the visible
 * filter drops — so a provider response never collapses to literally nothing
 * just because the model spent its budget reasoning.
 */
export function extractThoughtBlocks(text: string): string {
  if (!text) return '';
  const chunks: string[] = [];
  let rest = text;
  while (rest) {
    const open = findTag(rest, OPEN_TAGS);
    if (!open) break;
    const afterOpen = rest.slice(open.index + open.tag.length);
    const close = findTag(afterOpen, CLOSE_TAGS);
    if (close) {
      chunks.push(afterOpen.slice(0, close.index));
      rest = afterOpen.slice(close.index + close.tag.length);
    } else {
      chunks.push(afterOpen);
      break;
    }
  }
  return chunks.join('\n').trim();
}

export function stripThoughtMarkup(text: string, revealThought = false): string {
  if (revealThought) return text;
  return createVisibleTextFilter()(text, true);
}
