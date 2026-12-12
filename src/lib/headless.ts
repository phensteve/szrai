import type { ApprovalRequest } from '../types';
import { uid } from './vault';
import { runAgent, type AgentEvent } from './agent';
import type { AgentMode } from './tools';
import type { AppSettings, ChatMessage } from '../types';
import type { Workspace } from './workspace';

export interface HeadlessRunOptions {
  prompt: string;
  history?: ChatMessage[];
  workspace: Workspace;
  settings: AppSettings;
  mode?: AgentMode;
  maxSteps?: number;
  signal?: AbortSignal;
  /** Approval decider. Defaults to auto-approving (CI/scripts) — pass a deny/ask policy to gate. */
  approve?: (request: ApprovalRequest) => Promise<boolean>;
  onEvent?: (event: AgentEvent) => void;
}

export interface HeadlessRunResult {
  ok: boolean;
  error?: string;
  finalText: string;
  events: AgentEvent[];
  steps: number;
}

const AUTO_APPROVE = async (): Promise<boolean> => true;

/**
 * Headless agent run — the `opencode run` equivalent: takes a prompt (plus an
 * optional prior conversation), executes the agent loop against a workspace,
 * and streams structured AgentEvents. Returns the final assistant text.
 */
export async function runHeadless(opts: HeadlessRunOptions): Promise<HeadlessRunResult> {
  const events: AgentEvent[] = [];
  const controller = new AbortController();
  const signal = opts.signal ?? controller.signal;
  if (opts.signal) {
    opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  const approve = opts.approve ?? AUTO_APPROVE;

  const run = runAgent({
    settings: opts.settings,
    messages: [...(opts.history ?? []), { id: uid('msg'), role: 'user', content: opts.prompt, createdAt: Date.now() }],
    workspace: opts.workspace,
    signal,
    mode: opts.mode ?? 'build',
    rules: undefined,
    store: { addMessage: () => {}, patchMessage: () => {} },
    approve,
    onBeforeMutate: async () => {},
    onUsage: () => {},
    onProgress: () => {},
    onFileTouched: () => {},
    generateMedia: async () => {
      throw new Error('generate_media is not available in headless mode.');
    },
    fetchUrl: async () => {
      throw new Error('fetch_url is not available in headless mode.');
    },
    searchWeb: async () => {
      throw new Error('search_web is not available in headless mode.');
    },
    runCreative: async () => {
      throw new Error('creative_studio is not available in headless mode.');
    },
    // spawn_subagent stays available in headless mode; recursive spawning is
    // blocked inside the agent loop itself.
    disabledTools: ['generate_media', 'fetch_url', 'search_web', 'creative_studio'],
    headless: true,
    onEvent: (event) => {
      events.push(event);
      opts.onEvent?.(event);
    },
  });

  const outcome = await run.then(
    () => ({ ok: true as const, finalText: '', error: undefined as string | undefined }),
    (error: unknown) => ({
      ok: false as const,
      finalText: '',
      error: error instanceof Error ? error.message : String(error),
    }),
  );

  const lastDone = [...events].reverse().find((event) => event.type === 'done');
  const finalContent = lastDone && lastDone.type === 'done' ? lastDone.finalContent : '';
  return {
    ok: outcome.ok,
    error: outcome.error,
    finalText: finalContent,
    events,
    steps: opts.maxSteps ?? opts.settings.maxSteps,
  };
}
