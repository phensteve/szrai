import { useCallback, useEffect, useState } from 'react';
import { SKIP_DIRS, type DirEntry, type Workspace } from '../lib/workspace';
import type { WorkspaceProject } from '../types';
import { Icon, Logo } from './Icon';
import { Spinner } from './ui';

function iconFor(name: string, type: 'file' | 'dir'): string {
  if (type === 'dir') return 'folder';
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'rb', 'java'].includes(ext)) return 'code';
  if (['json', 'yml', 'yaml', 'toml', 'env'].includes(ext)) return 'gear';
  if (['md', 'mdx', 'txt'].includes(ext)) return 'file';
  return 'file';
}

function TreeNode({
  entry,
  depth,
  workspace,
  onOpen,
  activePath,
  token,
}: {
  entry: DirEntry;
  depth: number;
  workspace: Workspace;
  onOpen: (path: string) => void;
  activePath?: string;
  token: number;
}) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<DirEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [omitted, setOmitted] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setOmitted(0);
    try {
      const entries = (await workspace.list(entry.path))
        .filter((child) => child.type !== 'dir' || !SKIP_DIRS.has(child.name));
      setChildren(entries.slice(0, 500));
      setOmitted(Math.max(0, entries.length - 500));
    } catch {
      setChildren([]);
    } finally {
      setLoading(false);
    }
  }, [workspace, entry.path]);

  useEffect(() => {
    if (open) {
      setChildren(null);
      setOmitted(0);
      void load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (entry.type === 'file') {
    const active = activePath === entry.path;
    return (
      <button
        className={`tree-row ${active ? 'active' : ''}`}
        style={{ paddingLeft: 10 + depth * 13 }}
        onClick={() => onOpen(entry.path)}
        title={entry.path}
      >
        <Icon name={iconFor(entry.name, 'file')} size={12} />
        <span className="tree-name">{entry.name}</span>
      </button>
    );
  }

  return (
    <div>
      <button
        className="tree-row dir"
        style={{ paddingLeft: 10 + depth * 13 }}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && !children) void load();
        }}
        title={entry.path}
      >
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} className="tree-caret" />
        <Icon name="folder" size={12} />
        <span className="tree-name">{entry.name}</span>
        {loading && <Spinner size={10} />}
      </button>
      {open && children && (
        <div>
          {children.map((child) => (
            <TreeNode
              key={child.path}
              entry={child}
              depth={depth + 1}
              workspace={workspace}
              onOpen={onOpen}
              activePath={activePath}
              token={token}
            />
          ))}
          {!children.length && <div className="tree-empty" style={{ paddingLeft: 24 + depth * 13 }}>empty</div>}
          {omitted > 0 && <div className="tree-empty" style={{ paddingLeft: 24 + depth * 13 }}>{omitted} more entries omitted</div>}
        </div>
      )}
    </div>
  );
}

export function FilesPanel({
  workspace,
  connecting,
  permissionNeeded,
  error,
  fileIndex,
  activePath,
  token,
  onPickFolder,
  onConnectBridge,
  onOpenFile,
  onRefresh,
  onOpenSettings,
  projects,
  activeProjectId,
  onSelectProject,
  onRegrantPermission,
}: {
  workspace: Workspace | null;
  connecting: boolean;
  permissionNeeded: boolean;
  error?: string | null;
  fileIndex: string[];
  activePath?: string;
  token: number;
  onPickFolder: () => void;
  onConnectBridge: () => void;
  onOpenFile: (path: string) => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
  projects: WorkspaceProject[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  onRegrantPermission?: () => void;
}) {
  const [root, setRoot] = useState<DirEntry[]>([]);
  const [rootOmitted, setRootOmitted] = useState(0);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!workspace) {
      setRoot([]);
      setRootOmitted(0);
      return;
    }
    let cancelled = false;
    workspace
      .list('/')
      .then((entries) => {
        if (!cancelled) {
          const visible = entries.filter((entry) => entry.type !== 'dir' || !SKIP_DIRS.has(entry.name));
          setRoot(visible.slice(0, 500));
          setRootOmitted(Math.max(0, visible.length - 500));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRoot([]);
          setRootOmitted(0);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, token]);

  const filtered = query.trim()
    ? fileIndex.filter((p) => p.toLowerCase().includes(query.toLowerCase())).slice(0, 120)
    : [];

  return (
    <div className="panel">
      <header className="panel-head">
        <span className="panel-title">Projects</span>
        <div className="panel-actions">
          <button className="icon-btn" title="Link another folder as a project" onClick={onPickFolder}>
            <Icon name="plus" size={13} />
          </button>
          <button className="icon-btn" title="Refresh" onClick={onRefresh}>
            <Icon name="refresh" size={13} />
          </button>
          <button className="icon-btn" title="Workspace settings" onClick={onOpenSettings}>
            <Icon name="gear" size={13} />
          </button>
        </div>
      </header>

      <div className="project-switcher">
        <label htmlFor="project-select">Active project</label>
        <select
          id="project-select"
          value={activeProjectId}
          onChange={(event) => onSelectProject(event.target.value)}
          disabled={!projects.length}
        >
          {!projects.length && <option value="">No linked folders</option>}
          {projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </select>
      </div>

      {workspace ? (
        <>
          <div className="ws-card">
            <span className={`dot dot-${workspace.kind === 'bridge' ? 'ok' : 'busy'}`} />
            <div className="ws-card-body">
              <strong>{workspace.label}</strong>
              <em>{workspace.kind === 'bridge' ? 'bridge · real shell' : 'browser folder · no shell'}</em>
            </div>
            <button className="chip-btn" onClick={onOpenSettings}>change</button>
          </div>

          <div className="tree-search">
            <Icon name="search" size={12} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter files…"
              spellCheck={false}
            />
            {query && (
              <button className="icon-btn" onClick={() => setQuery('')}>
                <Icon name="x" size={11} />
              </button>
            )}
          </div>

          <div className="tree">
            {query ? (
              filtered.length ? (
                filtered.map((path) => (
                  <button
                    key={path}
                    className={`tree-row ${activePath === path ? 'active' : ''}`}
                    onClick={() => onOpenFile(path)}
                    title={path}
                  >
                    <Icon name="file" size={12} />
                    <span className="tree-name">{path.split('/').slice(1).join('/') || path}</span>
                  </button>
                ))
              ) : (
                <div className="tree-empty">no matches</div>
              )
            ) : root.length ? (
              <>
                {root.map((entry) => (
                  <TreeNode
                    key={entry.path}
                    entry={entry}
                    depth={0}
                    workspace={workspace}
                    onOpen={onOpenFile}
                    activePath={activePath}
                    token={token}
                  />
                ))}
                {rootOmitted > 0 && <div className="tree-empty">{rootOmitted} more root entries omitted</div>}
              </>
            ) : (
              <div className="tree-empty">folder is empty — ask szrai to create something</div>
            )}
          </div>
        </>
      ) : (
        <div className="connect-stack">
          <div className="connect-hero">
            <Logo size={30} />
            <h3>Give the agent a workspace</h3>
            <p>Files stay on your device. szrai only reads what you open.</p>
          </div>

          {error && (
            <div className="mini-error">
              <Icon name="alert" size={12} /> {error}
            </div>
          )}

          <button className="btn primary full" onClick={onPickFolder} disabled={connecting}>
            {connecting ? <Spinner /> : <Icon name="folder" size={14} />}
            Open a folder
          </button>
          <p className="connect-hint">
            Best in Chrome, Edge or Arc. Uses the File System Access API — you approve the folder once.
          </p>

          <div className="divider"><span>or</span></div>

          <button className="btn full" onClick={onConnectBridge} disabled={connecting}>
            {connecting ? <Spinner /> : <Icon name="terminal" size={14} />}
            Connect the local bridge
          </button>
          <p className="connect-hint">
            Optional local helper: run <code>npm run bridge</code> to enable shell commands and dev-server previews.
            Opening a folder already supports file access and static previews.
          </p>

          {permissionNeeded && (
            <div className="permission-note">
              <Icon name="key" size={12} />
              Permission expired after reload.
              <button onClick={onRegrantPermission ?? onPickFolder}>reconnect</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
