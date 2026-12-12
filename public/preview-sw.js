/* szrai preview server: serves an in-memory snapshot of the workspace under
 * /__preview__/ so the built app can be rendered without a build step.
 * Only GET requests are served. Everything else passes through untouched.
 */

const PREFIX = '/__preview__/';
/** @type {Map<string, Map<string, {type:'text',content:string}|{type:'binary',base64:string}|string>>} */
const projects = new Map();

const MIME = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  jsx: 'text/javascript; charset=utf-8',
  ts: 'text/javascript; charset=utf-8',
  tsx: 'text/javascript; charset=utf-8',
  mts: 'text/javascript; charset=utf-8',
  cts: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  xml: 'application/xml; charset=utf-8',
  xhtml: 'application/xhtml+xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  mdx: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  webmanifest: 'application/manifest+json',
  map: 'application/json; charset=utf-8',
  yaml: 'text/yaml; charset=utf-8',
  yml: 'text/yaml; charset=utf-8',
  toml: 'text/plain; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  ico: 'image/x-icon',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  cur: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
};

function mimeFor(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function previewRequest(pathname, referrer) {
  const source = pathname.startsWith(PREFIX)
    ? pathname
    : referrer && referrer.startsWith(self.location.origin)
      ? new URL(referrer).pathname
      : '';
  if (!source.startsWith(PREFIX)) return null;

  const remainder = source.slice(PREFIX.length);
  const separator = remainder.indexOf('/');
  if (separator < 0) return null;
  const projectId = decodeSafe(remainder.slice(0, separator));
  const path = pathname.startsWith(PREFIX) ? remainder.slice(separator) || '/' : pathname;
  return { projectId, pathname: path };
}

function normalizePath(pathname) {
  let p = (pathname || '/').split('?')[0].split('#')[0];
  p = decodeSafe(p);
  if (!p.startsWith('/')) p = '/' + p;
  return p.replace(/\/{2,}/g, '/');
}

function resolvePath(files, pathname) {
  const p = normalizePath(pathname);
  const candidates = [p];
  if (p.endsWith('/')) {
    candidates.push(p + 'index.html', p + 'index.htm');
  } else {
    candidates.push(p + '/', p + '/index.html', p + '/index.htm', p + '.html', p + '.htm');
  }
  for (const candidate of candidates) {
    const hit = candidate.replace(/\/{2,}/g, '/');
    if (files.has(hit)) return hit;
  }
  // Case-insensitive fallback for common static hosting mismatches.
  const lower = p.toLowerCase();
  for (const key of files.keys()) {
    if (String(key).toLowerCase() === lower) return key;
  }
  return null;
}

function getRecord(files, path) {
  const raw = files.get(path);
  if (raw == null) return null;
  if (typeof raw === 'string') return { type: 'text', content: raw };
  if (raw && raw.type === 'binary' && typeof raw.base64 === 'string') return raw;
  if (raw && raw.type === 'text' && typeof raw.content === 'string') return raw;
  if (raw && typeof raw.base64 === 'string') return { type: 'binary', base64: raw.base64 };
  if (raw && typeof raw.content === 'string') return { type: 'text', content: raw.content };
  return null;
}

function base64ToBytes(base64) {
  const bin = atob(base64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function looksLikeAssetPath(pathname) {
  const last = (pathname.split('/').pop() || '').toLowerCase();
  return /\.[a-z0-9]{1,8}$/i.test(last) && !/\.(html?|xhtml)$/i.test(last);
}

const PLACEHOLDER = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>No preview yet</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px;
    background: radial-gradient(120% 100% at 20% 0%, #171a29 0%, #0b0d12 55%, #0b0d12 100%);
    color: #e8ecf2; font: 14px/1.6 ui-sans-serif, system-ui, "Segoe UI", sans-serif;
  }
  .card { max-width: 520px; text-align: center; }
  .glyph {
    width: 56px; height: 56px; margin: 0 auto 20px; border-radius: 16px;
    display: grid; place-items: center; font-size: 26px;
    background: #9faeff; color: #08090b; box-shadow: 0 12px 40px rgba(159, 174, 255,.25);
  }
  h1 { font-size: 20px; margin: 0 0 8px; letter-spacing: -.01em; }
  p { color: #8b95a5; margin: 0 0 8px; }
  code {
    font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 12.5px;
    background: #12151a; border: 1px solid #22272f; border-radius: 8px; padding: 2px 7px; color: #9faeff;
  }
</style></head>
<body><div class="card">
  <div class="glyph">◍</div>
  <h1>No preview snapshot loaded</h1>
  <p>Snapshot preview serves your workspace files directly (HTML, CSS, JS, images, fonts, and other static assets).</p>
  <p>If this is a bundled app (React/Vite/Next) or needs a backend/dev server, switch to <strong>dev server</strong> preview.</p>
  <p style="margin-top:18px">Expected entry point: <code>/index.html</code></p>
</div></body></html>`;

function injectHtml(html, projectId, hit, base) {
  let body = String(html || '');
  if (!/<base\s/i.test(body)) {
    if (/<head([^>]*)>/i.test(body)) {
      body = body.replace(/<head([^>]*)>/i, `<head$1><base href="${base}">`);
    } else if (/<html([^>]*)>/i.test(body)) {
      body = body.replace(/<html([^>]*)>/i, `<html$1><head><base href="${base}"></head>`);
    } else {
      body = `<head><base href="${base}"></head>` + body;
    }
  }

  // Best-effort rewrite for root-relative URLs so assets/routes resolve inside /__preview__/<projectId>/.
  body = body.replace(/(<(?:script|img|source|video|audio|iframe)\b[^>]*\s(?:src|poster)=["'])(\/(?!\/)[^"']*)/gi, `$1${base.slice(0, -1)}$2`);
  body = body.replace(/(<(?:link|a|area|form)\b[^>]*\s(?:href|action)=["'])(\/(?!\/)[^"']*)/gi, `$1${base.slice(0, -1)}$2`);
  body = body.replace(/(<[^>]+\s(?:srcset|imagesrcset)=["'])([^"']+)(["'])/gi, (m, pre, value, post) => {
    const rewritten = String(value).replace(/(^|,\s*)\/(?!\/)/g, `$1${base.slice(0, -1)}/`);
    return pre + rewritten + post;
  });
  body = body.replace(/url\(\s*(['"]?)\/(?!\/)/gi, `url($1${base.slice(0, -1)}/`);

  const runtime = `\n<script data-szrai="preview-runtime">(function(){try{var mark=function(name,detail){try{window.parent&&window.parent.postMessage({type:'szr:preview',event:name,detail:detail,projectId:${JSON.stringify(projectId)},path:${JSON.stringify(hit)}},'*');}catch(e){}};window.addEventListener('error',function(e){mark('error',{message:e&&e.message,source:e&&e.filename,line:e&&e.lineno,col:e&&e.colno});},true);window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;mark('rejection',{message:(r&&r.message)||String(r||'unhandled rejection')});});if(document.readyState==='complete'){mark('ready',{href:location.href,state:document.readyState});}else{window.addEventListener('load',function(){mark('ready',{href:location.href,state:document.readyState});},{once:true});}}catch(e){}})();</script>`;
  if (/<\/body>/i.test(body)) body = body.replace(/<\/body>/i, runtime + '\n</body>');
  else body += runtime;
  return body;
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'szr:files' && data.projectId && data.files) {
    const files = new Map(Object.entries(data.files));
    projects.set(String(data.projectId), files);
    event.ports?.[0]?.postMessage({ ok: true, count: files.size });
  }
  if (data.type === 'szr:ping') {
    const projectId = data.projectId ? String(data.projectId) : null;
    const count = projectId ? (projects.get(projectId)?.size || 0) : projects.size;
    event.ports?.[0]?.postMessage({ ok: true, count });
  }
  if (data.type === 'szr:clear' && data.projectId) {
    projects.delete(String(data.projectId));
    event.ports?.[0]?.postMessage({ ok: true, count: 0 });
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const preview = previewRequest(url.pathname, request.referrer || '');
  // Only ever answer snapshot-preview requests. Anything else passes through to the network untouched.
  if (!preview) return;

  event.respondWith(
    (async () => {
      const files = projects.get(preview.projectId);
      const headersBase = { 'cache-control': 'no-store', 'x-szrai-preview': 'snapshot' };
      if (!files) {
        return new Response(PLACEHOLDER, { headers: { ...headersBase, 'content-type': MIME.html } });
      }

      let hit = resolvePath(files, preview.pathname);
      const wantsHtml =
        request.mode === 'navigate' ||
        request.destination === 'document' ||
        request.destination === 'iframe' ||
        (request.headers.get('accept') || '').includes('text/html');

      if (!hit && wantsHtml) {
        const indexHit = files.has('/index.html') ? '/index.html' : files.has('/index.htm') ? '/index.htm' : null;
        const pathname = normalizePath(preview.pathname);
        if (indexHit && (!looksLikeAssetPath(pathname) || pathname === '/' || pathname === '/index.html' || pathname === '/index.htm')) {
          hit = indexHit; // SPA/client-route fallback
        }
      }

      if (!hit) {
        if (wantsHtml) {
          const missingIndex = !files.has('/index.html') && !files.has('/index.htm');
          if (missingIndex) {
            return new Response(PLACEHOLDER, { headers: { ...headersBase, 'content-type': MIME.html } });
          }
          return new Response(`<!doctype html><meta charset="utf-8"><title>Not found</title><body style="font:14px system-ui;padding:24px;color:#e8ecf2;background:#0b0d12"><h1 style="margin:0 0 8px;font-size:18px">Preview route not found</h1><p style="margin:0;color:#8b95a5">No snapshot file matched <code>${normalizePath(preview.pathname)}</code>. If this is a client-routed app, ensure <code>/index.html</code> is present.</p></body>`, {
            status: 404,
            headers: { ...headersBase, 'content-type': MIME.html },
          });
        }
        return new Response('Not found in preview snapshot', {
          status: 404,
          headers: { ...headersBase, 'content-type': 'text/plain; charset=utf-8' },
        });
      }

      const record = getRecord(files, hit);
      if (!record) {
        return new Response('Unreadable preview asset', {
          status: 500,
          headers: { ...headersBase, 'content-type': 'text/plain; charset=utf-8' },
        });
      }

      const type = mimeFor(hit);
      const base = `${PREFIX}${encodeURIComponent(preview.projectId)}/`;
      if (record.type === 'binary') {
        return new Response(base64ToBytes(record.base64), {
          headers: { ...headersBase, 'content-type': type },
        });
      }

      let body = record.content;
      if (type.startsWith('text/html')) {
        body = injectHtml(body, preview.projectId, hit, base);
      }
      return new Response(body, {
        headers: { ...headersBase, 'content-type': type },
      });
    })(),
  );
});
