import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, PermissionAction } from '../types';
import type { Workspace } from '../lib/workspace';
import { DEFAULT_SYSTEM_PROMPT, saveSettings } from '../lib/storage';
import { Icon } from './Icon';
import { Modal, SectionTitle, Toggle } from './ui';

type Tab = 'agent' | 'workspace' | 'data';

function NumberDraftInput({
  value,
  onCommit,
  min,
  max,
  step,
  className,
}: {
  value: number;
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [value, focused]);

  const commit = () => {
    const raw = draft.trim();
    if (raw === '' || raw === '-' || raw === '+') {
      setDraft(String(value));
      return;
    }
    let next = Number(raw);
    if (!Number.isFinite(next)) {
      setDraft(String(value));
      return;
    }
    if (typeof min === 'number') next = Math.max(min, next);
    if (typeof max === 'number') next = Math.min(max, next);
    if (step && step >= 1) next = Math.round(next);
    onCommit(next);
    setDraft(String(next));
  };

  return (
    <input
      className={className}
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setDraft(String(value));
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function SettingsModal({
  open,
  onClose,
  settings,
  onPatch,
  workspace,
  onPickFolder,
  onConnectBridge,
  bridgeBusy,
  bridgeError,
  checkpoints,
  onClearCheckpoints,
  onWipe,
  onResetPrompt,
  onOpenTakes,
  takesCount,
}: {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onPatch: (patch: Partial<AppSettings>) => void;
  workspace: Workspace | null;
  onPickFolder: () => void;
  onConnectBridge: () => void;
  bridgeBusy: boolean;
  bridgeError?: string | null;
  checkpoints: number;
  onClearCheckpoints: () => void;
  onWipe: () => void;
  onResetPrompt: () => void;
  onOpenTakes?: () => void;
  takesCount?: number;
}) {
  const [tab, setTab] = useState<Tab>('agent');
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const [draftTool, setDraftTool] = useState('*');
  const [draftAction, setDraftAction] = useState<PermissionAction>('ask');
  const [draftPattern, setDraftPattern] = useState('');
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [baseline, setBaseline] = useState('');
  const [envDraft, setEnvDraft] = useState('');
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current != null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const dirty = useMemo(() => (baseline ? JSON.stringify(settings) !== baseline : false), [settings, baseline]);

  const handleSave = () => {
    saveSettings(settings);
    setBaseline(JSON.stringify(settings));
    setSaveNotice(dirty ? 'Settings saved' : 'Settings up to date');
    if (noticeTimerRef.current != null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setSaveNotice(null), 2200);
  };

  const addPermissionRule = () => {
    const tool = draftTool.trim();
    const action = draftAction;
    const pattern = action === 'ask' ? '' : draftPattern.trim();
    const next = [...(settings.permissions ?? [])];
    next.push({
      tool: tool || '*',
      action,
      ...(pattern ? { pattern } : {}),
    });
    onPatch({ permissions: next });
    setDraftTool('*');
    setDraftAction('ask');
    setDraftPattern('');
  };

  const envToText = (env: Record<string, string> | undefined) =>
    Object.entries(env ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

  const parseEnvText = (text: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
      const idx = normalized.indexOf('=');
      if (idx <= 0) continue;
      const key = normalized.slice(0, idx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let value = normalized.slice(idx + 1);
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      out[key] = value;
    }
    return out;
  };

  useEffect(() => {
    if (!open) return;
    setBaseline(JSON.stringify(settings));
    setEnvDraft(envToText(settings.envVars));
    setSaveNotice(null);
    navigator.storage?.estimate?.().then((estimate) => {
      setUsage({ used: estimate.usage ?? 0, quota: estimate.quota ?? 0 });
    }).catch(() => setUsage(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Settings"
      subtitle="Local-first. Nothing is sent anywhere except your chosen model provider."
      wide
      headerActions={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {saveNotice ? (
            <span className="tag ok-tag" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Icon name="check" size={11} /> {saveNotice}
            </span>
          ) : dirty ? (
            <span className="tag warn-tag">Unsaved changes</span>
          ) : null}
          <button className={`btn tiny ${dirty ? 'primary' : ''}`} onClick={handleSave} title="Save settings">
            <Icon name="save" size={11} /> Save
          </button>
        </div>
      }
    >
      <div className="settings">
        <nav className="settings-nav">
          {([
            ['agent', 'Agent', 'sparkles'],
            ['workspace', 'Workspace', 'folder'],
            ['data', 'Data', 'layers'],
          ] as [Tab, string, string][]).map(([id, label, icon]) => (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              <Icon name={icon} size={14} /> {label}
            </button>
          ))}
        </nav>

        <div className="settings-body">
          {tab === 'agent' && (
            <>
              <SectionTitle hint="how the agent behaves">Reasoning</SectionTitle>

              <div className="setting-row">
                <div>
                  <strong>Temperature</strong>
                  <em>Lower is more deterministic. 0.1–0.3 is right for code.</em>
                </div>
                <div className="range-wrap">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.temperature}
                    onChange={(e) => onPatch({ temperature: Number(e.target.value) })}
                  />
                  <span>{settings.temperature.toFixed(2)}</span>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <strong>Max output tokens</strong>
                  <em>Per response. Use 0 for no custom cap where supported; APIs still enforce model limits.</em>
                </div>
                <NumberDraftInput
                  className="num"
                  min={0}
                  step={256}
                  value={settings.maxTokens}
                  onCommit={(maxTokens) => onPatch({ maxTokens })}
                />
              </div>

              <div className="setting-row">
                <div>
                  <strong>Max agent steps</strong>
                  <em>Tool-call rounds before it stops. Use 0 for unlimited; stop manually (API costs can continue).</em>
                </div>
                <NumberDraftInput
                  className="num"
                  min={0}
                  step={1}
                  value={settings.maxSteps}
                  onCommit={(maxSteps) => onPatch({ maxSteps })}
                />
              </div>

              <SectionTitle hint="safety gates">Permissions</SectionTitle>

              <div className="setting-row">
                <div>
                  <strong>Auto-approve file edits</strong>
                  <em>When off, every write shows a diff you must accept.</em>
                </div>
                <Toggle checked={settings.autoApproveWrites} onChange={(v) => onPatch({ autoApproveWrites: v })} />
              </div>

              <div className="setting-row">
                <div>
                  <strong>Auto-approve shell commands</strong>
                  <em>Bridge only. Leave off unless you trust the run.</em>
                </div>
                <Toggle checked={settings.autoApproveCommands} onChange={(v) => onPatch({ autoApproveCommands: v })} />
              </div>

              <SectionTitle hint="allow / deny / ask rules for the agent">Permission rules</SectionTitle>
              <div className="setting-card">
                <div className="card-head">
                  <strong>{(settings.permissions ?? []).length} rule(s)</strong>
                </div>
                {(settings.permissions ?? []).length === 0 && (
                  <p className="micro" style={{ margin: '0 0 8px' }}>
                    No custom rules — file edits and shell commands ask for approval unless auto-approve is on.
                  </p>
                )}
                {(settings.permissions ?? []).map((rule, index) => (
                  <div className="setting-row" key={`${rule.tool ?? 'all'}-${index}`}>
                    <div>
                      <strong>
                        {rule.tool ?? '*'} → {rule.action}
                      </strong>
                      {rule.pattern && <em> pattern: {rule.pattern}</em>}
                    </div>
                    <button
                      className="btn tiny"
                      onClick={() => onPatch({ permissions: (settings.permissions ?? []).filter((_, i) => i !== index) })}
                    >
                      remove
                    </button>
                  </div>
                ))}
                <div className="setting-row">
                  <div className="field-row">
                    <label className="field">
                      <span>tool</span>
                      <input value={draftTool} onChange={(e) => setDraftTool(e.target.value)} placeholder="*" />
                    </label>
                    <label className="field">
                      <span>action</span>
                      <select value={draftAction} onChange={(e) => setDraftAction(e.target.value as PermissionAction)}>
                        <option value="ask">ask</option>
                        <option value="allow">allow</option>
                        <option value="deny">deny</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>pattern (shell)</span>
                      <input value={draftPattern} onChange={(e) => setDraftPattern(e.target.value)} placeholder="e.g. ^npm (test|run)" />
                    </label>
                  </div>
                  <div className="row-gap" style={{ marginTop: 8 }}>
                    <button className="btn tiny" onClick={addPermissionRule}>
                      Add rule
                    </button>
                  </div>
                </div>
              </div>

              <div className="setting-row">
                <div>
                  <strong>Follow the agent</strong>
                  <em>Open each file the agent touches in the editor.</em>
                </div>
                <Toggle checked={settings.follow} onChange={(v) => onPatch({ follow: v })} />
              </div>

              <div className="setting-row">
                <div>
                  <strong>Auto route and balance</strong>
                  <em>Rotate identical provider/model keys per request and retry another connection before streaming.</em>
                </div>
                <Toggle checked={settings.autoRoute} onChange={(v) => onPatch({ autoRoute: v })} />
              </div>

              <div className="setting-row">
                <div>
                  <strong>Dev relay</strong>
                  <em>Route provider calls through the Vite dev server to dodge CORS. Dev builds only.</em>
                </div>
                <Toggle checked={settings.useDevProxy} onChange={(v) => onPatch({ useDevProxy: v })} />
              </div>

              <SectionTitle hint="appended to every request">System prompt</SectionTitle>
              <textarea
                className="prompt-box"
                value={settings.systemPrompt}
                onChange={(e) => onPatch({ systemPrompt: e.target.value })}
                rows={10}
                spellCheck={false}
              />
              <div className="row-end">
                <button className="btn tiny" onClick={onResetPrompt}>
                  <Icon name="undo" size={11} /> Reset to default
                </button>
                <span className="micro">{(settings.systemPrompt.length / 1000).toFixed(1)}k chars</span>
              </div>
            </>
          )}

          {tab === 'workspace' && (
            <>
              <SectionTitle hint="where the agent is allowed to work">Access</SectionTitle>

              <div className="choice-grid">
                <button
                  className={`choice ${settings.workspaceKind === 'browser' ? 'on' : ''}`}
                  onClick={() => onPatch({ workspaceKind: 'browser' })}
                >
                  <Icon name="folder" size={16} />
                  <strong>Browser folder</strong>
                  <em>Read and write approved files, with static previews. No bridge install required.</em>
                </button>
                <button
                  className={`choice ${settings.workspaceKind === 'bridge' ? 'on' : ''}`}
                  onClick={() => onPatch({ workspaceKind: 'bridge' })}
                >
                  <Icon name="terminal" size={16} />
                  <strong>Optional local bridge</strong>
                  <em>Adds shell commands and project dev-server previews. Start it from a terminal when needed.</em>
                </button>
              </div>

              <div className="setting-card">
                <div className="card-head">
                  <span className="tag">{workspace ? workspace.kind : 'not connected'}</span>
                  <strong>{workspace?.label ?? 'No workspace connected'}</strong>
                </div>
                <div className="row-gap">
                  <button className="btn" onClick={onPickFolder}>
                    <Icon name="folder" size={13} /> Open a folder
                  </button>
                  <button className="btn" onClick={onConnectBridge} disabled={bridgeBusy}>
                    <Icon name="terminal" size={13} /> {bridgeBusy ? 'Connecting…' : 'Connect bridge'}
                  </button>
                </div>
                {bridgeError && (
                  <div className="mini-error">
                    <Icon name="alert" size={12} /> {bridgeError}
                  </div>
                )}
              </div>

              <div className="setting-card">
                <div className="card-head">
                  <Icon name="terminal" size={13} />
                  <strong>Optional bridge connection</strong>
                </div>
                <div className="field">
                  <label>URL</label>
                  <input
                    value={settings.bridgeUrl}
                    onChange={(e) => onPatch({ bridgeUrl: e.target.value })}
                    spellCheck={false}
                    placeholder="http://127.0.0.1:4317"
                  />
                </div>
                <div className="field">
                  <label>Token</label>
                  <input
                    type="password"
                    value={settings.bridgeToken}
                    onChange={(e) => onPatch({ bridgeToken: e.target.value })}
                    spellCheck={false}
                    placeholder="printed when the bridge starts"
                  />
                </div>
                <pre className="code-hint">npm run bridge</pre>
                <p className="micro">
                  The bridge is a small local Node.js helper. It binds to 127.0.0.1 with a token and is only needed
                  for terminal commands or running a project dev server; basic folder access and static preview work
                  without it.
                </p>
              </div>

              <div className="setting-card">
                <div className="card-head">
                  <Icon name="terminal" size={13} />
                  <strong>Environment variables</strong>
                </div>
                <p className="micro">
                  Passed to bridge shell commands and dev-server runs. One per line: <code>KEY=value</code>. Values are stored locally in this browser; use scoped keys.
                </p>
                <div className="field">
                  <label>Variables</label>
                  <textarea
                    className="prompt-box"
                    value={envDraft}
                    onChange={(e) => {
                      const next = e.target.value;
                      setEnvDraft(next);
                      onPatch({ envVars: parseEnvText(next) });
                    }}
                    rows={6}
                    spellCheck={false}
                    placeholder={'MAKEFUN_API_KEY=...\nGITHUB_TOKEN=...'}
                  />
                </div>
                <div className="row-end">
                  <span className="micro">{Object.keys(settings.envVars ?? {}).length} variable(s)</span>
                </div>
              </div>

              <div className="setting-card">
                <div className="card-head">
                  <Icon name="play" size={13} />
                  <strong>Dev server preview</strong>
                </div>
                <p className="micro">These are defaults for new projects. Each project keeps its own preview mode and URL.</p>
                <div className="field">
                  <label>Command</label>
                  <input
                    value={settings.devCommand}
                    onChange={(e) => onPatch({ devCommand: e.target.value })}
                    spellCheck={false}
                  />
                </div>
                <div className="field-row">
                  <div className="field">
                    <label>Port</label>
                    <NumberDraftInput
                      min={1}
                      max={65535}
                      step={1}
                      value={settings.devPort}
                      onCommit={(devPort) => onPatch({ devPort })}
                    />
                  </div>
                  <div className="field">
                    <label>Preview URL</label>
                    <input
                      value={settings.devUrl}
                      onChange={(e) => onPatch({ devUrl: e.target.value })}
                      spellCheck={false}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === 'data' && (
            <>
              <SectionTitle hint="everything stays on this device">Storage</SectionTitle>

              <div className="stat-grid">
                <div>
                  <strong>{usage ? `${(usage.used / 1024 / 1024).toFixed(1)} MB` : '—'}</strong>
                  <span>used by this origin</span>
                </div>
                <div>
                  <strong>{checkpoints}</strong>
                  <span>checkpoints this session</span>
                </div>
                <div>
                  <strong>{settings.connections.filter((c) => c.apiKey.trim()).length}</strong>
                  <span>API keys stored</span>
                </div>
              </div>

              <div className="warn-block">
                <Icon name="alert" size={14} />
                <div>
                  <strong>API keys live in this browser's localStorage.</strong>
                  <p>
                    They are never sent to us — there is no backend. Any script running on this origin can read them,
                    so avoid pasting keys into a shared or untrusted deployment. Prefer a scoped key with a spend
                    limit, and rotate it if you share this machine.
                  </p>
                </div>
              </div>

              <div className="setting-card">
                <div className="card-head">
                  <Icon name="layers" size={13} />
                  <strong>Takes</strong>
                </div>
                <p className="micro">
                  Save, restore, export, or delete SZRAI takes (snapshots of chats, projects, and code milestones).
                </p>
                <div className="row-gap">
                  <button className="btn tiny" onClick={onOpenTakes} disabled={!onOpenTakes}>
                    <Icon name="layers" size={11} /> Open takes{typeof takesCount === 'number' ? ` (${takesCount})` : ''}
                  </button>
                </div>
              </div>

              <div className="setting-card">
                <div className="card-head">
                  <Icon name="trash" size={13} />
                  <strong>Clear local data</strong>
                </div>
                <div className="row-gap">
                  <button className="btn tiny" onClick={onClearCheckpoints}>
                    <Icon name="undo" size={11} /> Drop checkpoints
                  </button>
                  <button className="btn tiny ghost-danger" onClick={onWipe}>
                    <Icon name="trash" size={11} /> Wipe everything
                  </button>
                </div>
                <p className="micro">
                  Wipe removes keys, chats, takes, code milestones, attachments, generated media, the saved folder handle and the preview cache, then reloads.
                </p>
              </div>

              <div className="setting-card">
                <div className="card-head">
                  <Icon name="info" size={13} />
                  <strong>About</strong>
                </div>
                <p className="micro">
                  szrai is a browser-native coding agent. Provider-agnostic, local-first, no telemetry. Default system
                  prompt is {DEFAULT_SYSTEM_PROMPT.length} chars.
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
