import { useMemo } from 'react';
import { diffLinesOf } from '../lib/textDiff';

export interface DiffRow {
  type: 'eq' | 'add' | 'del';
  text: string;
  a?: number;
  b?: number;
}

export function diffLines(before: string, after: string): DiffRow[] {
  const a = diffLinesOf(before);
  const b = diffLinesOf(after);

  if (a.length * b.length > 1_500_000) {
    return [
      ...a.map((text, i) => ({ type: 'del' as const, text, a: i + 1 })),
      ...b.map((text, i) => ({ type: 'add' as const, text, b: i + 1 })),
    ];
  }

  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }

  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: 'eq', text: a[i], a: i + 1, b: j + 1 });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      rows.push({ type: 'del', text: a[i], a: i + 1 });
      i++;
    } else {
      rows.push({ type: 'add', text: b[j], b: j + 1 });
      j++;
    }
  }
  while (i < n) rows.push({ type: 'del', text: a[i], a: ++i });
  while (j < m) rows.push({ type: 'add', text: b[j], b: ++j });
  return rows;
}

export function DiffView({
  before,
  after,
  path,
  compact,
}: {
  before: string;
  after: string;
  path?: string;
  compact?: boolean;
}) {
  const rows = useMemo(() => diffLines(before, after), [before, after]);
  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const row of rows) {
      if (row.type === 'add') added++;
      if (row.type === 'del') removed++;
    }
    return { added, removed };
  }, [rows]);

  const visible = compact ? rows.slice(0, 220) : rows;

  return (
    <div className="diff">
      <div className="diff-head">
        {path && <code>{path}</code>}
        <span
          className="diff-stats"
          aria-label={`${stats.added} lines added, ${stats.removed} lines removed`}
        >
          <span className="add">+{stats.added}</span>
          <span className="diff-separator" aria-hidden="true">|</span>
          <span className="del">-{stats.removed}</span>
        </span>
      </div>
      <div className="diff-body">
        {visible.map((row, index) => (
          <div key={index} className={`diff-row ${row.type}`}>
            <span className="diff-num">{row.a ?? ''}</span>
            <span className="diff-num">{row.b ?? ''}</span>
            <span className="diff-sign">{row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' '}</span>
            <span className="diff-text">{row.text || ' '}</span>
          </div>
        ))}
        {visible.length < rows.length && (
          <div className="diff-more">… {rows.length - visible.length} more lines</div>
        )}
      </div>
    </div>
  );
}
