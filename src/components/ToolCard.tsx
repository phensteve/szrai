import { useState } from 'react';
import type { ToolCall } from '../types';
import { Icon } from './Icon';
import { Spinner } from './ui';
import { summarizeCall } from '../lib/tools';

const TOOL_ICON: Record<string, string> = {
  list_files: 'folder',
  read_file: 'file',
  search_files: 'search',
  write_file: 'save',
  edit_file: 'wand',
  delete_path: 'trash',
  move_path: 'route',
  make_dir: 'folder',
  run_command: 'terminal',
  set_plan: 'layers',
  spawn_subagent: 'mesh',
};

function statusMeta(status: ToolCall['status']) {
  switch (status) {
    case 'running':
      return { label: 'running', tone: 'busy' };
    case 'ok':
      return { label: 'done', tone: 'ok' };
    case 'error':
      return { label: 'failed', tone: 'bad' };
    case 'rejected':
      return { label: 'declined', tone: 'warn' };
    default:
      return { label: 'queued', tone: 'idle' };
  }
}

export function ToolCard({ call }: { call: ToolCall }) {
  const isPlan = call.name === 'set_plan';
  const isSubagent = call.name === 'spawn_subagent';
  const [open, setOpen] = useState(call.status === 'error');
  const meta = statusMeta(call.status);
  const summary = summarizeCall(call.name, call.args);
  const elapsed =
    call.startedAt && call.endedAt ? Math.max(1, Math.round((call.endedAt - call.startedAt) / 100) / 10) : null;

  if (isPlan) {
    const todos: { text: string; status: string }[] = Array.isArray(call.args.todos) ? call.args.todos : [];
    return (
      <div className="plan-card">
        <div className="plan-head">
          <Icon name="layers" size={13} />
          <span>Plan</span>
          <span className="plan-count">{todos.filter((t) => t.status === 'done').length}/{todos.length}</span>
        </div>
        <ul>
          {todos.map((todo, i) => (
            <li key={i} className={`plan-${todo.status ?? 'pending'}`}>
              <span className="plan-mark">
                {todo.status === 'done' ? <Icon name="check" size={11} /> : todo.status === 'in_progress' ? <span className="pulse" /> : null}
              </span>
              <span>{todo.text}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className={`tool-card ${call.status}`}>
      <button className="tool-head" onClick={() => setOpen((v) => !v)}>
        <span className={`tool-icon ${call.status}`}>
          {call.status === 'running' ? <Spinner size={12} /> : <Icon name={TOOL_ICON[call.name] ?? 'zap'} size={12} />}
        </span>
        <span className="tool-name">{isSubagent ? 'subagent' : call.name.replace(/_/g, ' ')}</span>
        <span className="tool-summary">{summary}</span>
        <span className={`tool-status ${meta.tone}`}>{meta.label}</span>
        {elapsed != null && <span className="tool-time">{elapsed}s</span>}
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={13} className="tool-chevron" />
      </button>

      {open && (
        <div className="tool-body">
          <div className="tool-section">
            <span className="tool-label">{isSubagent ? 'task' : 'input'}</span>
            <pre>{JSON.stringify(call.args, null, 2)}</pre>
          </div>
          {call.result && (
            <div className="tool-section">
              <span className="tool-label">{isSubagent ? 'result' : 'output'}</span>
              <pre className={call.status === 'error' ? 'bad' : ''}>{call.result}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
