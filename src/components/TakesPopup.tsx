import { useState } from 'react';
import type { TakeSummary } from '../types';
import { Icon } from './Icon';
import { Modal } from './ui';

export function TakesPopup({
  open,
  onClose,
  takes,
  takeBusy,
  onSaveTake,
  onExportTake,
  onRestoreTake,
  onDeleteTake,
}: {
  open: boolean;
  onClose: () => void;
  takes: TakeSummary[];
  takeBusy: boolean;
  onSaveTake: (name: string) => void;
  onExportTake: (take: TakeSummary) => void;
  onRestoreTake: (take: TakeSummary) => void;
  onDeleteTake: (take: TakeSummary) => void;
}) {
  const sorted = [...takes].sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
  const [takeName, setTakeName] = useState('');
  const [viewing, setViewing] = useState<string | null>(null);

  const take = viewing ? sorted.find((t) => t.id === viewing) : null;

  return (
    <Modal open={open} onClose={onClose} title="SZRAI takes" wide>
      <div className="panel">
        {viewing && take ? (
          <div className="takes-view">
            <button className="chip-btn" onClick={() => setViewing(null)} title="Back to list">
              <Icon name="chevronLeft" size={11} />
              <span>Back</span>
            </button>
            <h2 className="takes-view-title">{take.name}</h2>
            <div className="take-detail">
              <div className="detail-row">
                <span className="detail-label">Created</span>
                <span>{new Date(take.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Updated</span>
                <span>{new Date(take.updatedAt ?? take.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Projects</span>
                <span>{take.projectNames.join(' · ') || '—'}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Chats</span>
                <span>{take.sessionCount} session{take.sessionCount === 1 ? '' : 's'}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">Milestones</span>
                <span>{take.milestoneCount} edit{take.milestoneCount === 1 ? '' : 's'}</span>
              </div>
            </div>
            <div className="take-actions takes-view-actions">
              <button className="chip-btn" onClick={() => onExportTake(take)} disabled={takeBusy}>
                <Icon name="download" size={11} /> Export file
              </button>
              <button
                className="chip-btn"
                onClick={() => onRestoreTake(take)}
                disabled={takeBusy}
              >
                <Icon name="undo" size={11} /> Restore code
              </button>
              <button
                className="chip-btn ghost-danger"
                onClick={() => onDeleteTake(take)}
                disabled={takeBusy}
              >
                <Icon name="trash" size={11} /> Delete
              </button>
            </div>
          </div>
        ) : (
          <div className="takes-list">
            <div className="takes-head">
              <span className="panel-title">Your takes</span>
              <span className="takes-total">{sorted.length}</span>
            </div>

            <form
              className="take-create"
              onSubmit={(event) => {
                event.preventDefault();
                onSaveTake(takeName);
                setTakeName('');
              }}
            >
              <input
                value={takeName}
                onChange={(event) => setTakeName(event.target.value)}
                placeholder="Name this take (optional)"
                aria-label="Take name"
                maxLength={100}
                disabled={takeBusy}
              />
              <button className="btn tiny" type="submit" disabled={takeBusy}>
                <Icon name="save" size={11} /> Save session
              </button>
            </form>

            <div className="take-list">
              {sorted.map((take) => (
                <article key={take.id} className="take-card">
                  <button
                    className="take-main"
                    onClick={() => setViewing(take.id)}
                  >
                    <div className="take-title" title={take.name}>{take.name}</div>
                    <div className="take-meta">
                      {take.sessionCount} session{take.sessionCount === 1 ? '' : 's'} ·
                      {take.milestoneCount} milestone{take.milestoneCount === 1 ? '' : 's'} ·
                      {take.projectNames.join(' · ') || 'no project activity'}
                    </div>
                    <div className="take-time">
                      {new Date(take.updatedAt ?? take.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                    </div>
                  </button>
                  <div className="take-actions">
                    <button className="chip-btn" onClick={() => onExportTake(take)} disabled={takeBusy}>
                      <Icon name="download" size={11} />
                    </button>
                    <button
                      className="chip-btn"
                      onClick={() => onRestoreTake(take)}
                      disabled={takeBusy}
                    >
                      <Icon name="undo" size={11} />
                    </button>
                    <button
                      className="chip-btn ghost-danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteTake(take);
                      }}
                      disabled={takeBusy}
                    >
                      <Icon name="trash" size={11} />
                    </button>
                  </div>
                </article>
              ))}
              {!sorted.length && (
                <div className="take-empty">No saved takes yet. Start a chat and save it as a take.</div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
