import type { Session } from '../types';
import { Icon } from './Icon';

function when(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function HistoryPanel({
  sessions,
  activeId,
  onSelect,
  onNew,
  onDelete,
}: {
  sessions: Session[];
  activeId: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
}) {
  const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <div className="panel">
      <header className="panel-head">
        <span className="panel-title">Project chats</span>
        <button className="chip-btn" onClick={onNew}>
          <Icon name="plus" size={11} /> New
        </button>
      </header>

      <div className="session-list">
        {sorted.map((session) => {
          const last = [...session.messages].reverse().find((m) => m.role === 'user');
          return (
            <div key={session.id} className={`session ${session.id === activeId ? 'active' : ''}`}>
              <button className="session-main" onClick={() => onSelect(session.id)}>
                <span className="session-title">{session.title}</span>
                <span className="session-preview">{last?.content.slice(0, 90) || 'empty thread'}</span>
                <span className="session-meta">
                  {session.messages.length} msg · {when(session.updatedAt)}
                </span>
              </button>
              <button
                className="icon-btn tiny session-del"
                onClick={() => {
                  if (window.confirm(`Delete the chat "${session.title}"? This cannot be undone.`)) {
                    onDelete(session.id);
                  }
                }}
                title="Delete chat"
                aria-label={`Delete chat ${session.title}`}
              >
                <Icon name="trash" size={11} />
              </button>
            </div>
          );
        })}
        {!sessions.length && <div className="tree-empty">no chats in this project yet</div>}
      </div>
    </div>
  );
}
