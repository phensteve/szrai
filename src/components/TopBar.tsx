import { useEffect, useRef, useState } from 'react';
import type { AppSettings, Connection } from '../types';
import { hasKey } from '../lib/vault';
import { getPreset } from '../lib/providers';
import { Icon, Logo } from './Icon';

function tone(conn: Connection): string {
  if (!hasKey(conn)) return 'idle';
  if (conn.status === 'ok') return 'ok';
  if (conn.status === 'checking') return 'busy';
  if (conn.status === 'error') return 'bad';
  return 'warn';
}

export function TopBar({
  workspaceLabel,
  workspaceKind,
  hasWorkspace,
  settings,
  active,
  stageOpen,
  onOpenFiles,
  onOpenPalette,
  onOpenSettings,
  onOpenMesh,
  onSetActive,
  onToggleAutoRoute,
  onToggleStage,
  onNewChat,
}: {
  workspaceLabel?: string;
  workspaceKind?: 'browser' | 'bridge';
  hasWorkspace: boolean;
  settings: AppSettings;
  active: Connection | null;
  stageOpen: boolean;
  onOpenFiles: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
  onOpenMesh: () => void;
  onSetActive: (id: string) => void;
  onToggleAutoRoute: () => void;
  onToggleStage: () => void;
  onNewChat: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const usableForChat = (conn: Connection) =>
    hasKey(conn) && !getPreset(conn.providerId).mediaOnly;

  const usable = settings.connections
    .filter((c) => hasKey(c))
    .sort((a, b) => a.priority - b.priority)
    .slice(0, 6);

  return (
    <header className="topbar">
      <div className="brand">
        <Logo size={24} />
        <span className="brand-name">szrai</span>
        <span className="brand-tag">agent</span>
      </div>

      <button className="ws-chip" onClick={onOpenFiles} title="Workspace">
        <Icon name="folder" size={12} />
        <span>{hasWorkspace ? workspaceLabel : 'no workspace'}</span>
        {workspaceKind === 'bridge' && <span className="tag ok-tag">shell</span>}
      </button>

      <div className="top-spacer" />

      <button className="mesh-mini" onClick={onOpenMesh} title="Provider mesh">
        <span className="mesh-dots">
          {usable.length ? (
            usable.map((conn) => <span key={conn.id} className={`dot dot-${tone(conn)}`} />)
          ) : (
            <span className="dot dot-idle" />
          )}
        </span>
        <span className="mesh-mini-text">
          {usable.length}/{settings.connections.length} keys
        </span>
      </button>

      <button className="palette-btn" onClick={onOpenPalette} title="Command palette (Ctrl/Cmd+K)">
        <Icon name="search" size={13} />
        <span>Commands</span>
        <kbd>⌘K</kbd>
      </button>

      <div className="menu-anchor" ref={menuRef}>
        <button className={`model-btn ${menuOpen ? 'open' : ''}`} onClick={() => setMenuOpen((v) => !v)}>
          <span className={`dot dot-${active ? tone(active) : 'idle'}`} />
          <span className="model-btn-main">
            <strong>{active?.model?.split('/').pop() ?? 'no model'}</strong>
            <em>{active?.label ?? 'add a key'}</em>
          </span>
          <Icon name={menuOpen ? 'chevronUp' : 'chevronDown'} size={12} />
        </button>

        {menuOpen && (
          <div className="model-menu">
            <div className="model-menu-head">
              <span>Active model</span>
              <span className="micro">{settings.connections.length} in mesh</span>
            </div>
            <div className="model-menu-list">
              {settings.connections.map((conn) => {
                const usableConn = usableForChat(conn);
                return (
                  <button
                    key={conn.id}
                    className={`model-option ${conn.id === settings.activeId ? 'active' : ''} ${
                      !usableConn ? 'unusable' : ''
                    }`}
                    disabled={!usableConn}
                    title={
                      !hasKey(conn)
                        ? 'Add an API key first'
                        : getPreset(conn.providerId).mediaOnly
                          ? 'Image/video generation only'
                          : conn.label
                    }
                    onClick={() => {
                      onSetActive(conn.id);
                      setMenuOpen(false);
                    }}
                  >
                    <span className={`dot dot-${tone(conn)}`} />
                    <span className="model-option-main">
                      <strong>{conn.model || 'no model'}</strong>
                      <em>{conn.label}{conn.status === 'ok' && conn.latencyMs ? ` · ${conn.latencyMs}ms` : ''}</em>
                    </span>
                    {conn.id === settings.activeId && <Icon name="check" size={12} />}
                  </button>
                );
              })}
            </div>
            <div className="model-menu-foot">
              <button className="menu-toggle" onClick={onToggleAutoRoute}>
                <Icon name="route" size={12} />
                route + balance
                <span className={`switch mini ${settings.autoRoute ? 'on' : ''}`}><span /></span>
              </button>
              <button
                className="menu-link"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenMesh();
                }}
              >
                manage keys <Icon name="chevronRight" size={11} />
              </button>
            </div>
          </div>
        )}
      </div>

      <button className={`icon-btn top ${stageOpen ? 'on' : ''}`} onClick={onToggleStage} title="Toggle preview">
        <Icon name="panelRight" size={15} />
      </button>
      <button className="icon-btn top" onClick={onNewChat} title="New thread">
        <Icon name="plus" size={16} />
      </button>
      <button className="icon-btn top" onClick={onOpenSettings} title="Settings">
        <Icon name="gear" size={15} />
      </button>
    </header>
  );
}
