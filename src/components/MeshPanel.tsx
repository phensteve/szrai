import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, Connection, ProbeReport } from '../types';
import { PRESETS, getPreset } from '../lib/providers';
import { hasKey, maskKey, statusText } from '../lib/vault';
import { mediaKindsFor } from '../lib/media';
import { Icon } from './Icon';
import { Spinner, Toggle } from './ui';

const RETIRED_NVIDIA_MODEL = 'openai/gpt-oss-120b';

function toneFor(conn: Connection, inUse: boolean): 'ok' | 'warn' | 'bad' | 'idle' | 'busy' {
  if (inUse || conn.status === 'checking') return 'busy';
  if (!hasKey(conn)) return 'idle';
  if (conn.status === 'ok') return 'ok';
  if (conn.status === 'error') return 'bad';
  return 'warn';
}

function ProbeList({ report }: { report: ProbeReport }) {
  return (
    <div className="probe">
      <div className={`probe-head ${report.ok ? 'ok' : 'bad'}`}>
        <Icon name={report.ok ? 'check' : 'alert'} size={12} />
        {report.ok ? 'All checks passed' : 'Some checks failed'}
        <span>{report.latencyMs}ms</span>
      </div>
      {report.steps.map((step) => (
        <div key={step.name} className={`probe-step ${step.ok ? 'ok' : step.skipped ? 'skip' : 'bad'}`}>
          <span className="probe-name">{step.name}</span>
          <span className="probe-detail">{step.detail}</span>
          {step.ms > 0 && <span className="probe-ms">{step.ms}ms</span>}
        </div>
      ))}
    </div>
  );
}

function ConnectionCard({
  conn,
  index,
  inUse,
  settings,
  report,
  testing,
  onUpdate,
  onRemove,
  onTest,
  onFetchModels,
  onCloneModel,
  onSetActive,
  onReorder,
  onTestMedia,
  mediaTesting,
}: {
  conn: Connection;
  index: number;
  inUse: boolean;
  settings: AppSettings;
  report?: ProbeReport;
  testing: boolean;
  onUpdate: (patch: Partial<Connection>) => void;
  onRemove: () => void;
  onTest: (deep: boolean) => void;
  onFetchModels: () => void;
  onCloneModel: () => void;
  onSetActive: () => void;
  onReorder: (dir: -1 | 1) => void;
  onTestMedia: (kind: 'image' | 'video') => void;
  mediaTesting: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const preset = getPreset(conn.providerId);
  const active = !preset.mediaOnly && settings.activeId === conn.id;
  const mediaKinds = useMemo(() => (hasKey(conn) ? mediaKindsFor(conn) : []), [conn]);
  const models = useMemo(() => {
    const set = new Set([...(conn.models ?? []), ...preset.models, conn.model].filter(Boolean));
    return [...set];
  }, [conn.models, conn.model, preset.models]);

  return (
    <div className={`conn ${active ? 'active' : ''} ${inUse ? 'in-use' : ''} ${conn.enabled ? '' : 'disabled'}`}>
      <div className="conn-head">
        <button className="conn-grip" onClick={() => setOpen((v) => !v)} title="Edit">
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
        </button>
        <span className={`conn-dot dot dot-${toneFor(conn, inUse)}`} />
        <button className="conn-title" onClick={() => setOpen((v) => !v)}>
          <span>{conn.label}</span>
          <em>
            {statusText(conn)}
            {conn.lastError ? ' · error' : ''}
          </em>
        </button>
        {active && <span className="tag active-tag">active</span>}
        {inUse && <span className="tag using-tag">in use</span>}
        <div className="conn-order">
          <button className="icon-btn tiny" onClick={() => onReorder(-1)} disabled={index === 0} title="Higher priority">
            <Icon name="chevronUp" size={10} />
          </button>
          <button className="icon-btn tiny" onClick={() => onReorder(1)} title="Lower priority">
            <Icon name="chevronDown" size={10} />
          </button>
        </div>
        <Toggle checked={conn.enabled} onChange={(v) => onUpdate({ enabled: v })} label={`Enable ${conn.label}`} />
      </div>

      <div className="conn-model">
        <Icon name="code" size={10} />
        <span title={conn.model}>{conn.model || 'no model set'}</span>
        {preset.mediaOnly && <span className="tag">image only</span>}
        {!hasKey(conn) && <span className="tag warn-tag">key needed</span>}
      </div>

      {open && (
        <div className="conn-body">
          <div className="field">
            <label>Provider</label>
            <select
              value={conn.providerId}
              onChange={(e) => {
                const next = getPreset(e.target.value);
                onUpdate({ providerId: next.id, baseUrl: next.baseUrl, model: next.defaultModel });
              }}
            >
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Base URL</label>
            <input
              value={conn.baseUrl}
              onChange={(e) => onUpdate({ baseUrl: e.target.value })}
              placeholder="https://api.example.com/v1"
              spellCheck={false}
            />
          </div>

          <div className="field">
            <label>
              API key
              {preset.keyless && <em> · optional for local</em>}
            </label>
            <div className="input-row">
              <input
                type={showKey ? 'text' : 'password'}
                value={conn.apiKey}
                onChange={(e) => onUpdate({ apiKey: e.target.value, status: 'unknown' })}
                placeholder={preset.keyless ? 'not required' : 'paste key…'}
                spellCheck={false}
                autoComplete="off"
              />
              <button className="icon-btn" onClick={() => setShowKey((v) => !v)} title={showKey ? 'Hide' : 'Show'}>
                <Icon name={showKey ? 'eyeOff' : 'eye'} size={13} />
              </button>
            </div>
            {conn.apiKey && <span className="micro">{maskKey(conn.apiKey)}</span>}
          </div>

          <div className="field">
            <label>{preset.mediaOnly ? 'Image model' : 'Model'} <em> · optional until tested</em></label>
            <div className="input-row">
              <input
                value={conn.model}
                onChange={(e) => onUpdate({ model: e.target.value, status: 'unknown' })}
                list={`models-${conn.id}`}
                placeholder={preset.defaultModel || 'model id'}
                spellCheck={false}
              />
              <datalist id={`models-${conn.id}`}>
                {models.map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
              <button
                className="chip-btn"
                onClick={onFetchModels}
                title={preset.mediaOnly ? 'List supported image services' : 'Fetch the live model list'}
              >
                <Icon name="refresh" size={11} /> models
              </button>
            </div>
            {conn.providerId === 'nvidia' && conn.model === RETIRED_NVIDIA_MODEL && (
              <div className="model-retired">
                <span>This NVIDIA model retired on Sep 3, 2026.</span>
                <button
                  className="btn tiny"
                  onClick={() =>
                    onUpdate({
                      model: preset.defaultModel,
                      models: conn.models?.filter((model) => model !== RETIRED_NVIDIA_MODEL),
                      status: 'unknown',
                      lastError: undefined,
                      cooldownUntil: undefined,
                    })
                  }
                >
                  Switch to Nemotron 3.5
                </button>
              </div>
            )}
          </div>

          <div className="field-row">
            <div className="field">
              <label>Context window</label>
              <input
                type="number"
                value={conn.contextWindow}
                onChange={(e) => onUpdate({ contextWindow: Number(e.target.value) || 128000 })}
                min={8000}
                step={1000}
              />
            </div>
            <div className="field">
              <label>Priority</label>
              <input
                type="number"
                value={conn.priority}
                onChange={(e) => onUpdate({ priority: Number(e.target.value) || 0 })}
                min={0}
              />
            </div>
          </div>

          <div className="conn-actions">
            {!preset.mediaOnly && (
              <button className="btn tiny" onClick={onSetActive} disabled={active}>
                <Icon name="check" size={11} /> {active ? 'Active' : 'Use'}
              </button>
            )}
            <button className="btn tiny" onClick={onCloneModel} title="Add another model using this same API key">
              <Icon name="plus" size={11} /> Add model
            </button>
            <button className="btn tiny" onClick={() => onTest(false)} disabled={testing}>
              {testing ? <Spinner size={11} /> : <Icon name="zap" size={11} />} Test + list
            </button>
            {!preset.mediaOnly && (
              <button className="btn tiny" onClick={() => onTest(true)} disabled={testing} title="Also checks tool calling">
                <Icon name="brain" size={11} /> Deep
              </button>
            )}
            {mediaKinds.includes('image') && (
              <button
                className="btn tiny"
                onClick={() => onTestMedia('image')}
                disabled={mediaTesting}
                title="Generate one small test image to verify the key and generation pipeline (may spend one credit)"
              >
                {mediaTesting ? <Spinner size={11} /> : <Icon name="palette" size={11} />}
                Test image
              </button>
            )}
            {mediaKinds.includes('video') && (
              <button
                className="btn tiny"
                onClick={() => onTestMedia('video')}
                disabled={mediaTesting}
                title="Generate one tiny test video to verify the key and generation pipeline (may spend credits)"
              >
                {mediaTesting ? <Spinner size={11} /> : <Icon name="play" size={11} />}
                Test video
              </button>
            )}
            <button className="btn tiny ghost-danger" onClick={onRemove} title="Remove">
              <Icon name="trash" size={11} />
            </button>
          </div>

          {conn.lastError && !report && (
            <div className="mini-error">
              <Icon name="alert" size={11} />
              <span>{conn.lastError}</span>
            </div>
          )}
          {report && <ProbeList report={report} />}
          {preset.hint && <p className="conn-hint">{preset.hint}</p>}
        </div>
      )}
    </div>
  );
}

export function MeshPanel({
  settings,
  reports,
  testing,
  mediaTesting,
  activeProviderIds,
  onUpdate,
  onAdd,
  onRemove,
  onTest,
  onTestAll,
  onTestAllMedia,
  onFetchModels,
  onCloneModel,
  onSetActive,
  onReorder,
  onToggleAutoRoute,
  onTestMedia,
}: {
  settings: AppSettings;
  reports: Record<string, ProbeReport>;
  testing: Record<string, boolean>;
  mediaTesting: Record<string, boolean>;
  activeProviderIds: string[];
  onUpdate: (id: string, patch: Partial<Connection>) => void;
  onAdd: (providerId: string) => void;
  onRemove: (id: string) => void;
  onTest: (id: string, deep: boolean) => void;
  onTestAll: () => void;
  onTestAllMedia: () => void;
  onFetchModels: (id: string) => void;
  onCloneModel: (id: string) => void;
  onSetActive: (id: string) => void;
  onReorder: (id: string, dir: -1 | 1) => void;
  onToggleAutoRoute: () => void;
  onTestMedia: (id: string, kind: 'image' | 'video') => void;
}) {
  const [addId, setAddId] = useState('anthropic');
  const conns = [...settings.connections].sort((a, b) => a.priority - b.priority);
  const ready = settings.connections.filter((c) => c.status === 'ok').length;
  const configured = settings.connections.filter(hasKey).length;
  const anyTesting = Object.values(testing).some(Boolean);
  const listRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef(settings.connections.length);

  useEffect(() => {
    if (settings.connections.length > prevCountRef.current) {
      const el = listRef.current;
      if (el) {
        requestAnimationFrame(() => {
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        });
      }
    }
    prevCountRef.current = settings.connections.length;
  }, [settings.connections.length]);

  return (
    <div className="panel">
      <header className="panel-head">
        <span className="panel-title">Provider mesh</span>
        <div className="mesh-legend">
          <span><i className="dot dot-busy" /> in use</span>
          <span><i className="dot dot-ok" /> available</span>
        </div>
        <button className="chip-btn" onClick={onTestAll} disabled={anyTesting}>
          {anyTesting ? <Spinner size={11} /> : <Icon name="zap" size={11} />} Test all
        </button>
        <button
          className="chip-btn"
          onClick={onTestAllMedia}
          disabled={Object.keys(mediaTesting).length > 0}
          title="Generate one small test image on every connected provider that can generate media (spends one credit per provider)"
        >
          {Object.keys(mediaTesting).length > 0 ? <Spinner size={11} /> : <Icon name="play" size={11} />} Test media
        </button>
      </header>

      <div className="mesh-summary">
        <div>
          <strong>{configured}</strong>
          <span>configured</span>
        </div>
        <div>
          <strong>{ready}</strong>
          <span>healthy</span>
        </div>
        <button className={`route-toggle ${settings.autoRoute ? 'on' : ''}`} onClick={onToggleAutoRoute}>
          <Icon name="route" size={12} />
          balance + failover {settings.autoRoute ? 'on' : 'off'}
        </button>
      </div>

      <p className="mesh-note">
        Multi-step plans are reviewed by up to two other configured models in parallel using read-only workspace tools,
        feeding the lead model as untrusted advisory context. This uses each provider’s API quota; unavailable, errored
        and cooling-down connections are skipped, and identical provider/model/base-url duplicates are deduplicated.
      </p>

      <div className="conn-list" ref={listRef}>
        {conns.map((conn, index) => (
          <ConnectionCard
            key={conn.id}
            conn={conn}
            index={index}
            inUse={activeProviderIds.includes(conn.id)}
            settings={settings}
            report={reports[conn.id]}
            testing={!!testing[conn.id]}
            mediaTesting={!!mediaTesting[conn.id]}
            onUpdate={(patch) => onUpdate(conn.id, patch)}
            onRemove={() => onRemove(conn.id)}
            onTest={(deep) => onTest(conn.id, deep)}
            onTestMedia={(kind) => onTestMedia(conn.id, kind)}
            onFetchModels={() => onFetchModels(conn.id)}
            onCloneModel={() => onCloneModel(conn.id)}
            onSetActive={() => onSetActive(conn.id)}
            onReorder={(dir) => onReorder(conn.id, dir)}
          />
        ))}
      </div>

      <div className="add-provider">
        <select value={addId} onChange={(e) => setAddId(e.target.value)}>
          {PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>{preset.name}</option>
          ))}
        </select>
        <button className="btn tiny" onClick={() => onAdd(addId)}>
          <Icon name="plus" size={11} /> Add
        </button>
      </div>
    </div>
  );
}
