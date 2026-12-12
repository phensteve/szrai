import type { ModelConfig } from '../../types';
import { getPreset } from '../providers';

/* ------------------------------------------------------------------ types */

export interface LLMToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  attachments?: { name: string; mimeType: string; data: string }[];
  toolCalls?: LLMToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export interface StreamHandlers {
  onText?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  onToolCallStart?: (call: LLMToolCall) => void;
}

export interface StreamResult {
  text: string;
  reasoning: string;
  toolCalls: LLMToolCall[];
  usage?: { input: number; output: number };
  finishReason?: string;
  /** Set when the provider rejected the configured model and the request was transparently retried with another admitted model (e.g. Dahl capacity routing). */
  appliedModel?: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  models?: string[];
}

/* -------------------------------------------------------------- transport */

export function endpoint(settings: ModelConfig, path: string): string {
  const base = (settings.baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('Base URL is empty. Open Settings and set an API base URL.');
  return base + path;
}

/**
 * The local bridge can relay provider requests when the browser cannot reach
 * the API directly (production builds, strict CORS, corporate proxies).
 */
function bridgeRelay(settings: ModelConfig, url: string): string | null {
  const base = settings.relay?.baseUrl?.trim().replace(/\/+$/, '');
  const token = settings.relay?.token?.trim();
  if (!base || !token) return null;
  return `${base}/proxy?url=${encodeURIComponent(url)}`;
}

/** Resolves the URL a request should actually hit. */
export function relayUrl(settings: ModelConfig, url: string): string | null {
  if (settings.useDevProxy && import.meta.env.DEV) {
    return `${location.origin}/__proxy?url=${encodeURIComponent(url)}`;
  }
  return bridgeRelay(settings, url);
}

export function authHeaders(settings: ModelConfig): Record<string, string> {
  const preset = getPreset(settings.provider);
  const key = (settings.apiKey || '').trim();
  const headers: Record<string, string> = { ...(preset.headers || {}) };

  if (preset.protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
    if (key) headers['x-api-key'] = key;
  } else if (preset.protocol === 'google') {
    if (key) headers['x-goog-api-key'] = key;
  } else if (key) {
    headers['authorization'] = `Bearer ${key}`;
  }
  return headers;
}

function corsHint(settings: ModelConfig): string {
  if (import.meta.env.DEV && !settings.useDevProxy) {
    return 'Enable "Route requests through the dev relay" in Settings to bypass browser CORS.';
  }
  if (import.meta.env.DEV && settings.useDevProxy) {
    return 'The dev relay could not reach the provider. Check the base URL, your network, or a VPN/firewall.';
  }
  if (settings.relay?.token) {
    return 'The local bridge relay also failed. Check that the bridge is running and the token matches.';
  }
  return 'The provider may be blocking browser requests (CORS). Run the app with "npm run dev", or connect the local bridge so the built app can relay requests.';
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the provider';
  }
}

export async function doFetch(settings: ModelConfig, url: string, init: RequestInit): Promise<Response> {
  const target = hostOf(settings.useDevProxy && import.meta.env.DEV ? settings.baseUrl : url);
  const devRelay = settings.useDevProxy && import.meta.env.DEV;

  if (devRelay) {
    try {
      return await fetch(relayUrl(settings, url)!, init);
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      throw new Error(`Network error reaching the dev relay for ${target}. ${corsHint(settings)}`);
    }
  }

  try {
    return await fetch(url, init);
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    // Direct request failed — usually CORS.
    // In dev, transparently retry through the Vite relay instead of making the
    // user flip a setting (mirrors the production fallback to the bridge relay).
    if (import.meta.env.DEV) {
      // Dev always has the Vite relay available, no setting required.
      try {
        return await fetch(`${location.origin}/__proxy?url=${encodeURIComponent(url)}`, init);
      } catch (devFailure: any) {
        if (devFailure?.name === 'AbortError') throw devFailure;
      }
    }
    // Retry through the local bridge.
    const relay = bridgeRelay(settings, url);
    if (relay) {
      try {
        return await fetch(relay, init);
      } catch (again: any) {
        if (again?.name === 'AbortError') throw again;
      }
    }
    throw new Error(`Network error reaching ${target}. ${corsHint(settings)}`);
  }
}

export function httpError(status: number, body: string): Error {
  let message = body;
  try {
    const json = JSON.parse(body);
    message =
      json?.error?.message ||
      json?.error?.description ||
      json?.message ||
      json?.errors?.join?.('; ') ||
      (typeof json?.error === 'string' ? json.error : JSON.stringify(json));
  } catch {
    /* keep raw */
  }
  const hints: string[] = [];
  if (status === 401 || status === 403) hints.push('Check that the API key is valid and has access to this model.');
  if (status === 402) hints.push('The provider account may need additional credits or billing setup.');
  if (status === 404) hints.push('Check the base URL and model id.');
  if (status === 429) hints.push('Rate limit or out of quota.');
  if (status === 400 && /model/i.test(String(message))) hints.push('The model id may not exist for this provider.');
  return new Error(`HTTP ${status} — ${String(message).slice(0, 700)}${hints.length ? `\n${hints.join(' ')}` : ''}`);
}

/**
 * Some gateways (Dahl) answer a capacity-limited 429 with the full set of
 * models that are currently admitted for the caller, e.g.
 * "Other models available now: MiniMaxAI/MiniMax-M2.7, deepseek-ai/DeepSeek-V4-Flash-0731."
 * Parses those ids so the caller can retry with an admitted model.
 */
export function capacityAlternatesFromError(message: string): string[] {
  const match = /available now(?:\s*:|\s+is)?[:\s]*([^\n]+)/i.exec(message);
  if (!match) return [];
  // Stop at a sentence boundary so trailing prose (". You can switch to one of them.") is ignored.
  const segment = match[1].split(/\.\s|\r?\n/)[0] ?? '';
  const ids = segment.match(/[A-Za-z0-9_.\-\/:]{2,}/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.replace(/\.+$/, ''); // trailing punctuation belongs to the sentence, not the id
    // Looks like a model id (has a separator) and not an English stopword.
    if (!/[\/:.\-]/.test(id)) continue;
    if (/^(available|models|model|now|other|the|and)$/i.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/* ------------------------------------------------------------- SSE parser */

async function* sseData(res: Response): AsyncGenerator<string> {
  if (!res.body) throw new Error('Empty response body from provider.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, '');
      buffer = buffer.slice(nl + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
      nl = buffer.indexOf('\n');
    }
  }
  const tail = buffer.trim();
  if (tail.startsWith('data:')) yield tail.slice(5).trim();
}

/* ----------------------------------------------------------------- OpenAI */

function toOpenAIMessages(messages: LLMMessage[]): any[] {
  return messages.map((m) => {
    if (m.role === 'assistant') {
      const msg: any = { role: 'assistant', content: m.content || null };
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.arguments || '{}' },
        }));
      }
      return msg;
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content || '(no output)' };
    }
    if (m.role === 'system') return { role: 'system', content: m.content };
    const images = (m.attachments ?? []).filter((attachment) => attachment.mimeType.startsWith('image/'));
    if (!images.length) return { role: 'user', content: m.content };
    return {
      role: 'user',
      content: [
        { type: 'text', text: m.content },
        ...images.map((image) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mimeType};base64,${image.data}` },
        })),
      ],
    };
  });
}

function compatFix(body: any, text: string): boolean {
  const t = text.toLowerCase();
  if (t.includes('stream_options')) {
    delete body.stream_options;
    return true;
  }
  if (body.max_tokens !== undefined && (t.includes('max_completion_tokens') || /max_tokens.*(not supported|unsupported|unknown)/.test(t))) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
    return true;
  }
  if (body.temperature !== undefined && /temperature.*(not supported|unsupported|invalid|unknown)/.test(t)) {
    delete body.temperature;
    return true;
  }
  if (body.tool_choice && /tool_choice.*(not supported|unsupported|unknown)/.test(t)) {
    delete body.tool_choice;
    return true;
  }
  if (body.tools && /tool(s|_choice)?\b.*(not supported|unsupported|unknown|does not support)/.test(t)) {
    delete body.tools;
    delete body.tool_choice;
    return true;
  }
  return false;
}

async function openaiStream(
  settings: ModelConfig & { revealThought?: boolean },
  messages: LLMMessage[],
  tools: ToolSchema[],
  signal: AbortSignal,
  handlers: StreamHandlers,
): Promise<StreamResult> {
  const url = endpoint(settings, '/chat/completions');
  const body: any = {
    model: settings.model,
    messages: toOpenAIMessages(messages),
    stream: true,
    stream_options: { include_usage: true },
    temperature: settings.temperature,
  };
  if (settings.maxTokens > 0) body.max_tokens = settings.maxTokens;
  if (tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = 'auto';
  }

  let capacitySwapped = false;
  let appliedModel = settings.model;
  let res: Response | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    res = await doFetch(settings, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...authHeaders(settings) },
      body: JSON.stringify(body),
      signal,
    });
    if (res.ok) break;
    const text = await res.text();
    // Dahl answers a capacity-limited model with the currently admitted ids:
    // retry once with the first admitted model instead of failing the turn.
    if (res.status === 429 && !capacitySwapped) {
      const alternates = capacityAlternatesFromError(text).filter((id) => id !== appliedModel);
      if (alternates.length) {
        capacitySwapped = true;
        appliedModel = alternates[0];
        body.model = appliedModel;
        continue;
      }
    }
    if (res.status === 400 && compatFix(body, text)) continue;
    throw httpError(res.status, text);
  }
  if (!res || !res.ok) throw new Error('Request failed after compatibility retries.');

  const pending = new Map<number, { id: string; name: string; arguments: string }>();
  let text = '';
  let reasoning = '';
  let finishReason: string | undefined;
  let usage: StreamResult['usage'];

  for await (const payload of sseData(res)) {
    if (!payload || payload === '[DONE]') continue;
    let chunk: any;
    try {
      chunk = JSON.parse(payload);
    } catch {
      continue;
    }
    if (chunk.error) throw new Error(chunk.error.message || JSON.stringify(chunk.error));

    const choice = chunk.choices?.[0];
    const delta = choice?.delta;
    if (delta?.content) {
      const piece = typeof delta.content === 'string' ? delta.content : '';
      if (piece) {
        text += piece;
        handlers.onText?.(piece);
      }
    }
    const think = delta?.reasoning_content || delta?.reasoning;
    if (typeof think === 'string' && think) {
      reasoning += think;
      if (settings.revealThought) {
        text += think;
        handlers.onText?.(think);
      } else {
        handlers.onReasoning?.(think);
      }
    }
    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = typeof tc.index === 'number' ? tc.index : pending.size;
        const existing = pending.get(index) || { id: '', name: '', arguments: '' };
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.name = tc.function.name;
        if (typeof tc.function?.arguments === 'string') {
          existing.arguments += tc.function.arguments;
        } else if (tc.function?.arguments && typeof tc.function.arguments === 'object') {
          existing.arguments = JSON.stringify(tc.function.arguments);
        }
        pending.set(index, existing);
      }
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (chunk.usage) {
      usage = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
    }
  }

  const toolCalls = [...pending.values()]
    .filter((c) => c.name)
    .map((c, i) => {
      const call = { id: c.id || `call_${Date.now()}_${i}`, name: c.name, arguments: c.arguments || '{}' };
      handlers.onToolCallStart?.(call);
      return call;
    });

  return {
    text,
    reasoning,
    toolCalls,
    usage,
    finishReason,
    appliedModel: appliedModel !== settings.model ? appliedModel : undefined,
  };
}

/* -------------------------------------------------------------- Anthropic */

function parseJsonLoose(raw: string): any {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function toAnthropicMessages(messages: LLMMessage[]): { system: string; messages: any[] } {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const out: any[] = [];

  for (const m of messages) {
    if (m.role === 'system') continue;

    if (m.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: m.content || '(no output)',
      };
      const last = out[out.length - 1];
      if (last && last.role === 'user' && last.content.every((b: any) => b.type === 'tool_result')) {
        last.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
      continue;
    }

    if (m.role === 'user') {
      const content: any[] = [{ type: 'text', text: m.content || '(empty)' }];
      for (const attachment of m.attachments ?? []) {
        if (['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(attachment.mimeType)) {
          content.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: attachment.mimeType,
              data: attachment.data,
            },
          });
        } else if (attachment.mimeType === 'application/pdf') {
          content.push({
            type: 'document',
            source: {
              type: 'base64',
              media_type: attachment.mimeType,
              data: attachment.data,
            },
          });
        }
      }
      const last = out[out.length - 1];
      if (last && last.role === 'user' && last.content.every((block: any) => block.type !== 'tool_result')) {
        last.content.push(...content);
      } else {
        out.push({ role: 'user', content });
      }
      continue;
    }

    const blocks: any[] = [];
    if (m.content?.trim()) blocks.push({ type: 'text', text: m.content });
    for (const call of m.toolCalls ?? []) {
      blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: parseJsonLoose(call.arguments) });
    }
    if (!blocks.length) continue;
    const last = out[out.length - 1];
    if (last && last.role === 'assistant') {
      last.content.push(...blocks);
    } else {
      out.push({ role: 'assistant', content: blocks });
    }
  }

  return { system, messages: out };
}

async function anthropicStream(
  settings: ModelConfig & { revealThought?: boolean },
  messages: LLMMessage[],
  tools: ToolSchema[],
  signal: AbortSignal,
  handlers: StreamHandlers,
): Promise<StreamResult> {
  const url = endpoint(settings, '/messages');
  const { system, messages: converted } = toAnthropicMessages(messages);
  const body: any = {
    model: settings.model,
    max_tokens: Math.max(1, settings.maxTokens || 4096),
    messages: converted,
    temperature: settings.temperature,
    stream: true,
  };
  if (system) body.system = system;
  if (tools.length) {
    body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  }

  const res = await doFetch(settings, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...authHeaders(settings) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());

  let text = '';
  let reasoning = '';
  const blocks = new Map<number, { id: string; name: string; json: string }>();
  let usage: StreamResult['usage'];
  let finishReason: string | undefined;

  for await (const payload of sseData(res)) {
    if (!payload) continue;
    let event: any;
    try {
      event = JSON.parse(payload);
    } catch {
      continue;
    }
    switch (event.type) {
      case 'message_start': {
        const u = event.message?.usage;
        if (u) usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0 };
        break;
      }
      case 'content_block_start': {
        const block = event.content_block;
        if (block?.type === 'tool_use') {
          blocks.set(event.index, { id: block.id, name: block.name, json: '' });
          handlers.onToolCallStart?.({ id: block.id, name: block.name, arguments: '{}' });
        }
        break;
      }
      case 'content_block_delta': {
        const d = event.delta;
        if (d?.type === 'text_delta' && d.text) {
          text += d.text;
          handlers.onText?.(d.text);
        } else if (d?.type === 'input_json_delta' && typeof d.partial_json === 'string') {
          const entry = blocks.get(event.index);
          if (entry) entry.json += d.partial_json;
        } else if (d?.type === 'thinking_delta' && d.thinking) {
          reasoning += d.thinking;
          if (settings.revealThought) {
            text += d.thinking;
            handlers.onText?.(d.thinking);
          } else {
            handlers.onReasoning?.(d.thinking);
          }
        }
        break;
      }
      case 'message_delta': {
        if (event.delta?.stop_reason) finishReason = event.delta.stop_reason;
        if (event.usage) {
          usage = { input: usage?.input ?? 0, output: event.usage.output_tokens ?? usage?.output ?? 0 };
        }
        break;
      }
      case 'error': {
        throw new Error(event.error?.message || 'Anthropic stream error');
      }
      default:
        break;
    }
  }

  const toolCalls = [...blocks.values()].map((b) => ({
    id: b.id,
    name: b.name,
    arguments: b.json || '{}',
  }));

  return { text, reasoning, toolCalls, usage, finishReason };
}

/* ----------------------------------------------------------------- Gemini */

function sanitizeGeminiSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  const clean: any = {};
  for (const [key, value] of Object.entries(schema)) {
    if (['additionalProperties', '$schema', 'default', 'title', 'examples'].includes(key)) continue;
    if (key === 'properties' && value && typeof value === 'object') {
      clean.properties = Object.fromEntries(
        Object.entries(value as Record<string, any>).map(([k, v]) => [k, sanitizeGeminiSchema(v)]),
      );
    } else if (key === 'items') {
      clean.items = sanitizeGeminiSchema(value);
    } else {
      clean[key] = value;
    }
  }
  if (clean.type === 'object' && !clean.properties) clean.properties = {};
  return clean;
}

function toGeminiContents(messages: LLMMessage[]): { system: string; contents: any[] } {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const contents: any[] = [];

  for (const m of messages) {
    if (m.role === 'system') continue;

    if (m.role === 'tool') {
      const part = {
        functionResponse: {
          name: m.toolName || 'tool',
          response: { result: m.content || '(no output)' },
        },
      };
      const last = contents[contents.length - 1];
      if (last?.role === 'user') last.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      continue;
    }

    if (m.role === 'user') {
      const last = contents[contents.length - 1];
      const parts: any[] = [{ text: m.content || '(empty)' }];
      for (const attachment of m.attachments ?? []) {
        if (
          attachment.mimeType.startsWith('image/') ||
          attachment.mimeType === 'application/pdf' ||
          attachment.mimeType.startsWith('audio/') ||
          attachment.mimeType.startsWith('video/')
        ) {
          parts.push({ inlineData: { mimeType: attachment.mimeType, data: attachment.data } });
        }
      }
      if (last?.role === 'user') last.parts.push(...parts);
      else contents.push({ role: 'user', parts });
      continue;
    }

    const parts: any[] = [];
    if (m.content?.trim()) parts.push({ text: m.content });
    for (const call of m.toolCalls ?? []) {
      parts.push({ functionCall: { name: call.name, args: parseJsonLoose(call.arguments) } });
    }
    if (!parts.length) continue;
    contents.push({ role: 'model', parts });
  }

  return { system, contents };
}

async function geminiStream(
  settings: ModelConfig & { revealThought?: boolean },
  messages: LLMMessage[],
  tools: ToolSchema[],
  signal: AbortSignal,
  handlers: StreamHandlers,
): Promise<StreamResult> {
  const model = (settings.model || '').replace(/^models\//, '');
  const url = endpoint(settings, `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`);
  const { system, contents } = toGeminiContents(messages);
  const body: any = {
    contents,
    generationConfig: {
      temperature: settings.temperature,
      maxOutputTokens: settings.maxTokens > 0 ? settings.maxTokens : undefined,
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (tools.length) {
    body.tools = [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: sanitizeGeminiSchema(t.parameters),
        })),
      },
    ];
  }

  const res = await doFetch(settings, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...authHeaders(settings) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());

  let text = '';
  let reasoning = '';
  const calls: LLMToolCall[] = [];
  let usage: StreamResult['usage'];
  let finishReason: string | undefined;

  for await (const payload of sseData(res)) {
    if (!payload || payload === '[DONE]') continue;
    let chunk: any;
    try {
      chunk = JSON.parse(payload);
    } catch {
      continue;
    }
    if (chunk.error) throw new Error(chunk.error.message || JSON.stringify(chunk.error));

    for (const candidate of chunk.candidates ?? []) {
      if (candidate.finishReason) finishReason = candidate.finishReason;
      for (const part of candidate.content?.parts ?? []) {
        if (typeof part.text === 'string' && part.text) {
          text += part.text;
          handlers.onText?.(part.text);
        }
        if (part.functionCall) {
          const call: LLMToolCall = {
            id: part.functionCall.id || `call_${Date.now()}_${calls.length}`,
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args ?? {}),
          };
          calls.push(call);
          handlers.onToolCallStart?.(call);
        }
      }
    }
    if (chunk.usageMetadata) {
      usage = {
        input: chunk.usageMetadata.promptTokenCount ?? 0,
        output: chunk.usageMetadata.candidatesTokenCount ?? 0,
      };
    }
  }

  return { text, reasoning, toolCalls: calls, usage, finishReason };
}

/* -------------------------------------------------------------- dispatch */

export async function streamChat(opts: {
  settings: ModelConfig;
  messages: LLMMessage[];
  tools: ToolSchema[];
  signal: AbortSignal;
  handlers: StreamHandlers;
}): Promise<StreamResult> {
  const { settings, messages, tools, signal, handlers } = opts;
  if (!settings.model) throw new Error('No model selected. Open Settings and choose a model.');
  const preset = getPreset(settings.provider);
  if (preset.mediaOnly) throw new Error(`${preset.name} supports media generation, not chat completions.`);
  const protocol = preset.protocol;
  if (protocol === 'anthropic') return anthropicStream(settings, messages, tools, signal, handlers);
  if (protocol === 'google') return geminiStream(settings, messages, tools, signal, handlers);
  return openaiStream(settings, messages, tools, signal, handlers);
}

/* ------------------------------------------------------- models + testing */

export async function listModels(settings: ModelConfig): Promise<string[]> {
  const preset = getPreset(settings.provider);
  if (preset.mediaOnly) return [...preset.models];
  const protocol = preset.protocol;
  const signal = AbortSignal.timeout(20000);

  if (protocol === 'anthropic') {
    const res = await doFetch(settings, endpoint(settings, '/models?limit=100'), {
      headers: authHeaders(settings),
      signal,
    });
    if (!res.ok) throw httpError(res.status, await res.text());
    const json: any = await res.json();
    return (json.data ?? []).map((m: any) => m.id).filter(Boolean);
  }

  if (protocol === 'google') {
    const res = await doFetch(settings, endpoint(settings, '/models?pageSize=200'), {
      headers: authHeaders(settings),
      signal,
    });
    if (!res.ok) throw httpError(res.status, await res.text());
    const json: any = await res.json();
    return (json.models ?? [])
      .map((m: any) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  }

  const res = await doFetch(settings, endpoint(settings, '/models'), {
    headers: authHeaders(settings),
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());
  const json: any = await res.json();
  const list = Array.isArray(json) ? json : json.data ?? json.models ?? [];
  return list
    .map((m: any) => (typeof m === 'string' ? m : m?.id || m?.name))
    .filter(Boolean)
    .sort();
}

/** Sends the smallest possible real request, so success means the key + model work. */
export async function pingModel(settings: ModelConfig): Promise<void> {
  const protocol = getPreset(settings.provider).protocol;
  const signal = AbortSignal.timeout(45000);
  const model = (settings.model || '').replace(/^models\//, '');
  const headers = { 'content-type': 'application/json', ...authHeaders(settings) };

  if (protocol === 'anthropic') {
    const res = await doFetch(settings, endpoint(settings, '/messages'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
      signal,
    });
    if (!res.ok) throw httpError(res.status, await res.text());
    return;
  }

  if (protocol === 'google') {
    const res = await doFetch(settings, endpoint(settings, `/models/${encodeURIComponent(model)}:generateContent`), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
        generationConfig: { maxOutputTokens: 1 },
      }),
      signal,
    });
    if (!res.ok) throw httpError(res.status, await res.text());
    return;
  }

  const body: any = { model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false };
  let res = await doFetch(settings, endpoint(settings, '/chat/completions'), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    if (compatFix(body, text)) {
      res = await doFetch(settings, endpoint(settings, '/chat/completions'), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw httpError(res.status, await res.text());
      return;
    }
    throw httpError(res.status, text);
  }
}

/**
 * Iterates through candidate models, pinging each one, and returns the first
 * that responds successfully. Returns null when none of them work.
 */
export async function iterateWorkingModel(
  settings: ModelConfig,
  candidateModels: string[],
): Promise<string | null> {
  for (const model of candidateModels) {
    try {
      const testCfg: ModelConfig = { ...settings, model };
      await pingModel(testCfg);
      return model;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

export async function testConnection(settings: ModelConfig): Promise<TestResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  const preset = getPreset(settings.provider);
  if (!settings.baseUrl?.trim()) {
    return { ok: false, message: 'Base URL is empty.', latencyMs: elapsed() };
  }
  if (!settings.apiKey.trim() && !preset.keyless) {
    return { ok: false, message: 'Add an API key first.', latencyMs: elapsed() };
  }

  let models: string[] | undefined;
  let modelsError: string | null = null;
  try {
    models = await listModels(settings);
  } catch (err: any) {
    modelsError = err?.message || String(err);
  }

  if (!settings.model?.trim()) {
    if (models?.length) {
      return {
        ok: true,
        message: `Key works — ${models.length} models visible. Pick a model to finish setup.`,
        latencyMs: elapsed(),
        models,
      };
    }
    return { ok: false, message: modelsError || 'Set a model id.', latencyMs: elapsed(), models };
  }

  try {
    await pingModel(settings);
    return {
      ok: true,
      message: `Key, endpoint and model "${settings.model}" all work.`,
      latencyMs: elapsed(),
      models,
    };
  } catch (err: any) {
    return {
      ok: false,
      message: err?.message || String(err),
      latencyMs: elapsed(),
      models,
    };
  }
}
