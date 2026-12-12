#!/usr/bin/env node
/**
 * szrai local bridge — gives the browser agent real filesystem + shell access.
 *
 *   node bridge/server.mjs --root .              # workspace = current folder
 *   node bridge/server.mjs --root C:\code\app    # any folder
 *   node bridge/server.mjs --root . --allow-any  # full disk access (careful)
 *
 * The server binds to 127.0.0.1 only, requires a bearer token, and never
 * executes anything the UI did not ask for.
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import crypto from 'node:crypto';
import os from 'node:os';
import { executeCreativeInstruction, getCreativeCapabilities } from './creative/engine.mjs';

const VERSION = '0.2.1';
const argv = process.argv.slice(2);

function flag(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return fallback;
}

const ROOT = path.resolve(flag('root', process.cwd()));
const PORT = Number(flag('port', process.env.BRIDGE_PORT || 4317));
const HOST = flag('host', '127.0.0.1');
const TOKEN = flag('token', process.env.BRIDGE_TOKEN || crypto.randomBytes(12).toString('hex'));
const ALLOW_ANY = argv.includes('--allow-any');
const MAX_BODY = 25 * 1024 * 1024;
const MAX_BINARY_WRITE = 100 * 1024 * 1024;
const MAX_READ = 8 * 1024 * 1024;
const collabRooms = new Map();

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', '.turbo']);

/* ------------------------------------------------------------------ utils */

function send(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function fail(res, code, message) {
  send(res, code, { error: message });
}

function cors(res) {
  res.writeHead(204, {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, GET, OPTIONS',
    'access-control-allow-headers':
      'content-type, x-bridge-token, x-collab-code, authorization, accept, anthropic-version, anthropic-dangerous-direct-browser-access, anthropic-beta, x-api-key, x-goog-api-key, openai-organization, openai-project, http-referer, x-title',
    'access-control-max-age': '86400',
  });
  res.end();
}

function resolvePath(input) {
  const raw = String(input ?? '/').replace(/\\/g, '/');
  const absolute = ALLOW_ANY && (path.isAbsolute(raw) || /^[a-zA-Z]:\//.test(raw));
  const abs = absolute ? path.resolve(raw) : path.resolve(ROOT, `.${raw.startsWith('/') ? raw : `/${raw}`}`);

  if (!ALLOW_ANY) {
    const rel = path.relative(ROOT, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Path escapes the workspace root. Start the bridge with --allow-any for full disk access.');
    }
  }
  return abs;
}

function rel(abs) {
  const r = path.relative(ROOT, abs).replace(/\\/g, '/');
  if (!r) return '/';
  return `/${r}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function readBinaryBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BINARY_WRITE) throw new Error(`Binary file exceeds ${MAX_BINARY_WRITE} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/* ------------------------------------------------------------- dev server */

const devServers = new Map();
const termRuns = new Map();

function devServerKey(body = {}) {
  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  return projectId.slice(0, 160) || 'default';
}

function devLog(dev, line) {
  const entry = String(line).replace(/\r$/, '');
  if (!entry.trim()) return;
  dev.logs.push(entry.slice(0, 500));
  if (dev.logs.length > 300) dev.logs.shift();
}

function cleanEnv(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string') continue;
    const name = key.trim();
    if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    if (typeof value === 'string') out[name] = value;
    else if (value != null && typeof value !== 'object') out[name] = String(value);
  }
  return out;
}

function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* gone */
        }
      }, 1500);
    }
  } catch {
    /* ignore */
  }
}

async function startDev(body) {
  const projectId = devServerKey(body);
  const current = devServers.get(projectId);
  if (current?.child && current.child.exitCode === null) {
    await stopDev(projectId);
  }

  const cwd = resolvePath(body.cwd || '/');
  const command = String(body.command || '').trim();
  if (!command) throw new Error('command is required');

  const shell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : '/bin/bash';
  const args =
    process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];
  const extraEnv = cleanEnv(body.env);

  const dev = { child: null, url: null, logs: [], startedAt: Date.now(), command, cwd: rel(cwd), projectId };
  devServers.set(projectId, dev);

  const child = spawn(shell, args, {
    cwd,
    env: { ...process.env, ...extraEnv, FORCE_COLOR: '0', BROWSER: 'none' },
    windowsHide: true,
  });
  dev.child = child;

  const urlRe = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})\/?/i;

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(), 25000);
    let settled = false;

    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split('\n')) devLog(dev, line);
      if (!dev.url) {
        const match = text.match(urlRe);
        if (match) {
          dev.url = `http://localhost:${match[1]}/`;
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      }
    };

    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (devServers.get(projectId) === dev) devServers.delete(projectId);
        reject(new Error(`Dev command exited with code ${code}. Logs:\n${dev.logs.slice(-12).join('\n')}`));
      }
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (devServers.get(projectId) === dev) devServers.delete(projectId);
        reject(err);
      }
    });
  });

  return {
    running: true,
    url: dev.url,
    port: dev.url ? Number(new URL(dev.url).port) : null,
    logs: dev.logs.slice(-40),
    command,
    cwd: dev.cwd,
    projectId,
    hint: dev.url ? undefined : 'No URL detected in the output. Set the preview URL manually.',
  };
}

async function stopDev(projectId = 'default') {
  const dev = devServers.get(projectId);
  const child = dev?.child;
  if (child) killTree(child);
  devServers.delete(projectId);
  return { running: false };
}

/* --------------------------------------------------------- terminal runs */

function ndjson(res, obj) {
  try {
    res.write(`${JSON.stringify(obj)}\n`);
  } catch {
    /* client disconnected */
  }
}

async function startTerminalRun(req, res, body) {
  const command = String(body.command || '').trim();
  if (!command) return fail(res, 400, 'command is required');
  const cwd = resolvePath(body.cwd || '/');
  const id = String(body.id || crypto.randomBytes(8).toString('hex')).slice(0, 80);

  const existing = termRuns.get(id);
  if (existing?.child && existing.child.exitCode === null) {
    killTree(existing.child);
  }

  const shell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : '/bin/bash';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];
  const extraEnv = cleanEnv(body.env);
  const child = spawn(shell, args, {
    cwd,
    env: { ...process.env, ...extraEnv, FORCE_COLOR: '0', CI: process.env.CI || '0', TERM: 'dumb' },
    windowsHide: true,
  });

  termRuns.set(id, { child, startedAt: Date.now(), command, cwd: rel(cwd) });

  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'x-accel-buffering': 'no',
  });

  ndjson(res, { type: 'start', id, cwd: rel(cwd), pid: child.pid ?? null });

  let closed = false;
  const cleanup = () => {
    if (termRuns.get(id)?.child === child) termRuns.delete(id);
  };

  const onClientClose = () => {
    closed = true;
    try {
      if (child.exitCode === null) killTree(child);
    } catch {
      /* ignore */
    }
  };
  req.on('close', onClientClose);
  res.on('close', onClientClose);

  child.stdout?.on('data', (chunk) => ndjson(res, { type: 'stdout', id, data: chunk.toString('utf8') }));
  child.stderr?.on('data', (chunk) => ndjson(res, { type: 'stderr', id, data: chunk.toString('utf8') }));
  child.on('error', (err) => {
    if (!closed) ndjson(res, { type: 'stderr', id, data: `\n[spawn error] ${err?.message || String(err)}\n` });
  });
  child.on('close', (code, signal) => {
    cleanup();
    if (!closed) {
      ndjson(res, { type: 'exit', id, code: typeof code === 'number' ? code : -1, signal: signal || null });
      try { res.end(); } catch { /* ignore */ }
    }
  });
}

/* ----------------------------------------------------------- provider relay */

/**
 * Relays a provider request so a production build (or a browser behind strict
 * CORS rules) can talk to an API. The endpoint is `/proxy?url=<provider url>`;
 * method, provider headers and the raw body are forwarded, and the response is
 * streamed back untouched so SSE keeps working.
 */
const PROXY_HEADERS = new Set([
  'authorization',
  'content-type',
  'accept',
  'anthropic-version',
  'anthropic-beta',
  'anthropic-dangerous-direct-browser-access',
  'x-api-key',
  'x-goog-api-key',
  'x-goog-api-client',
  'openai-organization',
  'openai-project',
  'http-referer',
  'x-title',
  'api-key',
]);

const PROXY_RESPONSE_HEADERS = [
  'content-type',
  'retry-after',
  'x-request-id',
  'openai-processing-ms',
  'x-ratelimit-remaining-requests',
];

async function proxy(req, res, target) {
  let dest;
  try {
    dest = new URL(target || '');
  } catch {
    return fail(res, 400, 'proxy: ?url= must be a valid http(s) URL');
  }
  if (dest.protocol !== 'https:' && dest.protocol !== 'http:') {
    return fail(res, 400, 'proxy: only http(s) targets are supported');
  }

  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const name = key.toLowerCase();
    if (!PROXY_HEADERS.has(name) || typeof value !== 'string') continue;
    headers[name] = value;
  }

  const init = { method: req.method, headers, redirect: 'follow' };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = Readable.toWeb(req);
    init.duplex = 'half';
  }

  let upstream;
  try {
    upstream = await fetch(dest, init);
  } catch (err) {
    return fail(res, 502, `proxy: could not reach ${dest.host} — ${err?.message || String(err)}`);
  }

  const out = {
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'access-control-expose-headers': PROXY_RESPONSE_HEADERS.join(', '),
  };
  for (const name of PROXY_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) out[name] = value;
  }
  if (!out['content-type']) out['content-type'] = 'application/octet-stream';

  res.writeHead(upstream.status, out);
  if (!upstream.body) return res.end();

  try {
    for await (const chunk of upstream.body) res.write(Buffer.from(chunk));
  } catch {
    /* client disconnected */
  }
  res.end();
}

function getCollabRoom(id, code) {
  const room = collabRooms.get(String(id || '').trim().toUpperCase());
  if (!room || room.code !== code) throw new Error('Collaboration room not found or invite code is invalid.');
  return room;
}

function activeCollabMembers(room) {
  const cutoff = Date.now() - 30000;
  for (const [id, member] of room.members) {
    if (member.seenAt < cutoff) room.members.delete(id);
  }
  return [...room.members.values()];
}

function collabSnapshot(room) {
  const members = activeCollabMembers(room).map(({ id, name }) => ({ id, name }));
  const proposals = [...room.proposals.values()].map((proposal) => ({
    id: proposal.id,
    title: proposal.title,
    author: proposal.author,
    authorId: proposal.authorId,
    createdAt: proposal.createdAt,
    paths: proposal.files.map((file) => file.path),
    status: proposal.status,
    approvals: [...proposal.votes].filter(([, approved]) => approved).map(([id]) => id),
    rejections: [...proposal.votes].filter(([, approved]) => !approved).map(([id]) => id),
  }));
  return { id: room.id, name: room.name, members, proposals, chat: room.chat.slice(-100) };
}

function publishCollab(room, type, data) {
  const event = { id: ++room.nextEventId, type, at: Date.now(), data };
  room.events.push(event);
  if (room.events.length > 500) room.events.splice(0, room.events.length - 500);
  for (const response of room.streams) {
    try {
      response.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
    } catch {
      room.streams.delete(response);
    }
  }
  return event;
}

function requireCollabMember(room, memberId) {
  const member = room.members.get(String(memberId || ''));
  if (!member || member.seenAt < Date.now() - 30000) {
    throw new Error('Join the collaboration room again before sending updates.');
  }
  member.seenAt = Date.now();
  return member;
}

async function assertCollabPath(abs) {
  const realRoot = await fs.realpath(ROOT);
  let existing = abs;
  while (true) {
    try {
      existing = await fs.realpath(existing);
      break;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
  const relative = path.relative(realRoot, existing);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Collaboration proposals cannot write through a symlink outside the workspace root.');
  }
}

async function createCollabRoom(body) {
  if (collabRooms.size >= 100) throw new Error('Collaboration room limit reached. Restart the bridge to clear inactive rooms.');
  const id = crypto.randomBytes(3).toString('hex').toUpperCase();
  const code = crypto.randomBytes(24).toString('base64url');
  const memberId = String(body.memberId || crypto.randomUUID()).slice(0, 80);
  const memberName = String(body.name || 'Host').trim().slice(0, 32) || 'Host';
  const room = {
    id,
    code,
    name: String(body.projectName || 'Project').trim().slice(0, 80) || 'Project',
    createdAt: Date.now(),
    members: new Map([[memberId, { id: memberId, name: memberName, seenAt: Date.now() }]]),
    proposals: new Map(),
    chat: [],
    events: [],
    nextEventId: 0,
    streams: new Set(),
  };
  collabRooms.set(id, room);
  publishCollab(room, 'presence', collabSnapshot(room));
  return { ...collabSnapshot(room), code, memberId };
}

async function handleCollabAction(body, code) {
  const room = getCollabRoom(body.roomId, code);
  const memberId = String(body.memberId || '');
  const action = String(body.action || '');

  if (action === 'join') {
    if (!memberId || memberId.length > 80) throw new Error('A valid participant id is required.');
    const name = String(body.name || 'Guest').trim().slice(0, 32) || 'Guest';
    const wasPresent = room.members.has(memberId);
    room.members.set(memberId, { id: memberId, name, seenAt: Date.now() });
    const snapshot = collabSnapshot(room);
    if (!wasPresent) publishCollab(room, 'presence', snapshot);
    return { ...snapshot, memberId, cursor: room.nextEventId };
  }

  const member = requireCollabMember(room, memberId);
  if (action === 'heartbeat') return { ok: true, snapshot: collabSnapshot(room) };
  if (action === 'get-merged') {
    const proposal = room.proposals.get(String(body.proposalId || ''));
    if (!proposal || proposal.status !== 'merged') throw new Error('Merged proposal is unavailable.');
    return {
      ok: true,
      files: proposal.files.map(({ path: filePath, before, after }) => ({
        path: filePath,
        before,
        after,
      })),
    };
  }
  if (action === 'leave') {
    room.members.delete(memberId);
    publishCollab(room, 'presence', collabSnapshot(room));
    return { ok: true };
  }
  if (action === 'message') {
    const text = String(body.text || '').trim().slice(0, 2000);
    if (!text) throw new Error('Message cannot be empty.');
    const message = { id: crypto.randomUUID(), memberId, name: member.name, text, at: Date.now() };
    room.chat.push(message);
    if (room.chat.length > 100) room.chat.shift();
    publishCollab(room, 'message', message);
    return { ok: true };
  }
  if (action === 'propose') {
    if (room.proposals.size >= 50) throw new Error('This room has reached its proposal limit.');
    const filesInput = Array.isArray(body.files) ? body.files : [];
    if (!filesInput.length || filesInput.length > 12) throw new Error('A proposal must include 1–12 changed files.');
    const seenPaths = new Set();
    let totalBytes = 0;
    const files = filesInput.map((file) => {
      const workspacePath = `/${String(file?.path || '').replace(/\\/g, '/').replace(/^\/+/, '')}`;
      const absPath = resolvePath(workspacePath);
      if (absPath === ROOT) throw new Error('The workspace root cannot be proposed as a file.');
      const normalizedPath = rel(absPath);
      if (seenPaths.has(normalizedPath)) throw new Error(`Duplicate proposed path: ${normalizedPath}`);
      seenPaths.add(normalizedPath);
      if (file.before !== null && typeof file.before !== 'string') throw new Error(`Invalid base content for ${normalizedPath}`);
      if (file.after !== null && typeof file.after !== 'string') throw new Error(`Invalid proposed content for ${normalizedPath}`);
      const size = Buffer.byteLength(file.before || '') + Buffer.byteLength(file.after || '');
      if (size > 2 * 1024 * 1024) throw new Error(`${normalizedPath} exceeds the 2 MB per-file proposal limit.`);
      totalBytes += size;
      if (totalBytes > 10 * 1024 * 1024) throw new Error('Proposal exceeds the 10 MB total size limit.');
      return {
        path: normalizedPath,
        baseHash: file.before === null ? 'missing' : crypto.createHash('sha256').update(file.before, 'utf8').digest('hex'),
        before: file.before,
        after: file.after,
      };
    });
    const proposal = {
      id: crypto.randomUUID(),
      title: String(body.title || 'Code proposal').trim().slice(0, 100) || 'Code proposal',
      author: member.name,
      authorId: memberId,
      createdAt: Date.now(),
      files,
      votes: new Map(),
      status: 'review',
      merging: false,
    };
    room.proposals.set(proposal.id, proposal);
    publishCollab(room, 'proposal', {
      id: proposal.id,
      title: proposal.title,
      author: proposal.author,
      authorId: proposal.authorId,
      createdAt: proposal.createdAt,
      paths: files.map((file) => file.path),
    });
    return { ok: true, proposalId: proposal.id };
  }
  if (action === 'vote') {
    const proposal = room.proposals.get(String(body.proposalId || ''));
    if (!proposal || proposal.status !== 'review') throw new Error('This proposal is no longer open for review.');
    proposal.votes.set(memberId, body.approved === true);
    const active = activeCollabMembers(room);
    const approvals = [...proposal.votes].filter(([, approved]) => approved).length;
    const rejections = [...proposal.votes].filter(([, approved]) => !approved).length;
    publishCollab(room, 'vote', {
      proposalId: proposal.id,
      memberId,
      name: member.name,
      approved: body.approved === true,
      approvals,
      rejections,
      required: active.length,
    });
    return { ok: true };
  }
  if (action === 'merge') {
    const proposal = room.proposals.get(String(body.proposalId || ''));
    if (!proposal || proposal.status !== 'review') throw new Error('This proposal is no longer open for review.');
    if (proposal.merging) throw new Error('This proposal is already being merged.');
    const active = activeCollabMembers(room);
    if (active.length < 2) throw new Error('At least two connected collaborators are required to merge.');
    if (active.some((participant) => proposal.votes.get(participant.id) !== true)) {
      throw new Error('Every connected collaborator must approve this proposal before it can merge.');
    }
    proposal.merging = true;
    const originals = [];
    try {
      for (const file of proposal.files) {
        const abs = resolvePath(file.path);
        await assertCollabPath(abs);
        let current;
        try {
          const stat = await fs.stat(abs);
          if (!stat.isFile()) throw new Error(`${file.path} is not a regular file.`);
          if (stat.size > 2 * 1024 * 1024) throw new Error(`${file.path} exceeds the 2 MB merge limit.`);
          current = await fs.readFile(abs);
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
        const currentHash = current === undefined
          ? 'missing'
          : crypto.createHash('sha256').update(current).digest('hex');
        if (currentHash !== file.baseHash) {
          throw new Error(`Conflict at ${file.path}: the shared file changed since this proposal was created. Refresh and propose again.`);
        }
        originals.push({ path: file.path, abs, content: current });
      }

      const applied = [];
      try {
        for (let i = 0; i < proposal.files.length; i++) {
          const file = proposal.files[i];
          const original = originals[i];
          await assertCollabPath(original.abs);
          if (file.after === null) {
            if (original.content !== undefined) await fs.rm(original.abs);
          } else {
            await fs.mkdir(path.dirname(original.abs), { recursive: true });
            const temporary = `${original.abs}.szrai-${crypto.randomBytes(6).toString('hex')}.tmp`;
            try {
              await fs.writeFile(temporary, file.after, 'utf8');
              await fs.rename(temporary, original.abs);
            } catch (error) {
              await fs.rm(temporary, { force: true }).catch(() => {});
              throw error;
            }
          }
          applied.push(original);
        }
      } catch (error) {
        const rollbackFailures = [];
        for (const original of applied.reverse()) {
          try {
            if (original.content === undefined) await fs.rm(original.abs, { force: true });
            else await fs.writeFile(original.abs, original.content);
          } catch (rollbackError) {
            rollbackFailures.push(`${original.path}: ${rollbackError?.message || String(rollbackError)}`);
          }
        }
        if (rollbackFailures.length) {
          throw new Error(`Proposal merge failed and rollback was incomplete. Restore these paths manually: ${rollbackFailures.join('; ')}. Original error: ${error?.message || String(error)}`);
        }
        throw error;
      }
      proposal.status = 'merged';
      publishCollab(room, 'merged', {
        proposalId: proposal.id,
        title: proposal.title,
        paths: proposal.files.map((file) => file.path),
      });
      return { ok: true };
    } catch (error) {
      proposal.merging = false;
      throw error;
    }
  }
  throw new Error('Unknown collaboration action.');
}

async function streamCollabEvents(req, res, body, code) {
  const room = getCollabRoom(body.roomId, code);
  requireCollabMember(room, body.memberId);
  const after = Math.max(0, Number(body.after) || 0);
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders?.();
  room.streams.add(res);
  for (const event of room.events) {
    if (event.id > after) res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  const heartbeat = setInterval(() => {
    try {
      res.write(': keep-alive\n\n');
    } catch {
      clearInterval(heartbeat);
      room.streams.delete(res);
    }
  }, 15000);
  const close = () => {
    clearInterval(heartbeat);
    room.streams.delete(res);
  };
  res.on('close', close);
}

/* ----------------------------------------------------------------- routes */

const routes = {
  async info() {
    return {
      version: VERSION,
      root: ROOT,
      platform: `${os.platform()} ${os.release()}`,
      node: process.version,
      allowAny: ALLOW_ANY,
      home: os.homedir(),
    };
  },

  async list(body) {
    const abs = resolvePath(body.path || '/');
    const dirents = await fs.readdir(abs, { withFileTypes: true });
    const entries = [];
    for (const dirent of dirents) {
      const childAbs = path.join(abs, dirent.name);
      let size;
      if (dirent.isFile()) {
        try {
          size = (await fs.stat(childAbs)).size;
        } catch {
          size = undefined;
        }
      }
      entries.push({
        name: dirent.name,
        path: rel(childAbs),
        type: dirent.isDirectory() ? 'dir' : 'file',
        size,
      });
    }
    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    return { entries };
  },

  async read(body) {
    const abs = resolvePath(body.path);
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error('Not a file');
    if (stat.size > MAX_READ) throw new Error(`File is too large (${stat.size} bytes, max ${MAX_READ})`);
    return { content: await fs.readFile(abs, 'utf8'), size: stat.size };
  },

  async 'read-bytes'(body) {
    const abs = resolvePath(body.path);
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error('Not a file');
    if (stat.size > MAX_READ) throw new Error(`File is too large (${stat.size} bytes, max ${MAX_READ})`);
    const buf = await fs.readFile(abs);
    return { base64: buf.toString('base64'), size: stat.size };
  },

  async write(body) {
    const abs = resolvePath(body.path);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const content = String(body.content ?? '');
    await fs.writeFile(abs, content, 'utf8');
    return { ok: true, bytes: Buffer.byteLength(content) };
  },

  async mkdir(body) {
    await fs.mkdir(resolvePath(body.path), { recursive: true });
    return { ok: true };
  },

  async remove(body) {
    const abs = resolvePath(body.path);
    if (abs === ROOT) throw new Error('Refusing to delete the workspace root');
    await fs.rm(abs, { recursive: true, force: true });
    return { ok: true };
  },

  async move(body) {
    const from = resolvePath(body.from);
    const to = resolvePath(body.to);
    await fs.mkdir(path.dirname(to), { recursive: true });
    try {
      await fs.rename(from, to);
    } catch {
      await fs.cp(from, to, { recursive: true });
      await fs.rm(from, { recursive: true, force: true });
    }
    return { ok: true };
  },

  async run(body) {
    const cwd = resolvePath(body.cwd || '/');
    const command = String(body.command || '').trim();
    if (!command) throw new Error('command is required');
    const timeout = Math.max(1000, Math.min(Number(body.timeoutMs) || 60000, 600000));
    const extraEnv = cleanEnv(body.env);

    const shell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : '/bin/bash';
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];

    return await new Promise((resolve) => {
      const child = spawn(shell, args, {
        cwd,
        env: { ...process.env, ...extraEnv, FORCE_COLOR: '0', CI: '1' },
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const cap = 400_000;

      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeout);

      child.stdout.on('data', (chunk) => {
        if (stdout.length < cap) stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        if (stderr.length < cap) stderr += chunk.toString('utf8');
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          stdout: stdout.slice(0, 300_000),
          stderr: stderr.slice(0, 120_000),
          code: typeof code === 'number' ? code : -1,
          timedOut,
        });
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ stdout, stderr: `${stderr}\n${err.message}`, code: -1, timedOut });
      });
    });
  },

  async 'dev/start'(body) {
    return startDev(body);
  },

  async 'dev/status'(body) {
    const projectId = devServerKey(body);
    const dev = devServers.get(projectId);
    return {
      running: !!dev?.child && dev.child.exitCode === null,
      url: dev?.url ?? null,
      logs: dev?.logs.slice(-40) ?? [],
      command: dev?.command ?? '',
      cwd: dev?.cwd ?? '/',
      startedAt: dev?.startedAt ?? 0,
      projectId,
    };
  },

  async 'dev/stop'(body) {
    return stopDev(devServerKey(body));
  },

  async 'term/kill'(body) {
    const id = String(body.id || '').trim();
    if (!id) throw new Error('id is required');
    const run = termRuns.get(id);
    if (run?.child && run.child.exitCode === null) {
      killTree(run.child);
      return { ok: true, killed: true };
    }
    termRuns.delete(id);
    return { ok: true, killed: false };
  },

  async 'creative/capabilities'() {
    return { ok: true, capabilities: getCreativeCapabilities() };
  },

  async 'creative/run'(body) {
    const instruction = body?.instruction ?? body;
    const outDir = body?.outDir ? resolvePath(body.outDir) : path.join(ROOT, 'generated', 'creative');
    const result = await executeCreativeInstruction(instruction, { outDir });
    // Convert file paths to workspace-relative paths when inside root
    const outputs = [];
    for (const out of result.outputs ?? []) {
      let filePath = out.path;
      try {
        const abs = path.resolve(filePath);
        const relPath = path.relative(ROOT, abs).replace(/\\/g, '/');
        if (!relPath.startsWith('..') && !path.isAbsolute(relPath)) {
          filePath = `/${relPath}`;
        }
      } catch {}
      let dataUrl;
      try {
        const buf = await fs.readFile(out.path);
        if (buf.length <= 8 * 1024 * 1024) {
          dataUrl = `data:${out.mimeType};base64,${buf.toString('base64')}`;
        }
      } catch {}
      outputs.push({ ...out, path: filePath, dataUrl });
    }
    return { ...result, outputs };
  },
};

/* ----------------------------------------------------------------- server */

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return cors(res);
  if (req.method === 'GET' && req.url === '/health') {
    return send(res, 200, { ok: true, version: VERSION, root: ROOT });
  }

  const route = (req.url || '').split('?')[0].replace(/^\/+/, '');
  if (req.method === 'POST' && route.startsWith('collab/')) {
    if (route === 'collab/create' && req.headers['x-bridge-token'] !== TOKEN) {
      return fail(res, 401, 'Invalid bridge token.');
    }
    try {
      const body = await readBody(req);
      if (route === 'collab/create') {
        return send(res, 200, await createCollabRoom(body));
      }
      const code = req.headers['x-collab-code'];
      if (typeof code !== 'string' || !code) return fail(res, 401, 'A collaboration invite code is required.');
      if (route === 'collab/join') {
        return send(res, 200, await handleCollabAction({ ...body, action: 'join' }, code));
      }
      if (route === 'collab/action') {
        return send(res, 200, await handleCollabAction(body, code));
      }
      if (route === 'collab/events') {
        await streamCollabEvents(req, res, body, code);
        return;
      }
      return fail(res, 404, `Unknown route /${route}`);
    } catch (err) {
      if (!res.headersSent) return fail(res, 400, err?.message || String(err));
      res.end();
      return;
    }
  }

  const token = req.headers['x-bridge-token'];
  if (token !== TOKEN) {
    return fail(res, 401, 'Invalid bridge token. Copy the token printed by the bridge into Settings.');
  }

  if (req.method === 'POST' && route === 'write-bytes') {
    try {
      const requestUrl = new URL(req.url || '', 'http://bridge.local');
      const abs = resolvePath(requestUrl.searchParams.get('path'));
      const content = await readBinaryBody(req);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content);
      return send(res, 200, { ok: true, bytes: content.length });
    } catch (err) {
      return fail(res, 400, err?.message || String(err));
    }
  }

  // The provider relay mirrors real HTTP methods (GET for /models, POST for chat).
  if (route === 'proxy') {
    const target = new URL(req.url || '', 'http://bridge.local').searchParams.get('url');
    try {
      return await proxy(req, res, target);
    } catch (err) {
      if (!res.headersSent) return fail(res, 502, `proxy: ${err?.message || String(err)}`);
      res.end();
      return;
    }
  }

  if (req.method !== 'POST') return fail(res, 405, 'Use POST');

  if (route === 'term/run') {
    try {
      const body = await readBody(req);
      return await startTerminalRun(req, res, body);
    } catch (err) {
      if (!res.headersSent) return fail(res, 400, err?.message || String(err));
      try { res.end(); } catch { /* ignore */ }
      return;
    }
  }

  const handler = routes[route];
  if (!handler) return fail(res, 404, `Unknown route /${route}`);

  try {
    const body = await readBody(req);
    const result = await handler(body);
    send(res, 200, result);
  } catch (err) {
    fail(res, 400, err?.message || String(err));
  }
});

server.listen(PORT, HOST, () => {
  const line = '─'.repeat(58);
  console.log(`\n\x1b[38;5;191m${line}\x1b[0m`);
  console.log('  \x1b[1mszrai bridge\x1b[0m  real files + shell for the browser agent');
  console.log(`\x1b[38;5;191m${line}\x1b[0m`);
  console.log(`  root   ${ROOT}`);
  console.log(`  url    http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(`  token  \x1b[1m${TOKEN}\x1b[0m`);
  console.log(`  relay  http://127.0.0.1:${PORT}/proxy?url=…  (provider CORS fallback)`);
  if (HOST === '0.0.0.0' || HOST === '::') {
    const addresses = Object.values(os.networkInterfaces()).flat().filter((item) => item && item.family === 'IPv4' && !item.internal);
    for (const address of addresses) console.log(`  LAN    http://${address.address}:${PORT}`);
    console.log('  ! LAN access enabled: share the room invite code, not the bridge token.');
  }
  if (ALLOW_ANY) console.log('  \x1b[31m! full disk access enabled (--allow-any)\x1b[0m');
  console.log('\n  Open szrai → Settings → Workspace → Bridge, paste the URL + token.');
  console.log('  Press Ctrl+C to stop.\n');
});

server.on('error', (err) => {
  console.error(`\nBridge failed: ${err.message}`);
  if (err.code === 'EADDRINUSE') console.error(`Port ${PORT} is busy. Try --port ${PORT + 1}.`);
  process.exit(1);
});

process.on('SIGINT', async () => {
  await Promise.all([...devServers.keys()].map((projectId) => stopDev(projectId)));
  for (const [id, run] of termRuns) {
    try { if (run?.child && run.child.exitCode === null) killTree(run.child); } catch { /* ignore */ }
    termRuns.delete(id);
  }
  process.exit(0);
});
