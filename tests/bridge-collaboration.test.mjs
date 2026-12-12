import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = path.join(projectRoot, 'bridge', 'server.mjs');
const bridgeToken = 'test-bridge-token';

async function unusedPort() {
  const server = http.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const closed = once(server, 'close');
  server.close();
  await closed;
  return address.port;
}

async function waitForBridge(url, child) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null) throw new Error('Bridge exited before it became ready.');
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('Bridge did not become ready in time.');
}

async function post(url, route, body, headers = {}) {
  const response = await fetch(`${url}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  return { response, result };
}

test('LAN collaboration streams updates and only merges unanimous, conflict-free proposals', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'szrai-collab-'));
  const port = await unusedPort();
  const url = `http://127.0.0.1:${port}`;
  let child;
  let streamController;
  let streamReader;

  try {
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.writeFile(path.join(root, 'src', 'app.txt'), 'base');
    child = spawn(process.execPath, [
      bridgePath,
      '--root', root,
      '--port', String(port),
      '--token', bridgeToken,
    ], { cwd: projectRoot, stdio: 'ignore' });
    await waitForBridge(url, child);

    const host = await post(url, '/collab/create', {
      memberId: 'host-member',
      name: 'Host',
      projectName: 'Test project',
    }, { 'x-bridge-token': bridgeToken });
    assert.equal(host.response.status, 200);
    assert.equal(typeof host.result.code, 'string');

    const inviteHeaders = { 'x-collab-code': host.result.code };
    const guest = await post(url, '/collab/join', {
      roomId: host.result.id,
      memberId: 'guest-member',
      name: 'Guest',
    }, inviteHeaders);
    assert.equal(guest.response.status, 200);
    assert.equal(guest.result.members.length, 2);

    const unauthorized = await post(url, '/info', {}, inviteHeaders);
    assert.equal(unauthorized.response.status, 401);

    streamController = new AbortController();
    const streamResponse = await fetch(`${url}/collab/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...inviteHeaders },
      body: JSON.stringify({
        roomId: host.result.id,
        memberId: 'guest-member',
        after: guest.result.cursor,
      }),
      signal: streamController.signal,
    });
    assert.equal(streamResponse.status, 200);
    streamReader = streamResponse.body.getReader();

    const chat = await post(url, '/collab/action', {
      action: 'message',
      roomId: host.result.id,
      memberId: 'host-member',
      text: 'Live message',
    }, inviteHeaders);
    assert.equal(chat.response.status, 200);
    let timeout;
    const firstChunk = await Promise.race([
      streamReader.read(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Timed out waiting for live room event.')), 3000);
      }),
    ]).finally(() => clearTimeout(timeout));
    assert.match(new TextDecoder().decode(firstChunk.value), /Live message/);

    const proposed = await post(url, '/collab/action', {
      action: 'propose',
      roomId: host.result.id,
      memberId: 'guest-member',
      title: 'Update app',
      files: [{ path: '/src/app.txt', before: 'base', after: 'proposed' }],
    }, inviteHeaders);
    assert.equal(proposed.response.status, 200);

    const hostVote = await post(url, '/collab/action', {
      action: 'vote',
      roomId: host.result.id,
      memberId: 'host-member',
      proposalId: proposed.result.proposalId,
      approved: true,
    }, inviteHeaders);
    assert.equal(hostVote.response.status, 200);
    const prematureMerge = await post(url, '/collab/action', {
      action: 'merge',
      roomId: host.result.id,
      memberId: 'host-member',
      proposalId: proposed.result.proposalId,
    }, inviteHeaders);
    assert.equal(prematureMerge.response.status, 400);

    const guestVote = await post(url, '/collab/action', {
      action: 'vote',
      roomId: host.result.id,
      memberId: 'guest-member',
      proposalId: proposed.result.proposalId,
      approved: true,
    }, inviteHeaders);
    assert.equal(guestVote.response.status, 200);
    const merged = await post(url, '/collab/action', {
      action: 'merge',
      roomId: host.result.id,
      memberId: 'guest-member',
      proposalId: proposed.result.proposalId,
    }, inviteHeaders);
    assert.equal(merged.response.status, 200);
    assert.equal(await fs.readFile(path.join(root, 'src', 'app.txt'), 'utf8'), 'proposed');
    const mergedFiles = await post(url, '/collab/action', {
      action: 'get-merged',
      roomId: host.result.id,
      memberId: 'guest-member',
      proposalId: proposed.result.proposalId,
    }, inviteHeaders);
    assert.deepEqual(mergedFiles.result.files, [
      { path: '/src/app.txt', before: 'base', after: 'proposed' },
    ]);

    const conflicting = await post(url, '/collab/action', {
      action: 'propose',
      roomId: host.result.id,
      memberId: 'guest-member',
      title: 'Conflicting update',
      files: [{ path: '/src/app.txt', before: 'proposed', after: 'stale proposal' }],
    }, inviteHeaders);
    assert.equal(conflicting.response.status, 200);
    await fs.writeFile(path.join(root, 'src', 'app.txt'), 'changed elsewhere');
    for (const memberId of ['host-member', 'guest-member']) {
      const vote = await post(url, '/collab/action', {
        action: 'vote',
        roomId: host.result.id,
        memberId,
        proposalId: conflicting.result.proposalId,
        approved: true,
      }, inviteHeaders);
      assert.equal(vote.response.status, 200);
    }
    const conflictMerge = await post(url, '/collab/action', {
      action: 'merge',
      roomId: host.result.id,
      memberId: 'host-member',
      proposalId: conflicting.result.proposalId,
    }, inviteHeaders);
    assert.equal(conflictMerge.response.status, 400);
    assert.equal(await fs.readFile(path.join(root, 'src', 'app.txt'), 'utf8'), 'changed elsewhere');

    const escape = await post(url, '/collab/action', {
      action: 'propose',
      roomId: host.result.id,
      memberId: 'guest-member',
      title: 'Escape attempt',
      files: [{ path: '../outside.txt', before: null, after: 'nope' }],
    }, inviteHeaders);
    assert.equal(escape.response.status, 400);
  } finally {
    streamController?.abort();
    await streamReader?.cancel().catch(() => {});
    if (child && child.exitCode === null) {
      child.kill();
      await once(child, 'exit').catch(() => {});
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});
