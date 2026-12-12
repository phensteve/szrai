import type { AppSettings } from '../types';

/**
 * Read-only web access for the agent and seezrr.
 *
 * A browser page cannot read most cross-origin sites (CORS), so requests go
 * through the first transport that answers:
 *   1. the local bridge relay (`/proxy?url=`, token-authenticated)
 *   2. the Vite dev relay (`/__proxy?url=`, dev only)
 *   3. a direct browser fetch (works only for CORS-friendly sites)
 */

const DEFAULT_MAX_CHARS = 60_000;
const MAX_CHARS_CAP = 200_000;
const MAX_RESPONSE_BYTES = 1_500_000;
const DEFAULT_MAX_RESULTS = 8;

interface Transport {
  name: string;
  url: (target: string) => string;
  headers?: Record<string, string>;
}

function transportsFor(settings: AppSettings): Transport[] {
  const transports: Transport[] = [];

  const bridgeBase = settings.bridgeUrl.trim().replace(/\/+$/, '');
  const bridgeToken = settings.bridgeToken.trim();
  if (bridgeBase && bridgeToken) {
    transports.push({
      name: 'bridge relay',
      url: (target) => `${bridgeBase}/proxy?url=${encodeURIComponent(target)}`,
      headers: { 'x-bridge-token': bridgeToken },
    });
  }

  if (import.meta.env.DEV) {
    transports.push({
      name: 'dev relay',
      url: (target) => `${location.origin}/__proxy?url=${encodeURIComponent(target)}`,
    });
  }

  transports.push({ name: 'direct fetch', url: (target) => target });
  return transports;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)))
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function normalizeHttpUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) {
    const text = await response.text();
    return { text: text.slice(0, maxBytes), truncated: text.length > maxBytes };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  let truncated = false;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      truncated = true;
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();

  return { text, truncated };
}

interface FetchedPage {
  text: string;
  contentType: string;
}

async function fetchPage(
  settings: AppSettings,
  target: string,
  signal?: AbortSignal,
): Promise<FetchedPage> {
  const errors: string[] = [];

  for (const transport of transportsFor(settings)) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const response = await fetch(transport.url(target), {
        method: 'GET',
        redirect: 'follow',
        signal,
        headers: {
          accept: 'text/html,application/xhtml+xml,application/json,text/plain,text/markdown,*/*',
          ...(transport.headers ?? {}),
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { text, truncated } = await readCapped(response, MAX_RESPONSE_BYTES);
      if (truncated) errors.push(`${transport.name}: response exceeded ${MAX_RESPONSE_BYTES} bytes`);
      return { text, contentType: response.headers.get('content-type') ?? '' };
    } catch (err) {
      if (isAbortError(err)) throw err;
      errors.push(`${transport.name}: ${errorMessage(err)}`);
    }
  }

  const hint = settings.bridgeUrl.trim()
    ? ' Check that the local bridge is running and the token matches.'
    : ' Connect the local bridge (npm run bridge) or run npm run dev so szrai can relay web requests.';
  throw new Error(`Could not reach ${target}.${hint}\nAttempts: ${errors.join(' · ')}`);
}

/* ------------------------------------------------------------- extraction */

function htmlToText(html: string): { title: string; text: string } {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const title = doc.querySelector('title')?.textContent?.trim() ?? '';
    doc
      .querySelectorAll('script,style,noscript,template,iframe,svg,canvas,form,button,select,textarea,nav,footer,aside')
      .forEach((el) => el.remove());
    const body = doc.body;
    const raw = body
      ? (body as HTMLElement).innerText || body.textContent || ''
      : doc.documentElement?.textContent || '';
    const text = raw
      .replace(/\r/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { title, text };
  } catch {
    return { title: '', text: html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() };
  }
}

function formatPage(url: string, contentType: string, raw: string, maxChars: number): string {
  const cleaned = raw.replace(/^\uFEFF/, '');
  let title = '';
  let body = cleaned;

  if (/html/i.test(contentType)) {
    const parsed = htmlToText(cleaned);
    title = parsed.title;
    body = parsed.text;
  }

  const clipped = body.length > maxChars ? body.slice(0, maxChars) : body;
  const header = [title ? `Title: ${title}` : '', `URL: ${url}`].filter(Boolean).join('\n');
  const note = body.length > maxChars ? '\n\n… (page text truncated; ask for a more specific page or section)' : '';
  return `${header}\n\n${clipped}${note}`;
}

/* ---------------------------------------------------------------- search */

function decodeDuckDuckGoHref(href: string): string {
  if (!href) return '';
  const withProtocol = href.startsWith('//') ? `https:${href}` : href;
  try {
    const url = new URL(withProtocol, 'https://lite.duckduckgo.com/');
    if (url.hostname.includes('duckduckgo.com')) {
      const real = url.searchParams.get('uddg');
      if (real) return decodeURIComponent(real);
    }
    return url.toString();
  } catch {
    return href;
  }
}

function parseDuckDuckGoLite(html: string, maxResults: number): string | null {
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return null;
  }

  const anchors = Array.from(doc.querySelectorAll('a.result-link'));
  const lines: string[] = [];

  for (const anchor of anchors) {
    if (lines.length >= maxResults) break;
    const title = anchor.textContent.replace(/\s+/g, ' ').trim();
    const href = decodeDuckDuckGoHref(anchor.getAttribute('href') ?? '');
    if (!title || !href) continue;
    const table = anchor.closest('table');
    const snippet = table?.querySelector('.result-snippet')?.textContent.replace(/\s+/g, ' ').trim() ?? '';
    lines.push(`${lines.length + 1}. ${title}\n   ${href}${snippet ? `\n   ${snippet}` : ''}`);
  }

  return lines.length ? lines.join('\n\n') : null;
}

/* --------------------------------------------------------------- exports */

export interface WebFetchOptions {
  maxChars?: number;
  signal?: AbortSignal;
}

/** Fetch a URL and return readable text (HTML is converted to plain text). */
export async function fetchWebPage(
  settings: AppSettings,
  rawUrl: string,
  options: WebFetchOptions = {},
): Promise<string> {
  const target = normalizeHttpUrl(rawUrl);
  if (!target) throw new Error('fetch_url: provide a valid http(s) URL.');

  const maxChars = clamp(Math.floor(options.maxChars ?? DEFAULT_MAX_CHARS), 1_000, MAX_CHARS_CAP);
  const page = await fetchPage(settings, target, options.signal);
  return formatPage(target, page.contentType, page.text, maxChars);
}

export interface WebSearchOptions {
  maxResults?: number;
  signal?: AbortSignal;
}

/** Search the web (DuckDuckGo Lite) and return titles, URLs and snippets. */
export async function searchWeb(
  settings: AppSettings,
  query: string,
  options: WebSearchOptions = {},
): Promise<string> {
  const value = query.trim();
  if (!value) throw new Error('search_web: a query is required.');

  const maxResults = clamp(Math.floor(options.maxResults ?? DEFAULT_MAX_RESULTS), 1, 20);
  const target = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(value)}`;
  const page = await fetchPage(settings, target, options.signal);

  const parsed = parseDuckDuckGoLite(page.text, maxResults);
  if (parsed) return `Search: ${value}\n\n${parsed}`;

  // The search endpoint may answer with a challenge or a layout we do not
  // recognise. Return the readable page so the model can still use it.
  const fallback = htmlToText(page.text).text.slice(0, 4_000);
  return `Search: ${value}\n(No parsed results. The search page said:)\n${fallback || '(empty response)'}`;
}
