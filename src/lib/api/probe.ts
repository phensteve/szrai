import type { AppSettings, Connection, ProbeReport, ProbeStep } from '../../types';
import { configFor } from '../vault';
import { getPreset } from '../providers';
import { authHeaders, doFetch, endpoint, listModels, pingModel } from './client';

function parseModels(json: any, protocol: string): string[] {
  if (protocol === 'google') {
    return (json.models ?? []).map((m: any) => String(m.name || '').replace(/^models\//, '')).filter(Boolean);
  }
  const list = Array.isArray(json) ? json : json.data ?? json.models ?? [];
  return list.map((m: any) => (typeof m === 'string' ? m : m?.id || m?.name)).filter(Boolean);
}

/**
 * A connection diagnostic people actually want: reachability, auth, model
 * availability, a real completion, and (optionally) tool-calling support.
 * Each step is reported separately so "/models works but chat 403s" is visible.
 */
export async function probeConnection(
  conn: Connection,
  settings: AppSettings,
  deep = false,
): Promise<ProbeReport> {
  const cfg = configFor(conn, settings);
  const started = performance.now();
  const steps: ProbeStep[] = [];
  let models: string[] = [];
  let reachable = false;
  let authOk = false;

  if (cfg.provider === 'stability') {
    models = getPreset(cfg.provider).models;
    try {
      const t0 = performance.now();
      const res = await doFetch(cfg, endpoint(cfg, '/v1/user/account'), {
        headers: authHeaders(cfg),
        signal: AbortSignal.timeout(20000),
      });
      const ms = Math.round(performance.now() - t0);
      if (!res.ok) {
        steps.push({
          name: 'API key',
          ok: false,
          detail: `Stability AI rejected the account check (HTTP ${res.status}). ${shortBody(await res.text())}`,
          ms,
        });
      } else {
        reachable = true;
        authOk = true;
        steps.push({
          name: 'API key',
          ok: true,
          detail: 'Stability AI account check succeeded.',
          ms,
        });
        steps.push({
          name: 'Image services',
          ok: true,
          detail: `${models.join(' and ')} available; Stability does not expose a live model-list endpoint.`,
          ms: 0,
        });
        steps.push({
          name: 'Generation',
          ok: true,
          detail: 'Skipped to avoid spending credits during a connection test.',
          ms: 0,
          skipped: true,
        });
      }
    } catch (err: any) {
      steps.push({
        name: 'API key',
        ok: false,
        detail: err?.message || String(err),
        ms: Math.round(performance.now() - started),
      });
    }

    return {
      ok: reachable && authOk,
      latencyMs: Math.round(performance.now() - started),
      steps,
      models: reachable ? models : undefined,
      modelCount: reachable ? models.length : undefined,
    };
  }

  // 1. Reachability + auth via the models endpoint.
  {
    const t0 = performance.now();
    try {
      const res = await doFetch(cfg, endpoint(cfg, '/models'), {
        headers: authHeaders(cfg),
        signal: AbortSignal.timeout(20000),
      });
      const ms = Math.round(performance.now() - t0);
      reachable = true;
      if (res.ok) {
        authOk = true;
        const json = await res.json();
        models = parseModels(json, cfg.provider);
        steps.push({
          name: 'Endpoint',
          ok: true,
          detail: `Reached ${hostOf(cfg.baseUrl)} and listed ${models.length} model${models.length === 1 ? '' : 's'}.`,
          ms,
        });
      } else {
        const body = await res.text();
        const authRejected = res.status === 401 || res.status === 403;
        authOk = !authRejected;
        steps.push({
          name: 'Endpoint',
          ok: true,
          detail: `Reached ${hostOf(cfg.baseUrl)}. Model listing returned HTTP ${res.status}.`,
          ms,
        });
        if (authRejected) {
          steps.push({
            name: 'Auth',
            ok: false,
            detail: `Key rejected (${res.status}). ${shortBody(body)}`,
            ms,
          });
        } else {
          steps.push({
            name: 'Auth',
            ok: true,
            detail: 'Skipped the model listing check (endpoint does not expose it). Chat test decides.',
            ms: 0,
            skipped: true,
          });
        }
      }
    } catch (err: any) {
      steps.push({
        name: 'Endpoint',
        ok: false,
        detail: err?.message || String(err),
        ms: Math.round(performance.now() - t0),
      });
    }
  }

  if (!reachable) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      steps,
    };
  }

  // 2. Model availability.
  if (!conn.model.trim()) {
    steps.push({
      name: 'Model',
      ok: models.length > 0,
      detail: models.length
        ? `Key works. Choose one of the ${models.length} listed models to enable chat.`
        : 'No model selected and the provider did not return a model list.',
      ms: 0,
    });
    steps.push({
      name: 'Chat',
      ok: models.length > 0,
      detail: models.length ? 'Skipped — select a model to test chat completions.' : 'Skipped — no model is configured.',
      ms: 0,
      skipped: models.length > 0,
    });
    return {
      ok: models.length > 0,
      latencyMs: Math.round(performance.now() - started),
      steps,
      models,
      modelCount: models.length,
    };
  }

  if (models.length) {
    const found = models.includes(conn.model);
    steps.push({
      name: 'Model',
      ok: true,
      detail: found
        ? `"${conn.model}" is available.`
        : `"${conn.model}" is not in the live list — it may still work, or may be renamed.`,
      ms: 0,
    });
  } else {
    steps.push({
      name: 'Model',
      ok: true,
      detail: 'No live model list; trusting the configured model id.',
      ms: 0,
      skipped: true,
    });
  }

  // 3. Real completion.
  if (authOk) {
    const t0 = performance.now();
    try {
      await pingModel(cfg);
      steps.push({
        name: 'Chat',
        ok: true,
        detail: 'A minimal completion succeeded and streamed back cleanly.',
        ms: Math.round(performance.now() - t0),
      });
    } catch (err: any) {
      steps.push({
        name: 'Chat',
        ok: false,
        detail: err?.message || String(err),
        ms: Math.round(performance.now() - t0),
      });
    }
  } else {
    steps.push({ name: 'Chat', ok: false, detail: 'Skipped — auth failed.', ms: 0, skipped: true });
  }

  // 4. Optional deep test: tool calling.
  if (deep && authOk) {
    const t0 = performance.now();
    try {
      const res = await doFetch(cfg, endpoint(cfg, chatPath(cfg)), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders(cfg) },
        body: JSON.stringify(toolProbeBody(cfg)),
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${shortBody(await res.text())}`);
      const json: any = await res.json();
      const calls = extractToolCalls(json, cfg.provider);
      steps.push({
        name: 'Tools',
        ok: calls > 0,
        detail:
          calls > 0
            ? `Model emitted ${calls} tool call${calls === 1 ? '' : 's'} — agent mode will work.`
            : 'Request succeeded but no tool call came back. Agent mode may be unreliable with this model.',
        ms: Math.round(performance.now() - t0),
      });
    } catch (err: any) {
      steps.push({
        name: 'Tools',
        ok: false,
        detail: err?.message || String(err),
        ms: Math.round(performance.now() - t0),
      });
    }
  }

  const failing = steps.filter((s) => !s.ok && !s.skipped);
  return {
    ok: failing.length === 0,
    latencyMs: Math.round(performance.now() - started),
    steps,
    models,
    modelCount: models.length,
  };
}

export async function fetchConnectionModels(conn: Connection, settings: AppSettings): Promise<string[]> {
  if (conn.providerId === 'stability') return getPreset(conn.providerId).models;
  return listModels(configFor(conn, settings));
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function shortBody(body: string): string {
  const text = body.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  try {
    const json = JSON.parse(body);
    const message = json?.error?.message || json?.detail || json?.message;
    if (message) return String(message).slice(0, 240);
  } catch {
    /* raw */
  }
  return text.slice(0, 240);
}

function chatPath(cfg: { provider: string }): string {
  if (cfg.provider === 'anthropic') return '/messages';
  if (cfg.provider === 'google') return '/models/' + encodeURIComponent('') + ':generateContent';
  return '/chat/completions';
}

function toolProbeBody(cfg: any): any {
  const tool = {
    name: 'echo',
    description: 'Echo back a short string.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  };
  if (cfg.provider === 'anthropic') {
    return {
      model: cfg.model,
      max_tokens: 128,
      messages: [{ role: 'user', content: 'Call the echo tool with text "ok".' }],
      tools: [{ name: tool.name, description: tool.description, input_schema: tool.parameters }],
    };
  }
  return {
    model: cfg.model,
    messages: [{ role: 'user', content: 'Call the echo tool with text "ok".' }],
    tools: [{ type: 'function', function: tool }],
    tool_choice: 'auto',
    max_tokens: 128,
    stream: false,
  };
}

function extractToolCalls(json: any, protocol: string): number {
  if (protocol === 'anthropic') {
    return (json.content ?? []).filter((b: any) => b.type === 'tool_use').length;
  }
  return (json.choices?.[0]?.message?.tool_calls ?? []).length;
}
