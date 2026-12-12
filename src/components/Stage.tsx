import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FileChange } from '../types';
import { DiffView } from './DiffView';
import { Icon } from './Icon';
import { Spinner } from './ui';
import { previewUrl } from '../lib/preview';

const CodeEditor = lazy(() => import('./CodeEditor').then((module) => ({ default: module.CodeEditor })));

/** A DOM element the user selected in the live preview via the picker. */
export interface PickedElement {
  selector: string;
  simpleSelector?: string;
  tag: string;
  id: string;
  classes: string[];
  rect: { x: number; y: number; width: number; height: number };
  styles: Record<string, string>;
  text?: string;
  html: string;
}

/** Injected into the (same-origin) preview iframe when picking mode is on. */
const PICKER_SOURCE = [
  '(function () {',
  '  if (window.__szraiPickCleanup) { try { window.__szraiPickCleanup(); } catch (e) {} }',
  '  window.__szraiPick = true;',
  '  var overlay = document.createElement("div");',
  '  var label = document.createElement("div");',
  '  var hoverEl = null;',
  '  overlay.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #6ea8fe;background:rgba(110,168,254,0.14);border-radius:4px;box-shadow:0 0 0 1px rgba(0,0,0,0.15);display:none;transition:all 0.05s ease;";',
  '  label.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;max-width:min(70vw,420px);padding:3px 6px;border-radius:4px;background:#111827;color:#f9fafb;font:600 11px/1.3 ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none;box-shadow:0 2px 8px rgba(0,0,0,0.25);";',
  '  document.documentElement.appendChild(overlay);',
  '  document.documentElement.appendChild(label);',
  '  function cssPath(el) {',
  '    try {',
  '      if (!el || el.nodeType !== 1) return "";',
  '      if (el.id) return "#" + CSS.escape(el.id);',
  '      var parts = [];',
  '      var cur = el;',
  '      while (cur && cur.nodeType === 1 && cur.tagName && cur.tagName.toLowerCase() !== "html" && parts.length < 4) {',
  '        var part = cur.tagName.toLowerCase();',
  '        if (cur.id) { parts.unshift("#" + CSS.escape(cur.id)); break; }',
  '        var cls = "";',
  '        try { if (typeof cur.className === "string") cls = cur.className.trim().split(/\\s+/).filter(Boolean).slice(0,2).map(function(c){return "."+CSS.escape(c);}).join(""); } catch(e){}',
  '        part += cls;',
  '        if (cur.parentElement) {',
  '          var same = Array.prototype.filter.call(cur.parentElement.children, function(ch){ return ch.tagName === cur.tagName; });',
  '          if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(cur)+1) + ")";',
  '        }',
  '        parts.unshift(part);',
  '        cur = cur.parentElement;',
  '      }',
  '      return parts.join(" > ");',
  '    } catch (e) { return (el && el.tagName ? el.tagName.toLowerCase() : ""); }',
  '  }',
  '  function pickTarget(el) {',
  '    try {',
  '      return (el && el.closest && el.closest("a,button,input,textarea,select,label,[role=\\"button\\"],[role=\\"link\\"],img,svg,video,canvas,h1,h2,h3,h4,h5,h6,p,li,td,th,nav,header,footer,section,article,main,form,div,span")) || el;',
  '    } catch (e) { return el; }',
  '  }',
  '  function build(el) {',
  '    var cs = getComputedStyle(el);',
  '    var r = el.getBoundingClientRect();',
  '    var cls = "";',
  '    try { if (typeof el.className === "string") { cls = el.className.trim().split(/\\s+/).filter(Boolean).join("."); } } catch (e) {}',
  '    var simple = (el.tagName || "").toLowerCase() + (el.id ? "#" + el.id : "") + (cls ? "." + cls.split(".").join(".") : "");',
  '    var sel = cssPath(el) || simple;',
  '    var styles = {};',
  '    ["font-size","font-weight","font-family","color","background-color","padding","margin","border","border-radius","display","align-items","justify-content","gap","width","height","max-width","line-height","letter-spacing","opacity","position","z-index"].forEach(function (k) { styles[k] = cs.getPropertyValue(k); });',
  '    var text = "";',
  '    try { text = (el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 240); } catch (e) {}',
  '    return { selector: sel, simpleSelector: simple, tag: (el.tagName || "").toLowerCase(), id: el.id || "", classes: cls ? cls.split(".") : [], rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }, styles: styles, text: text, html: typeof el.outerHTML === "string" ? el.outerHTML.slice(0, 2000) : "" };',
  '  }',
  '  function showFor(el) {',
  '    if (!el || el === overlay || el === label) return;',
  '    hoverEl = el;',
  '    var r = el.getBoundingClientRect();',
  '    overlay.style.display = "block";',
  '    overlay.style.left = r.left + "px";',
  '    overlay.style.top = r.top + "px";',
  '    overlay.style.width = Math.max(0, r.width) + "px";',
  '    overlay.style.height = Math.max(0, r.height) + "px";',
  '    var txt = cssPath(el) || (el.tagName ? el.tagName.toLowerCase() : "element");',
  '    label.textContent = txt;',
  '    label.style.display = "block";',
  '    var top = r.top - 26;',
  '    if (top < 4) top = Math.min(window.innerHeight - 24, r.bottom + 4);',
  '    var left = Math.min(Math.max(4, r.left), Math.max(4, window.innerWidth - 220));',
  '    label.style.left = left + "px";',
  '    label.style.top = top + "px";',
  '  }',
  '  function onMove(e) {',
  '    if (!window.__szraiPick) return;',
  '    var el = pickTarget(e.target);',
  '    if (!el || el === document.documentElement || el === document.body) { overlay.style.display = "none"; label.style.display = "none"; hoverEl = null; return; }',
  '    showFor(el);',
  '  }',
  '  function onLeave() { overlay.style.display = "none"; label.style.display = "none"; hoverEl = null; }',
  '  function cleanup() {',
  '    window.__szraiPick = false;',
  '    document.removeEventListener("mousemove", onMove, true);',
  '    document.removeEventListener("mouseleave", onLeave, true);',
  '    document.removeEventListener("click", onClick, true);',
  '    window.removeEventListener("scroll", onScroll, true);',
  '    window.removeEventListener("resize", onScroll, true);',
  '    try { overlay.remove(); } catch(e){}',
  '    try { label.remove(); } catch(e){}',
  '    window.__szraiPickCleanup = null;',
  '  }',
  '  function onScroll() { if (hoverEl && window.__szraiPick) showFor(hoverEl); }',
  '  function onClick(e) {',
  '    if (!window.__szraiPick) return;',
  '    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();',
  '    var el = pickTarget(e.target);',
  '    if (!el) return;',
  '    var info = build(el);',
  '    try { info.rect = { x: Math.round(info.rect.x + window.scrollX), y: Math.round(info.rect.y + window.scrollY), width: Math.round(info.rect.width), height: Math.round(info.rect.height) }; } catch (err) {}',
  '    window.parent.postMessage({ type: "szr:pick", info: info }, "*");',
  '    cleanup();',
  '  }',
  '  document.addEventListener("mousemove", onMove, true);',
  '  document.addEventListener("mouseleave", onLeave, true);',
  '  document.addEventListener("click", onClick, true);',
  '  window.addEventListener("scroll", onScroll, true);',
  '  window.addEventListener("resize", onScroll, true);',
  '  window.__szraiPickCleanup = cleanup;',
  '  return cleanup;',
  '})()',
].join('\n');

function formatPicked(p: PickedElement): string {
  const styleLines = Object.entries(p.styles)
    .filter(([key, value]) => typeof value === 'string' && value.trim() && key !== 'content')
    .map(([key, value]) => `- ${key}: ${value}`)
    .join('\n');
  const lines = [
    `Picked element: ${p.selector}`,
    ...(p.simpleSelector ? [`- simple selector: ${p.simpleSelector}`] : []),
    `- tag: ${p.tag}${p.id ? `#${p.id}` : ''}${p.classes.length ? ` Â· classes: ${p.classes.join(' ')}` : ''}`,
    `- rect: ${Math.round(p.rect.width)}x${Math.round(p.rect.height)} at (${Math.round(p.rect.x)}, ${Math.round(p.rect.y)})`,
  ];
  if (p.text) lines.push(`- visible text: ${p.text.slice(0, 240)}`);
  if (styleLines) lines.push(`- computed styles:\n${styleLines}`);
  if (p.html) lines.push(`- markup:\n${p.html.slice(0, 1500)}`);
  return lines.join('\n');
}

export interface PreviewState {
  mode: 'snapshot' | 'dev';
  syncing: boolean;
  count: number;
  bytes: number;
  at?: number;
  error?: string | null;
  notice?: string | null;
  nonce: number;
  devUrl: string;
  devRunning: boolean;
  devBusy: boolean;
  devLogs: string[];
  devError?: string | null;
  /** Orchestration/status info detected by SZRAI. */
  runPhase?: 'idle' | 'detecting' | 'installing' | 'starting' | 'running' | 'error';
  runMessage?: string | null;
  needsDevServer?: boolean;
  suggestedDevCommand?: string | null;
  suggestedInstallCommand?: string | null;
  canAutoRun?: boolean;
}

export interface ProjectRootCandidate {
  path: string;
  label: string;
  marker?: string;
}

export interface EditorFileState {
  path: string | null;
  content: string;
  savedContent: string;
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  readOnly?: boolean;
}

type Device = 'desktop' | 'tablet' | 'phone';

export type StageTab = 'preview' | 'editor' | 'terminal' | 'changes' | 'milestones';

function ChangeCard({
  change,
  onRevert,
  onOpen,
}: {
  change: FileChange;
  onRevert: () => void;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  const kind = change.before === null ? 'added' : change.after === null ? 'deleted' : 'modified';

  return (
    <div className="change-card">
      <div className="change-head">
        <button
          className="change-toggle"
          onClick={() => setOpen((v) => !v)}
          title={open ? 'Hide diff' : 'Show diff'}
        >
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
        </button>
        <Icon name="file" size={12} />
        <button className="change-path" onClick={onOpen} title="Open this file in the editor">
          {change.path}
        </button>
        <span className={`tag ${kind === 'added' ? 'ok-tag' : kind === 'deleted' ? 'warn-tag' : ''}`}>
          {kind}
        </span>
        <span className="change-stats">
          <span className="add">+{change.added}</span>
          <span className="del">âˆ’{change.removed}</span>
        </span>
        <button className="btn tiny" onClick={onRevert} title="Restore this file to its state before the agent touched it">
          <Icon name="undo" size={11} /> revert
        </button>
      </div>
      {open && (
        <div className="change-diff">
          <DiffView before={change.before ?? ''} after={change.after ?? ''} compact />
        </div>
      )}
    </div>
  );
}

function timeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

type TermEvent =
  | { type: 'stdout' | 'stderr' | 'system'; text: string }
  | { type: 'exit'; code: number; signal?: string | null };

function TerminalPanel({
  enabled,
  bridgeUrl,
  bridgeToken,
  cwd,
  defaultCommand,
  envVars,
}: {
  enabled: boolean;
  bridgeUrl: string;
  bridgeToken: string;
  cwd: string;
  defaultCommand?: string;
  envVars?: Record<string, string>;
}) {
  const [input, setInput] = useState(defaultCommand || 'npm run dev');
  const [events, setEvents] = useState<TermEvent[]>([]);
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [histIndex, setHistIndex] = useState(-1);
  const outRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | null>(null);

  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [events]);

  useEffect(() => {
    return () => {
      try { abortRef.current?.abort(); } catch { /* ignore */ }
    };
  }, []);

  const append = useCallback((event: TermEvent) => {
    setEvents((prev) => {
      const next = [...prev, event];
      return next.length > 2000 ? next.slice(-2000) : next;
    });
  }, []);

  const kill = useCallback(async () => {
    const id = runIdRef.current;
    try { abortRef.current?.abort(); } catch { /* ignore */ }
    if (!id) return;
    try {
      await fetch(`${bridgeUrl.replace(/\/+$/, '')}/term/kill`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
        body: JSON.stringify({ id }),
      });
    } catch {
      /* ignore */
    }
  }, [bridgeUrl, bridgeToken]);

  const run = useCallback(async (command: string) => {
    const cmd = command.trim();
    if (!cmd || !enabled || running) return;
    const url = bridgeUrl.replace(/\/+$/, '');
    const id = `term_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    runIdRef.current = id;
    setRunning(true);
    setHistIndex(-1);
    setHistory((prev) => (prev[prev.length - 1] === cmd ? prev : [...prev.slice(-49), cmd]));
    append({ type: 'system', text: `$ ${cmd}  (cwd ${cwd || '/'})\n` });

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch(`${url}/term/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
        body: JSON.stringify({ id, command: cmd, cwd: cwd || '/', env: envVars ?? {} }),
        signal: controller.signal,
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try { const j = await res.json(); msg = j?.error || msg; } catch { /* ignore */ }
        append({ type: 'stderr', text: `${msg}\n` });
        append({ type: 'exit', code: -1 });
        return;
      }
      if (!res.body) {
        append({ type: 'stderr', text: 'No response stream from bridge terminal.\n' });
        append({ type: 'exit', code: -1 });
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          try {
            const evt = JSON.parse(line);
            if (evt?.type === 'stdout') append({ type: 'stdout', text: String(evt.data ?? '') });
            else if (evt?.type === 'stderr') append({ type: 'stderr', text: String(evt.data ?? '') });
            else if (evt?.type === 'exit') append({ type: 'exit', code: Number(evt.code ?? -1), signal: evt.signal });
            else if (evt?.type === 'start' && evt.id) { runIdRef.current = String(evt.id); }
          } catch {
            append({ type: 'stdout', text: `${line}\n` });
          }
        }
      }
      if (buffer.trim()) append({ type: 'stdout', text: buffer });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        append({ type: 'system', text: '\n^C (stopped)\n' });
      } else {
        append({ type: 'stderr', text: `\n[terminal error] ${err?.message || String(err)}\n` });
        append({ type: 'exit', code: -1 });
      }
    } finally {
      setRunning(false);
      runIdRef.current = null;
      abortRef.current = null;
    }
  }, [enabled, running, bridgeUrl, bridgeToken, cwd, append]);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(input);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!history.length) return;
      const next = histIndex < 0 ? history.length - 1 : Math.max(0, histIndex - 1);
      setHistIndex(next);
      setInput(history[next] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIndex < 0) return;
      const next = histIndex + 1;
      if (next >= history.length) { setHistIndex(-1); setInput(''); }
      else { setHistIndex(next); setInput(history[next] ?? ''); }
    } else if (e.key === 'c' && e.ctrlKey && running) {
      e.preventDefault();
      void kill();
    }
  };

  return (
    <div className="stage-body terminal-body">
      <div className="terminal-bar">
        <span className={`dot dot-${running ? 'busy' : enabled ? 'ok' : 'bad'}`} />
        <span className="terminal-cwd" title={cwd || '/'}>cwd {cwd || '/'}</span>
        <span className="terminal-status">{running ? 'running' : enabled ? 'ready' : 'bridge required'}</span>
        <div className="terminal-actions">
          {running ? (
            <button className="btn tiny ghost-danger" onClick={() => void kill()}><Icon name="x" size={11} /> stop</button>
          ) : (
            <button className="btn tiny" onClick={() => void run(input)} disabled={!enabled || !input.trim()}><Icon name="play" size={11} /> run</button>
          )}
          <button className="icon-btn tiny" onClick={() => setEvents([])} title="Clear terminal"><Icon name="trash" size={12} /></button>
        </div>
      </div>
      {!enabled && (
        <div className="mini-error"><Icon name="alert" size={12} /> Connect the local bridge to use the terminal and run commands like <code>npm run dev</code>.</div>
      )}
      <div className="terminal-output" ref={outRef}>
        {events.length ? events.map((ev, i) => {
          if (ev.type === 'exit') {
            return <div key={i} className={`term-line term-exit ${ev.code === 0 ? 'ok' : 'err'}`}>[exit {ev.code}{ev.signal ? ` ${ev.signal}` : ''}]</div>;
          }
          const cls = ev.type === 'stderr' ? 'term-err' : ev.type === 'system' ? 'term-sys' : 'term-out';
          return <pre key={i} className={`term-line ${cls}`}>{ev.text}</pre>;
        }) : (
          <div className="term-empty">Run commands in this project. Example: <code>npm install</code>, <code>npm run dev</code>, <code>npm test</code></div>
        )}
      </div>
      <form className="terminal-input-row" onSubmit={onSubmit}>
        <span className="terminal-prompt">$</span>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={enabled ? 'Type a command and press Enter (Ctrl+C to stop)' : 'Bridge not connected'}
          disabled={!enabled}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </form>
    </div>
  );
}

/** Project-wide changelog: everything changed in this project, grouped by chat. */
function MilestonesPanel({
  changes,
  sessionTitles,
  onOpenPath,
}: {
  changes: FileChange[];
  sessionTitles: Record<string, string>;
  onOpenPath: (path: string) => void;
}) {
  const groups = useMemo(() => {
    const bySession = new Map<string, FileChange[]>();
    for (const change of changes) {
      const list = bySession.get(change.sessionId);
      if (list) list.push(change);
      else bySession.set(change.sessionId, [change]);
    }
    return [...bySession.entries()]
      .map(([sessionId, items]) => {
        const sorted = [...items].sort((a, b) => b.at - a.at);
        return {
          sessionId,
          title: sessionTitles[sessionId] || 'Archived chat',
          items: sorted,
          added: sorted.reduce((sum, item) => sum + (item.added ?? 0), 0),
          removed: sorted.reduce((sum, item) => sum + (item.removed ?? 0), 0),
          lastAt: Math.max(0, ...sorted.map((item) => item.at)),
          files: new Set(sorted.map((item) => item.path)).size,
        };
      })
      .sort((a, b) => b.lastAt - a.lastAt);
  }, [changes, sessionTitles]);

  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    const files = new Set<string>();
    for (const change of changes) {
      added += change.added ?? 0;
      removed += change.removed ?? 0;
      files.add(change.path);
    }
    return { added, removed, files: files.size, chats: groups.length };
  }, [changes, groups.length]);

  if (!changes.length) {
    return (
      <div className="stage-body changes-body">
        <div className="frame-empty">
          <Icon name="layers" size={26} />
          <strong>No milestones yet</strong>
          <p>Everything the agent or you changes in this project appears here, grouped by chat â€” files touched, lines added and removed.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="stage-body changes-body">
      <div className="changes-strip">
        <Icon name="layers" size={12} />
        <span>
          {totals.files} file{totals.files === 1 ? '' : 's'} changed across {totals.chats} chat{totals.chats === 1 ? '' : 's'}
        </span>
        <span className="changes-total">
          <span className="add">+{totals.added}</span>
          <span className="del">-{totals.removed}</span>
        </span>
      </div>
      <div className="changes-list">
        {groups.map((group) => (
          <section key={group.sessionId} className="milestone-group">
            <header className="milestone-head">
              <div className="milestone-title">
                <Icon name="sparkles" size={11} />
                <span title={group.title}>{group.title}</span>
              </div>
              <div className="milestone-stats">
                <span>{group.files} file{group.files === 1 ? '' : 's'}</span>
                <em className="add">+{group.added}</em>
                <em className="del">-{group.removed}</em>
                <time>{timeAgo(group.lastAt)}</time>
              </div>
            </header>
            <ul className="milestone-files">
              {group.items.map((change) => (
                <li key={`${change.sessionId}:${change.path}:${change.at}`} className="milestone-file">
                  <button className="milestone-path" onClick={() => onOpenPath(change.path)} title={`Open ${change.path}`}>
                    <Icon name="file" size={11} />
                    <span>{change.path}</span>
                  </button>
                  <span className="milestone-tool">{(change.tool || 'edit').replace(/_/g, ' ')}</span>
                  <span className="milestone-lines">
                    <em className="add">+{change.added ?? 0}</em>
                    <em className="del">-{change.removed ?? 0}</em>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="changes-foot">
        Project milestones â€” every file you or the agent touched, grouped by chat and newest first. Click a path to open it.
      </div>
    </div>
  );
}

export function Stage({
  tab,
  onTab,
  preview,
  activeProjectId,
  editor,
  changes,
  workspaceReady,
  onPickFolder,
  onRefresh,
  onPreviewMode,
  onStartDev,
  onStopDev,
  onAutoRun,
  onDevUrl,
  onOpenExternal,
  onEditorChange,
  onSave,
  onCloseFile,
  onOpenPath,
  onRevertChange,
  onRevertAll,
  onClearChanges,
  onSendToAgent,
  onDeploy,
  milestoneChanges,
  sessionTitles,
  workdir,
  onWorkdirChange,
  projectRoots,
  bridge,
  devCommand,
  envVars,
}: {
  tab: StageTab;
  onTab: (tab: StageTab) => void;
  preview: PreviewState;
  activeProjectId: string;
  editor: EditorFileState;
  changes: FileChange[];
  workspaceReady: boolean;
  onPickFolder: () => void;
  onRefresh: () => void;
  onPreviewMode: (mode: 'snapshot' | 'dev') => void;
  onStartDev: () => void;
  onStopDev: () => void;
  onAutoRun?: () => void;
  onDevUrl: (url: string) => void;
  onOpenExternal: () => void;
  onEditorChange: (value: string) => void;
  onSave: () => void;
  onCloseFile: () => void;
  onOpenPath: (path: string) => void;
  onRevertChange: (change: FileChange) => void;
  onRevertAll: () => void;
  onClearChanges: () => void;
  /** Sends a polish request built from a picked preview element to the agent. */
  onSendToAgent?: (prompt: string) => void;
  /** Open deploy flow. */
  onDeploy?: () => void;
  /** Project-wide milestone journal (not filtered to the active chat). */
  milestoneChanges: FileChange[];
  /** sessionId → title, for grouping milestones by chat. */
  sessionTitles?: Record<string, string>;
  workdir?: string;
  onWorkdirChange?: (workdir: string) => void;
  projectRoots?: ProjectRootCandidate[];
  bridge?: { url: string; token: string } | null;
  devCommand?: string;
  envVars?: Record<string, string>;
}) {
  const [device, setDevice] = useState<Device>('desktop');
  const [showLogs, setShowLogs] = useState(false);
  const [rootDraft, setRootDraft] = useState(workdir || '/');
  useEffect(() => { setRootDraft(workdir || '/'); }, [workdir, activeProjectId]);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<PickedElement | null>(null);
  const [instruction, setInstruction] = useState('Improve this element while keeping its content.');
  const [pickPos, setPickPos] = useState<{ x: number; y: number } | null>(null);
  const polishAllowed = preview.mode === 'snapshot';

  const src =
    preview.mode === 'snapshot'
      ? previewUrl(activeProjectId, preview.nonce)
      : preview.devUrl;
  const totalAdded = changes.reduce((sum, change) => sum + change.added, 0);
  const totalRemoved = changes.reduce((sum, change) => sum + change.removed, 0);

  const injectPicker = useCallback(() => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument ?? null;
    if (!iframe || !doc) return;
    try {
      (iframe.contentWindow as any).__szraiPickCleanup?.();
    } catch {
      /* cross-origin or unavailable */
    }
    doc.querySelectorAll('script[data-szrai-picker]').forEach((node) => node.remove());
    if (!picking || !polishAllowed) return;
    const script = doc.createElement('script');
    script.setAttribute('data-szrai-picker', 'true');
    script.textContent = PICKER_SOURCE;
    (doc.head || doc.documentElement).appendChild(script);
  }, [picking, polishAllowed]);

  useEffect(() => {
    injectPicker();
    if (!picking || !polishAllowed) {
      try {
        const iframe = iframeRef.current as any;
        iframe?.contentWindow?.__szraiPickCleanup?.();
      } catch {
        /* ignore */
      }
    }
  }, [injectPicker, picking, polishAllowed, src, tab]);

  useEffect(() => {
    if ((!polishAllowed || tab !== 'preview') && picking) {
      setPicking(false);
    }
  }, [polishAllowed, tab, picking]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPicking(false);
        setPicked(null);
      }
    };
    if (!picking && !picked) return;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, picked]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const win = event.source as Window | null;
      const iframe = iframeRef.current;
      if (!win || !iframe || iframe.contentWindow !== win) return;
      const data = event.data as { type?: string; info?: any } | null;
      if (!data || data.type !== 'szr:pick' || !data.info) return;
      const info = data.info;
      const rect = {
        x: Number(info.rect?.x) || 0,
        y: Number(info.rect?.y) || 0,
        width: Number(info.rect?.width) || 0,
        height: Number(info.rect?.height) || 0,
      };
      const element: PickedElement = {
        selector: String(info.selector ?? 'unknown'),
        simpleSelector: typeof info.simpleSelector === 'string' ? info.simpleSelector : undefined,
        tag: String(info.tag ?? ''),
        id: String(info.id ?? ''),
        classes: Array.isArray(info.classes) ? info.classes.map((c: unknown) => String(c)) : [],
        rect,
        styles: info.styles && typeof info.styles === 'object' ? (info.styles as Record<string, string>) : {},
        text: typeof info.text === 'string' ? info.text : undefined,
        html: String(info.html ?? ''),
      };
      setPicked(element);
      setPicking(false);
      setInstruction((prev) => (prev && prev.trim() ? prev : 'Improve this element while keeping its content.'));
      const iframeEl = iframe;
      const stageEl = stageRef.current;
      if (iframeEl && stageEl) {
        const frameRect = iframeEl.getBoundingClientRect();
        const stageRect = stageEl.getBoundingClientRect();
        if (frameRect && stageRect) {
          setPickPos({
            x: rect.x + frameRect.left - stageRect.left,
            y: Math.max(12, rect.y + frameRect.top - stageRect.top),
          });
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const sendPolish = useCallback(
    (text: string) => {
      if (!picked) return;
      const base = text.trim() || instruction.trim() || 'Improve this element while keeping its content.';
      const context = [
        '',
        'Pick & polish request from the live preview (apply a targeted, minimally invasive fix):',
        '- Target only this specific element/area unless the user explicitly asked for broader changes.',
        '- Preserve existing behavior, structure, and unrelated styles/content.',
        '- Make the smallest correct code/CSS change to satisfy the request.',
        '',
        'Picked element reference:',
        formatPicked(picked),
      ].join('\n');
      onSendToAgent?.(`${base}\n\n${context}`);
      setPicked(null);
      setPicking(false);
    },
    [picked, instruction, onSendToAgent],
  );

  return (
    <section className="stage" ref={stageRef}>
      <div className="stage-tabs">
        <div className="stage-tab-group">
          <button className={`stage-tab ${tab === 'preview' ? 'active' : ''}`} onClick={() => onTab('preview')}>
            <Icon name="monitor" size={13} /> Preview
          </button>
          <button className={`stage-tab ${tab === 'editor' ? 'active' : ''}`} onClick={() => onTab('editor')}>
            <Icon name="code" size={13} /> Editor
            {editor.dirty && <span className="dirty-dot" />}
          </button>
          <button className={`stage-tab ${tab === 'terminal' ? 'active' : ''}`} onClick={() => onTab('terminal')}>
            <Icon name="terminal" size={13} /> Terminal
          </button>
          <button className={`stage-tab ${tab === 'changes' ? 'active' : ''}`} onClick={() => onTab('changes')}>
            <Icon name="diff" size={13} /> Changes
            {changes.length > 0 && <span className="tab-count">{changes.length}</span>}
          </button>
          <button className={`stage-tab ${tab === 'milestones' ? 'active' : ''}`} onClick={() => onTab('milestones')} title="Everything changed in this project, grouped by chat">
            <Icon name="layers" size={13} /> Milestones
            {milestoneChanges.length > 0 && <span className="tab-count">{milestoneChanges.length}</span>}
          </button>
        </div>

        <div className="stage-actions">
          {tab === 'preview' && (
            <>
              <div className="seg">
                <button
                  className={preview.mode === 'snapshot' ? 'on' : ''}
                  onClick={() => onPreviewMode('snapshot')}
                  title="Serve static files from the workspace"
                >
                  snapshot
                </button>
                <button
                  className={preview.mode === 'dev' ? 'on' : ''}
                  onClick={() => onPreviewMode('dev')}
                  title="Point the pane at a real dev server"
                >
                  dev server
                </button>
              </div>

              <div className="device-group">
                <span className="device-label">{device}</span>
                {(['desktop', 'tablet', 'phone'] as Device[]).map((d) => (
                  <button
                    key={d}
                    className={`icon-btn ${device === d ? 'on' : ''}`}
                    onClick={() => setDevice(d)}
                    title={d}
                  >
                    <Icon name={d === 'desktop' ? 'monitor' : d === 'tablet' ? 'tablet' : 'phone'} size={13} />
                  </button>
                ))}
              </div>

              <button
                className={`icon-btn ${picking ? 'on' : ''}`}
                onClick={() => {
                  setPicked(null);
                  setPicking((value) => !value);
                }}
                disabled={!polishAllowed}
                title={
                  !polishAllowed
                    ? 'Pick & polish is available in snapshot preview (same-origin).'
                    : picking
                      ? 'Picking mode on: hover to highlight, click an element to select it (Esc to cancel)'
                      : 'Pick & polish: visually select a preview element for a targeted fix'
                }
              >
                <Icon name="crosshair" size={14} />
              </button>
              <button className="icon-btn" onClick={onRefresh} title="Reload preview">
                <Icon name="refresh" size={14} />
              </button>
              <button className="icon-btn" onClick={onOpenExternal} title="Open in a new tab">
                <Icon name="external" size={14} />
              </button>
            </>
          )}

          {tab === 'editor' && editor.path && (
            <>
              <span className="editor-lines">
                {editor.content.split('\n').length} lines
              </span>
              <button className="btn tiny" onClick={onSave} disabled={!editor.dirty || editor.saving}>
                {editor.saving ? <Spinner size={11} /> : <Icon name="save" size={11} />} Save
              </button>
              <button className="icon-btn" onClick={onCloseFile} title="Close file" disabled={editor.saving}>
                <Icon name="x" size={14} />
              </button>
            </>
          )}

          {tab === 'changes' && changes.length > 0 && (
            <>
              <span className="editor-lines">
                +{totalAdded} / âˆ’{totalRemoved}
              </span>
              <button className="btn tiny ghost-danger" onClick={onRevertAll}>
                <Icon name="undo" size={11} /> revert all
              </button>
              <button className="icon-btn" onClick={onClearChanges} title="Clear the list without touching files">
                <Icon name="x" size={14} />
              </button>
            </>
          )}

          {onDeploy && workspaceReady && (
            <button className="btn tiny" onClick={onDeploy} title="Deploy this project">
              <Icon name="rocket" size={11} /> Deploy
            </button>
          )}
        </div>
      </div>

      {tab === 'preview' ? (
        <div className="stage-body preview-body">
          {onWorkdirChange && workspaceReady && (
            <div className="preview-root-bar">
              <Icon name="folder" size={12} />
              <span className="preview-root-label">Project root</span>
              <input
                className="preview-root-input"
                value={rootDraft}
                onChange={(e) => setRootDraft(e.target.value)}
                onBlur={() => {
                  const v = rootDraft.trim();
                  const normalized = !v || v === '/' ? '/' : (v.startsWith('/') ? v : `/${v}`);
                  if (normalized !== (workdir || '/')) onWorkdirChange(normalized === '/' ? '' : normalized);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                placeholder="/ (workspace root)"
                spellCheck={false}
                title="Subfolder inside the linked workspace to preview/run as this project. Use / for the workspace root."
              />
              {(workdir || '/') !== '/' && (
                <button className="btn tiny" onClick={() => onWorkdirChange('')} title="Use workspace root">root</button>
              )}
              {projectRoots && projectRoots.length > 0 && (
                <select
                  className="preview-root-select"
                  value={projectRoots.some((r) => r.path === (workdir || '/')) ? (workdir || '/') : ''}
                  onChange={(e) => { if (e.target.value) onWorkdirChange(e.target.value === '/' ? '' : e.target.value); }}
                  title="Open a detected project inside this workspace"
                >
                  <option value="">Open subprojectâ€¦</option>
                  <option value="/">/ (workspace root)</option>
                  {projectRoots.map((r) => (
                    <option key={r.path} value={r.path}>{r.label}{r.marker ? ` Â· ${r.marker}` : ''}</option>
                  ))}
                </select>
              )}
            </div>
          )}
          {preview.mode === 'snapshot' && (
            <div className="preview-strip">
              <span
                className={`dot dot-${preview.syncing ? 'busy' : preview.error ? 'bad' : preview.notice ? 'warn' : 'ok'}`}
              />
              <span title={preview.error || preview.notice || undefined}>
                {preview.syncing
                  ? 'Syncing workspace snapshot?'
                  : preview.error
                    ? preview.error
                    : preview.notice
                      ? preview.notice
                      : `${preview.count} files ? ${(preview.bytes / 1024).toFixed(0)} KB served from workspace snapshot${workdir && workdir !== '/' ? ` (${workdir})` : ''}`}
              </span>
              {(preview.needsDevServer || preview.canAutoRun) && onAutoRun && (
                <button className="btn tiny primary" onClick={onAutoRun} disabled={preview.devBusy || !workspaceReady} title="SZRAI will install dependencies if needed and start the dev server">
                  {preview.devBusy ? <Spinner size={11} /> : <Icon name="play" size={11} />} Run project
                </button>
              )}
              <code title="Snapshot entry URL">/index.html</code>
            </div>
          )}

          {preview.mode === 'dev' && (
            <div className="dev-bar">
              {workdir && workdir !== '/' && <code className="dev-cwd" title="Dev server working directory">{workdir}</code>}
              <input
                value={preview.devUrl}
                onChange={(e) => onDevUrl(e.target.value)}
                placeholder="http://localhost:5174"
                spellCheck={false}
              />
              {preview.devRunning ? (
                <>
                  <span className="tag ok-tag">running</span>
                  <button className="btn tiny" onClick={() => setShowLogs((v) => !v)}>
                    <Icon name="terminal" size={11} /> logs
                  </button>
                  <button className="btn tiny ghost-danger" onClick={onStopDev}>
                    stop
                  </button>
                </>
              ) : (
                <button className="btn tiny" onClick={onAutoRun || onStartDev} disabled={preview.devBusy || !workspaceReady}>
                  {preview.devBusy ? <Spinner size={11} /> : <Icon name="play" size={11} />} {preview.runPhase === 'installing' ? 'installing…' : preview.runPhase === 'starting' ? 'starting…' : 'run'}
                </button>
              )}
            </div>
          )}

          {preview.mode === 'dev' && (preview.devError || (preview.runPhase === 'error' && preview.runMessage)) && (
            <div className="mini-error">
              <Icon name="alert" size={12} /> {preview.devError || preview.runMessage}
            </div>
          )}

          {preview.runPhase && preview.runPhase !== 'idle' && preview.runPhase !== 'running' && preview.runPhase !== 'error' && (
            <div className="preview-strip">
              <span className="dot dot-busy" />
              <span>{preview.runMessage || (preview.runPhase === 'installing' ? 'Installing dependencies…' : preview.runPhase === 'starting' ? 'Starting dev server…' : 'Working…')}</span>
            </div>
          )}

          <div className={`frame-wrap ${device}`}>
            {workspaceReady || preview.mode === 'dev' ? (
              preview.mode === 'snapshot' && preview.error ? (
                <div className="frame-empty">
                  <Icon name="alert" size={26} />
                  <strong>Preview could not be rendered</strong>
                  <p>{preview.error}</p>
                  {(preview.error.toLowerCase().includes('dev-server') || preview.error.toLowerCase().includes('dev server')) && (
                    <button className="btn" onClick={() => onPreviewMode('dev')}>
                      Use dev-server preview
                    </button>
                  )}
                  <button className="btn" onClick={onRefresh}>
                    <Icon name="refresh" size={13} /> Retry snapshot
                  </button>
                </div>
              ) : (
                <>
                  {preview.mode === 'snapshot' && !preview.error && !preview.syncing && preview.count === 0 && (
                    <div className="frame-empty">
                      <Icon name="monitor" size={26} />
                      <strong>No preview files found</strong>
                      <p>Workspace snapshot is empty or has no supported preview files in this root. Add an HTML/CSS/JS app, pick a subproject inside this workspace, or use dev-server preview.</p>
                      {projectRoots && projectRoots.length > 0 && onWorkdirChange && (
                        <div className="project-root-suggestions">
                          <span>Open a project inside this workspace:</span>
                          <div className="project-root-chips">
                            {projectRoots.slice(0, 8).map((r) => (
                              <button key={r.path} className="chip-btn" onClick={() => onWorkdirChange(r.path === '/' ? '' : r.path)} title={r.marker || r.path}>
                                {r.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="row-gap">
                        <button className="btn" onClick={onRefresh}>
                          <Icon name="refresh" size={13} /> Refresh snapshot
                        </button>
                      </div>
                    </div>
                  )}
                  <iframe
                    key={`${preview.mode}-${activeProjectId}-${preview.nonce}`}
                    ref={iframeRef}
                    className={`preview-frame ${picking ? 'picking' : ''}`}
                    src={src}
                    title="Live preview"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
                    onLoad={() => {
                      if (picking && polishAllowed) injectPicker();
                    }}
                  />
                  {picking && polishAllowed && (
                    <div className="pick-hint">
                      <Icon name="crosshair" size={12} />
                      Hover to highlight, click to select an element. Press Esc to cancel.
                    </div>
                  )}
                </>
              )
            ) : (
              <div className="frame-empty">
                <Icon name="monitor" size={26} />
                <strong>Preview appears here</strong>
                <p>Connect a workspace to preview its files. Snapshot preview serves static HTML/CSS/JS and common assets; Vite/framework apps usually need dev-server preview via the local bridge. You can also set a project root to open any app inside the linked workspace.</p>
                <button className="btn primary" onClick={onPickFolder}>
                  <Icon name="folder" size={13} /> Open a folder
                </button>
              </div>
            )}
          </div>

          {picked && (
            <div
              className="pick-card"
              style={{
                left: `clamp(12px, ${pickPos?.x ?? 12}px, calc(100% - 320px))`,
                top: `clamp(12px, ${pickPos?.y ?? 12}px, calc(100% - 220px))`,
              }}
            >
              <div className="pick-card-head">
                <Icon name="crosshair" size={12} />
                <span>Pick &amp; polish</span>
                <span className="pick-card-tag">targeted fix</span>
              </div>
              <div className="pick-card-sel" title={picked.selector}>
                {picked.selector}
              </div>
              {picked.text ? <div className="pick-card-preview" title={picked.text}>{picked.text}</div> : null}
              <textarea
                className="pick-card-input"
                value={instruction}
                onChange={(event) => setInstruction(event.target.value)}
                placeholder="Describe the exact change for this element (layout, spacing, color, text, behavior)â€¦"
                rows={3}
              />
              <div className="pick-card-actions">
                <button
                  className="btn tiny"
                  onClick={() => {
                    setPicked(null);
                    setPicking(true);
                  }}
                  title="Select a different element"
                >
                  Pick again
                </button>
                <button
                  className="btn tiny"
                  onClick={() => {
                    setPicked(null);
                    setPicking(false);
                  }}
                >
                  Cancel
                </button>
                <button className="btn tiny primary" onClick={() => sendPolish(instruction)} disabled={!instruction.trim()}>
                  Send to agent
                </button>
              </div>
            </div>
          )}

          {preview.mode === 'dev' && showLogs && (
            <div className="dev-logs">
              <div className="dev-logs-head">
                <span>dev server output</span>
                <button className="icon-btn tiny" onClick={() => setShowLogs(false)}>
                  <Icon name="x" size={11} />
                </button>
              </div>
              <pre>{preview.devLogs.join('\n') || 'no output yet'}</pre>
            </div>
          )}
        </div>
      ) : tab === 'terminal' ? (
        <TerminalPanel
          enabled={!!bridge?.url && !!bridge?.token}
          bridgeUrl={bridge?.url || ''}
          bridgeToken={bridge?.token || ''}
          cwd={workdir || '/'}
          defaultCommand={devCommand || 'npm run dev'}
          envVars={envVars}
        />
      ) : tab === 'editor' ? (
        <div className="stage-body editor-body">
          {editor.path ? (
            <>
              <div className="editor-crumbs">
                <Icon name="file" size={12} />
                <span>{editor.path}</span>
                {editor.dirty && <span className="tag warn-tag">unsaved</span>}
                {editor.readOnly && <span className="tag">read-only</span>}
              </div>
              {editor.loading ? (
                <div className="editor-loading"><Spinner /> loading fileâ€¦</div>
              ) : (
                <Suspense fallback={<div className="editor-loading"><Spinner /> loading editor…</div>}>
                  <CodeEditor
                    path={editor.path}
                    value={editor.content}
                    onChange={onEditorChange}
                    onSave={onSave}
                    readOnly={editor.readOnly}
                  />
                </Suspense>
              )}
            </>
          ) : (
            <div className="frame-empty">
              <Icon name="code" size={26} />
              <strong>No file open</strong>
              <p>Pick a file from the workspace panel, or let the agent open one while it works.</p>
            </div>
          )}
        </div>
      ) : tab === 'milestones' ? (
        <MilestonesPanel changes={milestoneChanges} sessionTitles={sessionTitles ?? {}} onOpenPath={onOpenPath} />
      ) : (
        <div className="stage-body changes-body">
          {changes.length ? (
            <>
              <div className="changes-strip">
                <Icon name="diff" size={12} />
                <span>
                  {changes.length} file{changes.length === 1 ? '' : 's'} changed in this thread
                </span>
                <span className="changes-total">
                  <span className="add">+{totalAdded}</span>
                  <span className="del">âˆ’{totalRemoved}</span>
                </span>
              </div>
              <div className="changes-list">
                {changes.map((change) => (
                  <ChangeCard
                    key={`${change.sessionId}:${change.path}`}
                    change={change}
                    onRevert={() => onRevertChange(change)}
                    onOpen={() => onOpenPath(change.path)}
                  />
                ))}
              </div>
              <div className="changes-foot">
                Diffs compare the file now with its state before the agent touched it. Revert writes that
                original back â€” it is not a git operation.
              </div>
            </>
          ) : (
            <div className="frame-empty">
              <Icon name="diff" size={26} />
              <strong>No changes yet</strong>
              <p>
                Every file the agent creates, edits, moves or deletes shows up here with a line diff and a
                one-click revert.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

