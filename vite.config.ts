import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import fs from 'node:fs/promises';
import { FsWorkspace } from './src/lib/workspace/fs';
import { runHeadless } from './src/lib/headless';
import { DEFAULT_SETTINGS } from './src/lib/storage';
import type { AppSettings, Connection } from './src/types';
import { executeCreativeInstruction, getCreativeCapabilities } from './bridge/creative/engine.mjs';

// Only provider-facing headers are relayed — never cookies or browser headers.
const ALLOWED_HEADERS = new Set([
  'content-type',
  'accept',
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'anthropic-version',
  'anthropic-dangerous-direct-browser-access',
  'anthropic-beta',
  'openai-organization',
  'openai-project',
  'http-referer',
  'x-title',
  'accept-language',
]);

/**
 * Dev-only relay so the app can talk to provider APIs that do not send
 * permissive CORS headers. In production the browser talks to the provider
 * directly (or the user runs their own relay).
 */
function providerProxy(): Plugin {
  return {
    name: 'szr-provider-proxy',
    configureServer(server) {
      server.middlewares.use('/__proxy', (req, res) => {
        const origin = req.headers.origin;
        if (origin) {
          const expected = `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`;
          try {
            if (new URL(origin).origin !== expected) {
              res.statusCode = 403;
              res.end('cross-origin proxy requests are not allowed');
              return;
            }
          } catch {
            res.statusCode = 403;
            res.end('invalid origin');
            return;
          }
        }
        const target = new URL(req.url || '', 'http://localhost').searchParams.get('url');
        if (!target) {
          res.statusCode = 400;
          res.end('missing ?url=');
          return;
        }

        let dest: URL;
        try {
          dest = new URL(target);
        } catch {
          res.statusCode = 400;
          res.end('invalid url');
          return;
        }
        if (dest.protocol !== 'https:' && dest.protocol !== 'http:') {
          res.statusCode = 400;
          res.end('unsupported protocol');
          return;
        }

        const headers: Record<string, any> = {};
        for (const [key, value] of Object.entries(req.headers)) {
          if (!value || !ALLOWED_HEADERS.has(key.toLowerCase())) continue;
          headers[key] = value;
        }
        headers.host = dest.host;

        const mod = dest.protocol === 'https:' ? https : http;
        const upstream = mod.request(
          {
            protocol: dest.protocol,
            hostname: dest.hostname,
            port: dest.port || undefined,
            path: dest.pathname + dest.search,
            method: req.method,
            headers,
          },
          (up) => {
            res.statusCode = up.statusCode || 502;
            for (const [key, value] of Object.entries(up.headers)) {
              if (!value) continue;
              if (key === 'content-encoding' || key === 'content-length' || key === 'transfer-encoding' || key.startsWith('access-control-')) continue;
              res.setHeader(key, value as any);
            }
            res.flushHeaders?.();
            up.pipe(res);
          },
        );

        upstream.on('error', (err: Error) => {
          if (!res.headersSent) res.statusCode = 502;
          res.end(`proxy error: ${err.message}`);
        });

        req.pipe(upstream);
      });
    },
  };
}

/**
 * Dev-only headless agent endpoint: POST /api/agent/run
 * Body: { prompt, rootDir?, settings?, mode?, maxSteps?, approve?, timeoutMs? }
 * Streams NDJSON agent events, then a final { type: 'result' } line.
 */
function agentApi(): Plugin {
  return {
    name: 'szrai-agent-api',
    configureServer(server) {
      server.middlewares.use('/api/agent/run', async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('method not allowed');
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        let payload: any = {};
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch {
          res.statusCode = 400;
          res.end('invalid json');
          return;
        }
        const prompt = String(payload?.prompt ?? '').trim();
        if (!prompt) {
          res.statusCode = 400;
          res.end('missing prompt');
          return;
        }
        const rootDir = String(payload?.rootDir ?? process.cwd());
        const rawSettings = payload?.settings ?? {};
        const connection: Connection = {
          id: 'headless',
          providerId: String(rawSettings.providerId ?? 'openai'),
          label: String(rawSettings.model ?? 'headless'),
          baseUrl: String(rawSettings.baseUrl ?? ''),
          model: String(rawSettings.model ?? ''),
          apiKey: String(rawSettings.apiKey ?? ''),
          enabled: true,
          priority: 0,
          contextWindow: 128000,
          status: 'ok',
          stats: { requests: 0, failures: 0, inputTokens: 0, outputTokens: 0 },
        };
        const settings: AppSettings = {
          ...DEFAULT_SETTINGS,
          connections: [connection],
          autoRoute: rawSettings.autoRoute ?? true,
          temperature: Number(rawSettings.temperature ?? DEFAULT_SETTINGS.temperature),
          maxTokens: Number(rawSettings.maxTokens ?? DEFAULT_SETTINGS.maxTokens),
          maxSteps: Number(rawSettings.maxSteps ?? DEFAULT_SETTINGS.maxSteps),
        };

        res.setHeader('content-type', 'application/x-ndjson');
        res.setHeader('cache-control', 'no-store');
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), Number(payload?.timeoutMs ?? 300_000));

        try {
          const result = await runHeadless({
            prompt,
            workspace: new FsWorkspace(rootDir, 'headless workspace'),
            settings,
            maxSteps: payload?.maxSteps,
            approve: payload?.approve === false ? (async () => false) : undefined,
            onEvent: (event) => {
              try {
                res.write(JSON.stringify(event) + '\n');
              } catch {
                /* client gone */
              }
            },
          });
          res.write(JSON.stringify({ type: 'result', ...result }) + '\n');
          res.end();
        } catch (err: any) {
          try {
            res.write(JSON.stringify({ type: 'error', message: err?.message ?? String(err) }) + '\n');
          } catch {
            /* ignore */
          }
          res.end();
        } finally {
          clearTimeout(timeout);
        }
      });
    },
  };
}

function creativeApi(): Plugin {
  return {
    name: 'szrai-creative-api',
    configureServer(server) {
      server.middlewares.use('/api/creative/run', async (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end('method not allowed'); return; }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        let payload: any = {};
        try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { res.statusCode = 400; res.end('invalid json'); return; }
        try {
          const instruction = payload?.instruction ?? payload;
          const outDir = payload?.outDir ? path.resolve(String(payload.outDir)) : path.resolve(process.cwd(), 'generated', 'creative');
          const result = await executeCreativeInstruction(instruction, { outDir });
          const outputs = [];
          for (const out of result.outputs ?? []) {
            let filePath = out.path;
            try {
              const abs = path.resolve(filePath);
              const relPath = path.relative(process.cwd(), abs).replace(/\\/g, '/');
              if (!relPath.startsWith('..') && !path.isAbsolute(relPath)) filePath = `/${relPath}`;
            } catch {}
            let dataUrl: string | undefined;
            try {
              const buf = await fs.readFile(out.path);
              if (buf.length <= 8 * 1024 * 1024) dataUrl = `data:${out.mimeType};base64,${buf.toString('base64')}`;
            } catch {}
            outputs.push({ ...out, path: filePath, dataUrl });
          }
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ...result, outputs }));
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: err?.message ?? String(err) }));
        }
      });
      server.middlewares.use('/api/creative/capabilities', async (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, capabilities: getCreativeCapabilities() }));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), providerProxy(), agentApi(), creativeApi()],
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@codemirror') || id.includes('node_modules/codemirror')) {
            return 'codemirror';
          }
          if (id.includes('node_modules/marked') || id.includes('node_modules/dompurify')) {
            return 'markdown';
          }
          if (id.includes('node_modules/react')) return 'react';
          return undefined;
        },
      },
    },
  },
});
