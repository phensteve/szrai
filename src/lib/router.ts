import type { AppSettings, Connection } from '../types';
import { configFor, isUsable } from './vault';
import { streamChat, type LLMMessage, type StreamHandlers, type StreamResult, type ToolSchema } from './api/client';

const routeCursors = new Map<string, number>();

export interface RouteAttempt {
  connection: Connection;
  error?: string;
}

export interface RoutedResult {
  result: StreamResult;
  connection: Connection;
  attempts: RouteAttempt[];
}

function healthScore(conn: Connection): number {
  let score = conn.priority * 100;
  if (conn.status === 'ok') score -= 45;
  if (conn.status === 'error') score += 60;
  if (conn.cooldownUntil && conn.cooldownUntil > Date.now()) score += 500;
  score += Math.min(conn.latencyMs ?? 4000, 4000) / 40;
  return score;
}

/**
 * Builds a failover chain while rotating equivalent provider/model connections
 * so duplicate keys share successful requests as well as handling failures.
 */
export function buildChain(settings: AppSettings): Connection[] {
  const usable = settings.connections.filter(isUsable);
  if (!usable.length) return [];

  const pinned = usable.find((c) => c.id === settings.activeId);
  const rest = usable
    .filter((c) => c.id !== pinned?.id)
    .sort((a, b) => healthScore(a) - healthScore(b));

  if (!settings.autoRoute) {
    return pinned ? [pinned] : [rest[0]];
  }

  const ordered = pinned ? [pinned, ...rest] : rest;
  const first = ordered[0];
  const equivalent = (conn: Connection) =>
    conn.providerId === first.providerId &&
    conn.model === first.model &&
    conn.baseUrl.trim().replace(/\/+$/, '').toLowerCase() ===
      first.baseUrl.trim().replace(/\/+$/, '').toLowerCase();
  const group = ordered.filter(equivalent);
  if (group.length < 2) return ordered;

  const key = `${first.providerId}|${first.baseUrl.trim().replace(/\/+$/, '').toLowerCase()}|${first.model}`;
  const cursor = routeCursors.get(key) ?? 0;
  routeCursors.set(key, (cursor + 1) % group.length);
  const rotated = [...group.slice(cursor % group.length), ...group.slice(0, cursor % group.length)];
  return [...rotated, ...ordered.filter((conn) => !equivalent(conn))];
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)))
  );
}

export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Streams from the best available provider, failing over when a request dies
 * before any tokens were produced. Health is reported via onAttempt so the UI
 * can show a live mesh.
 */
export async function streamRouted(opts: {
  settings: AppSettings;
  messages: LLMMessage[];
  tools: ToolSchema[];
  signal: AbortSignal;
  handlers: StreamHandlers;
  onAttempt?: (attempt: RouteAttempt, index: number) => void;
}): Promise<RoutedResult> {
  const chain = buildChain(opts.settings);
  if (!chain.length) {
    throw new Error(
      'No usable provider. Open the Mesh panel and add an API key for at least one provider.',
    );
  }

  const attempts: RouteAttempt[] = [];
  let lastError: unknown = null;

  for (let i = 0; i < chain.length; i++) {
    const conn = chain[i];
    if (opts.signal.aborted) throw new DOMException('Aborted', 'AbortError');

    let emitted = false;
    const wrapped: StreamHandlers = {
      onText: (delta) => {
        emitted = true;
        opts.handlers.onText?.(delta);
      },
      onReasoning: (delta) => opts.handlers.onReasoning?.(delta),
      onToolCallStart: (call) => {
        emitted = true;
        opts.handlers.onToolCallStart?.(call);
      },
    };

    opts.onAttempt?.({ connection: conn }, i);

    try {
      const result = await streamChat({
        settings: configFor(conn, opts.settings),
        messages: opts.messages,
        tools: opts.tools,
        signal: opts.signal,
        handlers: wrapped,
      });
      return {
        result,
        connection: result.appliedModel && result.appliedModel !== conn.model
          ? { ...conn, model: result.appliedModel }
          : conn,
        attempts,
      };
    } catch (err) {
      lastError = err;
      if (isAbortError(err)) throw err;
      const message = describeError(err);
      attempts.push({ connection: conn, error: message });
      opts.onAttempt?.({ connection: conn, error: message }, i);

      // Mid-stream failure: do not silently graft another model's output on top.
      if (emitted) throw err;

      // Surface rate limits via onAttempt/onRoute so the UI can set cooldowns;
      // never mutate the connection object in place (it is React state).
      if (i === chain.length - 1) break;
    }
  }

  const summary = attempts
    .map((a) => `• ${a.connection.label} (${a.connection.model}): ${a.error?.split('\n')[0]}`)
    .join('\n');
  throw new Error(
    `All ${attempts.length} provider${attempts.length === 1 ? '' : 's'} failed.\n${summary}\n\nLast error: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}
