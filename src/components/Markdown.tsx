import { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({ gfm: true, breaks: true });

// Open links in a new tab so navigation never drops the in-progress session.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function Markdown({ content }: { content: string }) {
  const html = useMemo(() => {
    if (!content) return '';
    try {
      const raw = marked.parse(content, { async: false }) as string;
      return DOMPurify.sanitize(raw, {
        ADD_ATTR: ['target', 'rel'],
        FORBID_TAGS: ['style', 'iframe', 'script', 'form'],
      });
    } catch {
      return `<pre>${content.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] || c))}</pre>`;
    }
  }, [content]);

  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}
