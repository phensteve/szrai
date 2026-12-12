import { useEffect, useState } from 'react';
import type { LearningState } from '../types';
import type { AddRuleInput } from '../lib/learning';
import { LEARNING_LIMITS } from '../lib/learning';
import { Icon } from './Icon';

export function LearningPanel({
  state,
  projectId,
  projectName,
  seed,
  onAdd,
  onRemove,
  onClear,
}: {
  state: LearningState;
  projectId: string | null;
  projectName: string;
  seed?: string;
  onAdd: (input: AddRuleInput) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState('');
  const [scope, setScope] = useState<'global' | 'project'>('global');

  useEffect(() => {
    if (seed) {
      setDraft(seed.slice(0, LEARNING_LIMITS.ruleChars));
      setScope('global');
    }
  }, [seed]);

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    onAdd({
      text,
      scope,
      projectId: scope === 'project' ? projectId ?? undefined : undefined,
      projectName: scope === 'project' ? projectName : undefined,
    });
    setDraft('');
  };

  const globalRules = state.rules.filter((rule) => rule.scope === 'global');
  const projectRules = state.rules.filter(
    (rule) => rule.scope === 'project' && (!projectId || rule.projectId === projectId),
  );
  const otherProjectRules = state.rules.filter(
    (rule) => rule.scope === 'project' && !!projectId && rule.projectId !== projectId,
  );

  const renderRule = (rule: LearningState['rules'][number]) => (
    <div key={rule.id} className="learn-rule">
      <div className="learn-rule-text">{rule.text}</div>
      <div className="learn-rule-meta">
        <span>
          {rule.scope === 'global'
            ? 'all projects'
            : rule.projectName || 'project'}
          {rule.uses > 1 ? ` · confirmed ${rule.uses}×` : ''}
        </span>
        <button className="icon-btn" title="Forget this preference" onClick={() => onRemove(rule.id)}>
          <Icon name="trash" size={12} />
        </button>
      </div>
    </div>
  );

  return (
    <div className="panel learn-panel">
      <header className="panel-head">
        <span className="panel-title">Learning</span>
        <div className="panel-actions">
          <button
            className="icon-btn"
            title="Forget everything szrai has learned"
            onClick={() => {
              if (window.confirm('Forget every learned preference? This cannot be undone.')) onClear();
            }}
            disabled={!state.rules.length}
          >
            <Icon name="trash" size={13} />
          </button>
        </div>
      </header>

      <div className="learn-body">
        <p className="learn-intro">
          Teach szrai a standing preference once and it will follow it in future chats. Rules stay on this
          device, apply to every request, and can be edited here at any time.
        </p>

        <div className="learn-compose">
          <textarea
            className="prompt-box"
            placeholder="e.g. Always use semicolons in TypeScript"
            value={draft}
            onChange={(event) => setDraft(event.target.value.slice(0, LEARNING_LIMITS.ruleChars))}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                submit();
              }
            }}
            rows={3}
            spellCheck={false}
          />
          <div className="row-end">
            <div className="learn-scope">
              <button
                className={`chip-btn ${scope === 'global' ? 'active' : ''}`}
                onClick={() => setScope('global')}
              >
                All projects
              </button>
              <button
                className={`chip-btn ${scope === 'project' ? 'active' : ''}`}
                onClick={() => setScope('project')}
                disabled={!projectId}
                title={projectId ? `Only ${projectName}` : 'Open a project first'}
              >
                This project
              </button>
            </div>
            <button className="btn primary tiny" onClick={submit} disabled={!draft.trim()}>
              <Icon name="plus" size={12} /> Remember
            </button>
          </div>
          <div className="micro">{draft.length}/{LEARNING_LIMITS.ruleChars} · saved locally</div>
        </div>

        <div className="learn-list">
          {!state.rules.length && (
            <div className="learn-empty">
              <Icon name="sparkles" size={16} />
              <span>Nothing learned yet. Tell szrai what you prefer, or use <code>/learn</code> in chat.</span>
            </div>
          )}

          {globalRules.length > 0 && (
            <section>
              <h4 className="learn-group-title">All projects</h4>
              {globalRules.map(renderRule)}
            </section>
          )}

          {projectRules.length > 0 && (
            <section>
              <h4 className="learn-group-title">{projectName || 'This project'}</h4>
              {projectRules.map(renderRule)}
            </section>
          )}

          {otherProjectRules.length > 0 && (
            <section>
              <h4 className="learn-group-title">Other projects</h4>
              {otherProjectRules.map(renderRule)}
            </section>
          )}
        </div>

        <div className="learn-foot">
          <Icon name="info" size={11} />
          <span>
            Learned rules are injected ahead of every request. Keep them short and specific — up to{' '}
            {LEARNING_LIMITS.rules} rules.
          </span>
        </div>
      </div>
    </div>
  );
}
