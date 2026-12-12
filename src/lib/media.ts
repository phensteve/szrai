import type { AppSettings, Connection, GeneratedMediaRef, ProbeReport, ProbeStep } from '../types';
import { authHeaders, doFetch, endpoint, httpError } from './api/client';
import { storeGeneratedMedia } from './generatedMediaStore';
import { configFor, uid } from './vault';

type MediaKind = GeneratedMediaRef['kind'];

const PREFERRED_KEY = 'szrai.media.preferred.v1';

/** Which provider generated media for this kind last time it worked (per browser). */
function preferredMediaProvider(kind: MediaKind): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(PREFERRED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed?.[kind] === 'string' ? parsed[kind] : null;
  } catch {
    return null;
  }
}

/** Remember a provider that just succeeded, so future requests try it first. */
function noteMediaSuccess(kind: MediaKind, providerId: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(PREFERRED_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed?.[kind] === providerId) return;
    localStorage.setItem(PREFERRED_KEY, JSON.stringify({ ...parsed, [kind]: providerId }));
  } catch {
    /* ignore */
  }
}

interface MediaRoute {
  providerId: string;
  model: string;
  kinds: MediaKind[];
  rank: number;
}

interface MediaCandidate {
  connection: Connection;
  route: MediaRoute;
}

const MEDIA_ROUTES: MediaRoute[] = [
  { providerId: 'google', model: 'gemini-nano-banana-2.1', kinds: ['image'], rank: 0 },
  { providerId: 'google', model: 'gemini-3.1-flash-image', kinds: ['image'], rank: 2 },
  { providerId: 'google', model: 'gemini-3-pro-image', kinds: ['image'], rank: 3 },
  { providerId: 'google', model: 'gemini-omni-1.2-flash', kinds: ['video'], rank: 0 },
  { providerId: 'stability', model: 'stable-image-core', kinds: ['image'], rank: 1 },
  { providerId: 'stability', model: 'stable-image-ultra', kinds: ['image'], rank: 2 },
  { providerId: 'nvidia', model: 'nvidia/cosmos3-nano', kinds: ['image', 'video'], rank: 4 },
  { providerId: 'nvidia', model: 'black-forest-labs/flux.1-dev', kinds: ['image'], rank: 4 },
  { providerId: 'nvidia', model: 'black-forest-labs/flux.2-klein-4b', kinds: ['image'], rank: 5 },
  { providerId: 'nvidia', model: 'black-forest-labs/flux.3-image-klein', kinds: ['image'], rank: 6 },
  { providerId: 'openai', model: 'gpt-image-2.6-sunburst', kinds: ['image'], rank: 6 },
  { providerId: 'openrouter', model: 'openai/gpt-image-2.6-sunburst', kinds: ['image'], rank: 6 },
];
const PROVIDER_LABELS: Record<string, string> = {
  google: 'Google Gemini',
  nvidia: 'NVIDIA NIM',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  stability: 'Stability AI',
};

export interface MediaCapability {
  kind: MediaKind;
  /** e.g. "Stability AI (stable-image-core)" */
  label: string;
}

/**
 * Which generators are actually usable right now (connected key + matching route),
 * so the agent can be told what it may do instead of assuming it is a text-only model.
 */
export function mediaCapabilities(settings: AppSettings): MediaCapability[] {
  const out: MediaCapability[] = [];
  const seen = new Set<string>();
  for (const connection of settings.connections) {
    if (!connection.enabled || !connection.apiKey.trim()) continue;
    for (const kind of ['image', 'video'] as MediaKind[]) {
      for (const route of routesFor(connection, kind)) {
        const key = `${route.providerId}:${route.model}:${kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ kind, label: `${PROVIDER_LABELS[route.providerId] ?? route.providerId} (${route.model})` });
      }
    }
  }
  return out;
}

function buildMediaCandidates(settings: AppSettings, kind: MediaKind): MediaCandidate[] {
  const preferred = preferredMediaProvider(kind);
  return settings.connections
    .filter((connection) => connection.enabled && connection.apiKey.trim())
    .flatMap((connection) => routesFor(connection, kind).map((route) => ({ connection, route })))
    .sort(
      (a, b) =>
        (a.connection.providerId === preferred ? 0 : 1) - (b.connection.providerId === preferred ? 0 : 1) ||
        a.route.rank - b.route.rank ||
        a.connection.priority - b.connection.priority,
    );
}

function mediaCandidateKey(candidate: MediaCandidate): string {
  return `${candidate.connection.id}:${candidate.route.model}`;
}

async function generateMediaSingle(
  settings: AppSettings,
  kind: MediaKind,
  prompt: string,
  signal: AbortSignal,
  candidates: MediaCandidate[],
  onAttempt?: (connection: Connection, phase: 'start' | 'success' | 'error', error?: string) => void,
): Promise<GeneratedMediaRef> {
  if (!candidates.length) {
    const providers = [...new Set(MEDIA_ROUTES.filter((route) => route.kinds.includes(kind)).map((route) => route.providerId))]
      .map((provider) => PROVIDER_LABELS[provider] ?? provider)
      .join(', ');
    throw new Error(
      `No connected provider has a supported ${kind}-generation model. Add an API key for ${providers} in Provider mesh.`,
    );
  }

  const failures: string[] = [];
  for (const candidate of candidates) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    onAttempt?.(candidate.connection, 'start');
    try {
      const { blob, extension } = await generateWithCandidate(settings, candidate, kind, prompt, signal);
      noteMediaSuccess(kind, candidate.connection.providerId);
      onAttempt?.(candidate.connection, 'success');
      const id = uid('media');
      const filename = `szrai-${kind}-${Date.now()}-${id.slice(-6)}.${extension}`;
      await storeGeneratedMedia(id, blob);
      return {
        id,
        kind,
        mimeType: blob.type,
        filename,
        sizeBytes: blob.size,
        provider: candidate.connection.label,
        model: candidate.route.model,
      };
    } catch (error) {
      if (signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
      const message = error instanceof Error ? error.message : String(error);
      onAttempt?.(candidate.connection, 'error', message);
      failures.push(`${candidate.connection.label} (${candidate.route.model}): ${message}`);
      // Generation is all-or-nothing — fail over to the next connected provider on any failure.
    }
  }

  throw new Error(`No connected provider could generate this ${kind}.\n${failures.join('\n')}`);
}

export async function generateMedia(
  settings: AppSettings,
  kind: MediaKind,
  prompt: string,
  signal: AbortSignal,
  onAttempt?: (connection: Connection, phase: 'start' | 'success' | 'error', error?: string) => void,
): Promise<GeneratedMediaRef> {
  const candidates = buildMediaCandidates(settings, kind);
  return generateMediaSingle(settings, kind, prompt, signal, candidates, onAttempt);
}

export async function generateMediaBatch(
  settings: AppSettings,
  kind: MediaKind,
  prompts: string[],
  signal: AbortSignal,
  onAttempt?: (connection: Connection, phase: 'start' | 'success' | 'error', error?: string) => void,
): Promise<GeneratedMediaRef[]> {
  const clean = prompts.map((p) => String(p ?? '').trim()).filter(Boolean);
  if (!clean.length) throw new Error('At least one non-empty prompt is required.');
  const baseCandidates = buildMediaCandidates(settings, kind);
  if (!baseCandidates.length) {
    return Promise.all(clean.map((prompt) => generateMediaSingle(settings, kind, prompt, signal, [], onAttempt)));
  }

  const usage = new Map<string, number>();
  const assignments = clean.map((prompt, index) => {
    const offset = baseCandidates.length ? index % baseCandidates.length : 0;
    const rotated = [...baseCandidates.slice(offset), ...baseCandidates.slice(0, offset)];
    const ordered = [...rotated].sort((a, b) => (usage.get(mediaCandidateKey(a)) ?? 0) - (usage.get(mediaCandidateKey(b)) ?? 0));
    const chosen = ordered[0] ?? rotated[0];
    if (chosen) usage.set(mediaCandidateKey(chosen), (usage.get(mediaCandidateKey(chosen)) ?? 0) + 1);
    return { prompt, ordered: ordered.length ? ordered : rotated };
  });

  // Run in parallel; each item prefers a different starting candidate/model when possible.
  return Promise.all(
    assignments.map(({ prompt, ordered }) => generateMediaSingle(settings, kind, prompt, signal, ordered, onAttempt)),
  );
}

function routesFor(connection: Connection, kind: MediaKind): MediaRoute[] {
  const fallbacks = MEDIA_ROUTES.filter((route) =>
    route.providerId === connection.providerId && route.kinds.includes(kind),
  );
  const knownModels = [...new Set([...(connection.models ?? []), connection.model].filter(Boolean))];
  const pattern = kind === 'image'
    ? connection.providerId === 'google'
      ? /gemini.*image|nano-banana/i
      : /image|dall[-_ ]?e|flux/i
    : /omni|video|cosmos/i;
  const discovered = knownModels
    .filter((model) => pattern.test(model))
    .map((model, rank) => ({
      providerId: connection.providerId,
      model,
      kinds: [kind],
      rank,
    }));
  if (discovered.length) return discovered;
  if (fallbacks.length) return fallbacks;
  if (kind === 'image' && ['dahl', 'custom'].includes(connection.providerId)) {
    return knownModels.filter((model) => /image|dall[-_ ]?e|flux/i.test(model)).map((model, rank) => ({
      providerId: connection.providerId,
      model,
      kinds: ['image'],
      rank,
    }));
  }
  return [];
}

async function generateWithCandidate(
  settings: AppSettings,
  candidate: MediaCandidate,
  kind: MediaKind,
  prompt: string,
  signal: AbortSignal,
): Promise<{ blob: Blob; extension: string }> {
  const config = configFor(candidate.connection, settings);
  if (candidate.connection.providerId === 'google') {
    return generateWithGoogle(config, candidate.route.model, kind, prompt, signal);
  }
  if (candidate.connection.providerId === 'nvidia') {
    return generateWithNvidia(config, candidate.route.model, kind, prompt, signal);
  }
  if (candidate.connection.providerId === 'stability') {
    return generateWithStability(config, candidate.route.model, prompt, signal);
  }
  if (candidate.connection.providerId === 'openai' || candidate.connection.providerId === 'openrouter') {
    return generateWithOpenAI(config, candidate.route.model, prompt, signal);
  }
  return generateWithOpenAI(config, candidate.route.model, prompt, signal);
}

async function generateWithStability(
  config: ReturnType<typeof configFor>,
  model: string,
  prompt: string,
  signal: AbortSignal,
): Promise<{ blob: Blob; extension: string }> {
  const service = model === 'stable-image-ultra' ? 'ultra' : 'core';
  const form = new FormData();
  form.set('prompt', prompt);
  form.set('output_format', 'png');
  const res = await doFetch(config, endpoint(config, `/v2beta/stable-image/generate/${service}`), {
    method: 'POST',
    headers: { accept: 'image/*', ...authHeaders(config) },
    body: form,
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());
  const blob = await res.blob();
  if (!blob.type.startsWith('image/') || !blob.size) {
    throw new Error('Stability AI returned an empty or non-image response.');
  }
  return { blob, extension: extensionForMime(blob.type) };
}

async function generateWithGoogle(
  config: ReturnType<typeof configFor>,
  model: string,
  kind: MediaKind,
  prompt: string,
  signal: AbortSignal,
): Promise<{ blob: Blob; extension: string }> {
  const responseFormat = kind === 'video' ? { type: 'video', aspect_ratio: '16:9' } : undefined;
  const res = await doFetch(config, endpoint(config, '/interactions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(config) },
    body: JSON.stringify({
      model,
      input: prompt,
      store: false,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    }),
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());
  const json: any = await res.json();
  const outputs = (json.steps ?? []).flatMap((step: any) => step.content ?? []);
  const output = outputs.find((part: any) => part.type === kind && typeof part.data === 'string');
  const data = output?.data ?? json[`output_${kind}`]?.data;
  if (typeof data !== 'string' || !data) {
    throw new Error(`Google returned no ${kind} output.`);
  }
  const mimeType = output?.mime_type || (kind === 'image' ? 'image/png' : 'video/mp4');
  return { blob: base64Blob(data, mimeType), extension: extensionForMime(mimeType) };
}

async function generateWithNvidia(
  config: ReturnType<typeof configFor>,
  model: string,
  kind: MediaKind,
  prompt: string,
  signal: AbortSignal,
): Promise<{ blob: Blob; extension: string }> {
    if (!/cosmos/i.test(model)) {
    // FLUX and other NIM image models live under /v1/genai/{vendor}/{slug}.
    if (kind !== 'image') throw new Error('This NIM model does not generate videos — pick a cosmos model for video.');
    return generateWithNvidiaGenai(config, model, prompt, signal);
  }
  const url = `https://ai.api.nvidia.com/v1/cosmos/${model}`;
  const body =
    kind === 'image'
      ? { model_mode: 'text2image', prompt, resolution: '720_1_1' }
      : {
          model_mode: 'text2video',
          prompt,
          resolution: '480_16_9',
          num_frames: 49,
          num_inference_steps: 35,
          fps: 24,
        };
  const res = await doFetch(config, url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...authHeaders(config) },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());
  const json: any = await res.json();
  const data = kind === 'image' ? json.b64_image : json.b64_video;
  if (typeof data !== 'string' || !data) {
    throw new Error(`NVIDIA returned no ${kind} output.`);
  }
  const mimeType = kind === 'image' ? 'image/jpeg' : 'video/mp4';
  return { blob: base64Blob(data, mimeType), extension: kind === 'image' ? 'jpg' : 'mp4' };
}

/** NIM image endpoints (FLUX family) under /v1/genai — tried when Cosmos is not accessible. */
async function generateWithNvidiaGenai(
  config: ReturnType<typeof configFor>,
  model: string,
  prompt: string,
  signal: AbortSignal,
): Promise<{ blob: Blob; extension: string }> {
  const res = await doFetch(config, `https://ai.api.nvidia.com/v1/genai/${model.replace(/^\/+/, '')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...authHeaders(config) },
    body: JSON.stringify({ prompt }),
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());
  const json: any = await res.json();
  const artifacts = json?.artifacts ?? json?.images ?? json?.data;
  const first = Array.isArray(artifacts) ? artifacts[0] : artifacts;
  const firstOf = (value: unknown): unknown => (Array.isArray(value) ? (value as any[])[0] : value);
  const b64: unknown =
    firstOf(json?.b64_image ?? json?.b64_json ?? json?.image) ??
    firstOf(json?.data?.map?.((entry: any) => entry?.b64_json) ?? json?.data) ??
    (typeof first === 'string' ? first : undefined) ??
    first?.base64 ??
    first?.b64_json ??
    first?.image;
  if (typeof b64 === 'string' && b64.length > 64) {
    return { blob: base64Blob(b64, 'image/jpeg'), extension: 'jpg' };
  }
  const uri: unknown = first?.uri ?? first?.url ?? json?.uri ?? json?.url;
  if (typeof uri === 'string' && /^https?:\/\//.test(uri)) {
    // Signed result URLs must not carry the bearer token (per NVIDIA docs).
    const download = await fetch(uri, { signal, headers: { accept: 'image/*' } });
    if (!download.ok) throw new Error(`Downloading the generated image failed: HTTP ${download.status}.`);
    const blob = await download.blob();
    return { blob, extension: extensionForMime(blob.type) };
  }
  throw new Error(`NVIDIA returned an unrecognized image response: ${JSON.stringify(json).slice(0, 300)}`);
}

async function generateWithOpenAI(
  config: ReturnType<typeof configFor>,
  model: string,
  prompt: string,
  signal: AbortSignal,
): Promise<{ blob: Blob; extension: string }> {
  const res = await doFetch(config, endpoint(config, '/images/generations'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(config) },
    body: JSON.stringify({ model, prompt, n: 1 }),
    signal,
  });
  if (!res.ok) throw httpError(res.status, await res.text());
  const json: any = await res.json();
  const data = json.data?.[0]?.b64_json;
  if (typeof data !== 'string' || !data) {
    throw new Error('OpenAI returned no image output.');
  }
  return { blob: base64Blob(data, 'image/png'), extension: 'png' };
}

function base64Blob(data: string, mimeType: string): Blob {
  // Strip data URI prefix if present, then decode base64
  const normalized = data.replace(/^data:[^,]*;base64,/, '').replace(/^data:[^,]*;/, '');
  // Handle potential padding issues - add missing base64 padding
  let binary = normalized.padEnd(normalized.length + (4 - (normalized.length % 4)) % 4, '=');
  try {
    binary = atob(binary);
  } catch {
    // If base64 decoding fails, return an empty blob with the expected MIME type
    return new Blob([], { type: mimeType });
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

// Map MIME types to file extensions for common image formats.
// Falls back to 'png' as the safest default since most AI image APIs support it.
function extensionForMime(mimeType: string): string {
  const type = mimeType.toLowerCase();
  if (type.includes('jpeg') || type.includes('jpg')) return 'jpg';
  if (type.includes('webp')) return 'webp';
  if (type.includes('png')) return 'png';
  if (type.includes('gif')) return 'gif';
  // Most AI image generators (Stability, OpenAI, Google) default to PNG or produce valid PNG data.
  // Use 'png' as the safest fallback since it's widely supported.
  return 'png';
}

/** Which media kinds this connection can route to a generator right now. */
export function mediaKindsFor(connection: Connection): MediaKind[] {
  return (['image', 'video'] as MediaKind[]).filter((kind) => routesFor(connection, kind).length > 0);
}

/**
 * A real, tiny generation — run against this connection's media-capable models
 * (up to a small cap so a click can't burn unlimited credits), not just the
 * first route. Runs through the same relay path the agent uses (dev relay /
 * local bridge), so it is not blocked by browser CORS.
 * Note: successful providers may each charge one generation credit.
 */
export async function probeMediaGeneration(
  settings: AppSettings,
  connection: Connection,
  kind: MediaKind,
  signal: AbortSignal,
): Promise<ProbeReport> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const routes = routesFor(connection, kind);
  if (!routes.length) {
    return {
      ok: false,
      latencyMs: elapsed(),
      steps: [
        {
          name: 'Generator',
          ok: false,
          detail: `${connection.label} (${connection.providerId}) has no ${kind}-generation model. Only OpenAI-compatible image models, Google image/video models, NVIDIA Cosmos/FLUX and Stability AI can generate media.`,
          ms: 0,
        },
      ],
    };
  }
  // Cap spend: image 3 routes, video 2 routes.
  const cap = kind === 'image' ? 3 : 2;
  const tested = routes.slice(0, cap);
  const skipped = routes.length - tested.length;
  const prompt =
    kind === 'image'
      ? 'A single flat vector icon of a red fox face on a white background, minimal, centered, high contrast.'
      : 'A five second clip of a red fox trotting across a meadow, cinematic, smooth motion.';

  const steps: ProbeStep[] = [];
  let okCount = 0;
  for (const route of tested) {
    if (signal.aborted) break;
    const t0 = performance.now();
    try {
      const { blob } = await generateWithCandidate(settings, { connection, route }, kind, prompt, signal);
      okCount += 1;
      steps.push({
        name: route.model,
        ok: true,
        detail: `Generated a ${kind} (${(blob.size / 1024).toFixed(0)} KB ${blob.type}).`,
        ms: Math.round(performance.now() - t0),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      steps.push({
        name: route.model,
        ok: false,
        detail: message,
        ms: Math.round(performance.now() - t0),
      });
    }
  }
  if (skipped > 0) {
    steps.push({
      name: 'More models',
      ok: okCount > 0,
      detail: `Skipped ${skipped} further ${kind} model(s) to limit credit spend.`,
      ms: 0,
      skipped: true,
    });
  }
  return {
    ok: okCount > 0,
    latencyMs: elapsed(),
    steps,
    models: tested.map((route) => route.model),
    modelCount: tested.length,
  };
}
