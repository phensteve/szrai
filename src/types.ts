export type Role = 'user' | 'assistant' | 'system';

export type ToolStatus = 'pending' | 'running' | 'ok' | 'error' | 'rejected';

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, any>;
  status: ToolStatus;
  result?: string;
  startedAt?: number;
  endedAt?: number;
}

export interface Attachment {
  path: string;
  content: string;
  truncated?: boolean;
  mimeType?: string;
  sizeBytes?: number;
  dataRef?: string;
}

export interface GeneratedMediaRef {
  id: string;
  kind: 'image' | 'video' | 'audio';
  mimeType: string;
  filename: string;
  sizeBytes: number;
  provider: string;
  model: string;
  /** Optional data URL for small outputs (e.g. SVG/audio/html) when no blob store is needed. */
  dataUrl?: string;
}

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
  attachments?: Attachment[];
  media?: GeneratedMediaRef[];
  createdAt: number;
  model?: string;
  provider?: string;
  error?: string;
  plan?: boolean;
  usage?: { input: number; output: number };
  /** Why the model stopped: 'stop' | 'tool_calls' | 'length' | ... (provider-specific). */
  finishReason?: string;
  thoughtDurationMs?: number;
  revealThought?: boolean;
  /** Set when this assistant message is a generated SZRAI prompt for a project (seezrr), so the UI can offer "Send to szrai". */
  promptForProjectId?: string;
}

export type Protocol = 'openai' | 'anthropic' | 'google' | 'stability';

export interface ProviderPreset {
  id: string;
  name: string;
  protocol: Protocol;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  keyless?: boolean;
  hint?: string;
  docs?: string;
  headers?: Record<string, string>;
  mediaOnly?: boolean;
  revealThought?: boolean;
}

export type ConnStatus = 'unconfigured' | 'unknown' | 'checking' | 'ok' | 'error';

export interface ConnectionStats {
  requests: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
}

export interface Connection {
  id: string;
  providerId: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  enabled: boolean;
  priority: number;
  contextWindow: number;
  status: ConnStatus;
  latencyMs?: number;
  lastError?: string;
  lastChecked?: number;
  cooldownUntil?: number;
  models?: string[];
  stats: ConnectionStats;
}

/** Everything the request layer needs, resolved from a connection. */
export interface ModelConfig {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  useDevProxy: boolean;
  /** Optional local bridge relay, used when a production build cannot reach a provider directly. */
  relay?: { baseUrl: string; token: string };
  /** Show the model's reasoning/thought content inline instead of hiding it. */
  revealThought?: boolean;
  /** Context window token limit for this model configuration. */
  contextWindow: number;
}

export type PermissionAction = 'allow' | 'deny' | 'ask';

/** One allow/deny/ask rule. `tool` defaults to `*` (every tool). */
export interface PermissionRule {
  tool?: string;
  action: PermissionAction;
  /** Shell command pattern (regex source) for run_command; substring-friendly when unset. */
  pattern?: string;
}

export interface AppSettings {
  connections: Connection[];
  activeId: string | null;
  autoRoute: boolean;
  temperature: number;
  maxTokens: number;
  maxSteps: number;
  systemPrompt: string;
  autoApproveWrites: boolean;
  autoApproveCommands: boolean;
  /** Granular allow/deny/ask rules. Empty list = defaults (writes ask, commands ask). */
  permissions: PermissionRule[];
  useDevProxy: boolean;
  workspaceKind: 'browser' | 'bridge';
  bridgeUrl: string;
  bridgeToken: string;
  devCommand: string;
  devPort: number;
  devUrl: string;
  previewMode: 'snapshot' | 'dev';
  follow: boolean;
  /** Environment variables passed to bridge shell/dev commands (KEY=VALUE). */
  envVars: Record<string, string>;
}

export interface Session {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  projectId?: string;
}

export interface WorkspaceProject {
  id: string;
  name: string;
  kind: 'browser' | 'bridge';
  /** Optional subdirectory inside the linked workspace to treat as this project's root (e.g. /apps/web). */
  workdir?: string;
  bridgeUrl?: string;
  bridgeToken?: string;
  previewMode?: 'snapshot' | 'dev';
  devCommand?: string;
  devPort?: number;
  devUrl?: string;
  createdAt: number;
}

export interface Checkpoint {
  id: string;
  label: string;
  at: number;
  files: { path: string; before: string | null }[];
}

/** One file the agent changed, with enough history to diff and revert it. */
export interface FileChange {
  id: string;
  sessionId: string;
  path: string;
  before: string | null;
  after: string | null;
  tool: string;
  at: number;
  added: number;
  removed: number;
  /** Project that owns this change. Absent on changes written by older builds. */
  projectId?: string;
  projectName?: string;
}

/** A linked project as captured inside a take. Credentials are never included. */
export interface TakeProject {
  id: string;
  name: string;
  kind: 'browser' | 'bridge';
  workdir?: string;
  bridgeUrl?: string;
  previewMode?: 'snapshot' | 'dev';
  devCommand?: string;
  devPort?: number;
  devUrl?: string;
  createdAt: number;
}

export interface TakeMilestone extends FileChange {
  projectId: string;
  projectName: string;
  sessionTitle: string;
}

export interface Take {
  format: 'szrai-take';
  version: 3;
  id: string;
  name: string;
  createdAt: number;
  updatedAt?: number;
  /** All chat sessions captured in this take, across every linked project plus seezrr. */
  sessions: Session[];
  /** Linked projects open when the take was saved (no bridge tokens). */
  projects: TakeProject[];
  /** All file edits/milestones captured in this take, grouped by their own project. */
  milestones: TakeMilestone[];
  /** Every project touched by this take: opened projects plus milestone owners. */
  projectIds: string[];
  projectNames: string[];
}

export interface TakeSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt?: number;
  projectIds: string[];
  projectNames: string[];
  sessionCount: number;
  milestoneCount: number;
}

/** A preference szrai has learned. Rules are explicit, editable and local-only. */
export interface LearningRule {
  id: string;
  /** Short, imperative instruction, e.g. "Prefer TypeScript over JavaScript". */
  text: string;
  scope: 'global' | 'project';
  /** Set for project-scoped rules. */
  projectId?: string;
  projectName?: string;
  createdAt: number;
  /** How many times this rule has been confirmed through continued use. */
  uses: number;
}

export interface LearningState {
  format: 'szrai-learning';
  version: 1;
  rules: LearningRule[];
  updatedAt: number;
}

export interface ApprovalRequest {
  kind: 'write' | 'delete' | 'command' | 'subagent';
  /** Which agent requested the action; delegated actions are labelled in the approval UI. */
  source?: 'lead' | 'subagent';
  title: string;
  detail: string;
  path?: string;
  /** Source path for move approvals, so delegated prompts can rebase both ends. */
  fromPath?: string;
  command?: string;
  diff?: { path: string; before: string; after: string };
}

export interface ProbeStep {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
  skipped?: boolean;
}

export interface ProbeReport {
  ok: boolean;
  latencyMs: number;
  steps: ProbeStep[];
  models?: string[];
  modelCount?: number;
}
