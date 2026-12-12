import type { Connection, ModelConfig, AppSettings } from '../types';
import { getPreset } from './providers';

const DEFAULT_CONTEXT = 128000;

/**
 * Model-specific token limits and context windows.
 * Overrides the global settings.maxTokens when a model has a known limit.
 */
const MODEL_LIMITS: Record<string, { maxTokens?: number; contextWindow?: number }> = {
  // NVIDIA NIM models
  'nvidia/nemotron-3.5-lightning-30b-a3b': { maxTokens: 8192, contextWindow: 128000 },
  'nvidia/nemotron-3.5-lightning:free': { maxTokens: 8192, contextWindow: 128000 },
  // OpenRouter models
  'anthropic/claude-sonnet-4.5': { maxTokens: 8192, contextWindow: 200000 },
  'openai/gpt-5': { maxTokens: 16384, contextWindow: 128000 },
  'google/gemini-2.5-pro': { maxTokens: 65536, contextWindow: 1047576 },
  'google/gemini-2.5-flash': { maxTokens: 1048576, contextWindow: 1047576 },
  'deepseek-chat': { maxTokens: 8192, contextWindow: 128000 },
  'claude-sonnet-4-5-20250929': { maxTokens: 8192, contextWindow: 200000 },
  // Default: no model-specific override
  default: { maxTokens: undefined, contextWindow: undefined },
};

/**
 * Get model-specific limits, falling back to global settings.
 */
export function getModelLimits(model: string, settingsMaxTokens?: number, settingsContextWindow?: number): {
  maxTokens: number;
  contextWindow: number;
} {
  const modelLimit = MODEL_LIMITS[model] ?? MODEL_LIMITS.default;
  const effectiveMaxTokens = modelLimit.maxTokens ?? settingsMaxTokens;
  const effectiveContextWindow = modelLimit.contextWindow ?? settingsContextWindow;
  return {
    maxTokens: effectiveMaxTokens ?? settingsMaxTokens ?? 4096,
    contextWindow: effectiveContextWindow ?? settingsContextWindow ?? DEFAULT_CONTEXT,
  };
}

let counter = 0;

export function uid(prefix = 'id'): string {
  counter += 1;
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${counter}`;
}

export function newConnection(providerId: string, overrides: Partial<Connection> = {}): Connection {
  const preset = getPreset(providerId);
  return {
    id: uid('conn'),
    providerId: preset.id,
    label: preset.name,
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    apiKey: '',
    enabled: true,
    priority: 10,
    contextWindow: DEFAULT_CONTEXT,
    status: 'unconfigured',
    stats: { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 },
    ...overrides,
  };
}

/** The four keys you said you have, pre-wired as a mesh. */
export function seedConnections(): Connection[] {
  return [
    newConnection('dahl', { priority: 0 }),
    newConnection('nvidia', { priority: 1 }),
    newConnection('openrouter', {
      priority: 2,
      model: 'nvidia/nemotron-3.5-lightning:free',
      contextWindow: 200000,
    }),
    newConnection('cerebras', { priority: 3 }),
  ];
}

export function hasKey(conn: Connection): boolean {
  const preset = getPreset(conn.providerId);
  return conn.apiKey.trim().length > 0 || !!preset.keyless;
}

export function isUsable(conn: Connection): boolean {
  return (
    conn.enabled &&
    !getPreset(conn.providerId).mediaOnly &&
    hasKey(conn) &&
    !!conn.model.trim() &&
    !!conn.baseUrl.trim()
  );
}

export function configFor(conn: Connection, settings: AppSettings): ModelConfig {
  const preset = getPreset(conn.providerId);
  const relay =
    settings.bridgeUrl.trim() && settings.bridgeToken.trim()
      ? { baseUrl: settings.bridgeUrl.trim(), token: settings.bridgeToken.trim() }
      : undefined;
  const modelLimits = getModelLimits(conn.model, settings.maxTokens, 128000);
  return {
    provider: conn.providerId,
    baseUrl: conn.baseUrl,
    apiKey: conn.apiKey,
    model: conn.model,
    temperature: settings.temperature,
    maxTokens: modelLimits.maxTokens,
    useDevProxy: settings.useDevProxy,
    relay,
    revealThought: preset.revealThought ?? false,
    contextWindow: modelLimits.contextWindow,
  };
}

export function activeConnection(settings: AppSettings): Connection | null {
  const byId = settings.connections.find((c) => c.id === settings.activeId);
  if (byId && isUsable(byId)) return byId;
  const usable = settings.connections.filter(isUsable);
  return usable.sort((a, b) => a.priority - b.priority)[0] ?? null;
}

export function statusText(conn: Connection): string {
  if (!hasKey(conn)) return 'no key';
  if (conn.status === 'checking') return 'testing';
  if (conn.status === 'ok') return conn.latencyMs ? `${conn.latencyMs}ms` : 'ready';
  if (conn.status === 'error') return 'error';
  if (conn.status === 'unconfigured') return 'untested';
  return 'unknown';
}

export function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return '•'.repeat(key.length);
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}
