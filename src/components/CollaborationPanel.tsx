import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileChange } from '../types';
import { Icon } from './Icon';

interface Member {
  id: string;
  name: string;
}

interface RoomMessage {
  id: string;
  memberId: string;
  name: string;
  text: string;
  at: number;
}

interface Proposal {
  id: string;
  title: string;
  author: string;
  authorId: string;
  createdAt: number;
  paths: string[];
  status: string;
  approvals: string[];
  rejections: string[];
}

interface RoomSnapshot {
  id: string;
  name: string;
  members: Member[];
  proposals: Proposal[];
  chat: RoomMessage[];
}

interface RoomRecord {
  url: string;
  roomId: string;
  code: string;
  memberId: string;
}

interface MergedFile {
  path: string;
  before: string | null;
  after: string | null;
}

const memberIdFor = (projectId: string) => {
  const key = `szrai.collab.member:${projectId}`;
  let id = localStorage.getItem(key);
  if (!id) {
    id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(key, id);
  }
  return id;
};

function storedRoom(projectId: string): RoomRecord | null {
  try {
    const raw = localStorage.getItem(`szrai.collab.room:${projectId}`);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<RoomRecord>;
    if (typeof value.url !== 'string' || typeof value.roomId !== 'string' ||
      typeof value.code !== 'string' || typeof value.memberId !== 'string') return null;
    return value as RoomRecord;
  } catch {
    return null;
  }
}

export function CollaborationPanel({
  projectId,
  projectName,
  bridgeUrl,
  bridgeToken,
  changes,
  onMerged,
}: {
  projectId: string;
  projectName: string;
  bridgeUrl: string;
  bridgeToken: string;
  changes: FileChange[];
  onMerged: (paths: string[], files: MergedFile[]) => void;
}) {
  const [record, setRecord] = useState<RoomRecord | null>(() => storedRoom(projectId));
  const [url, setUrl] = useState(() => storedRoom(projectId)?.url || bridgeUrl);
  const [masterToken, setMasterToken] = useState(bridgeToken);
  const [roomIdDraft, setRoomIdDraft] = useState('');
  const [inviteDraft, setInviteDraft] = useState('');
  const [name, setName] = useState(() => localStorage.getItem('szrai.collab.name') || '');
  const [title, setTitle] = useState('Code proposal');
  const [messageDraft, setMessageDraft] = useState('');
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const cursorRef = useRef(0);
  const streamRef = useRef<AbortController | null>(null);
  const persist = useCallback((next: RoomRecord | null) => {
    setRecord(next);
    if (next) localStorage.setItem(`szrai.collab.room:${projectId}`, JSON.stringify(next));
    else localStorage.removeItem(`szrai.collab.room:${projectId}`);
  }, [projectId]);

  const request = useCallback(async <T,>(
    path: string,
    body: Record<string, unknown>,
    credentials: { bridgeToken?: string; code?: string },
    targetUrl?: string,
  ): Promise<T> => {
    const response = await fetch(`${(targetUrl || record?.url || url).replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(credentials.bridgeToken ? { 'x-bridge-token': credentials.bridgeToken } : {}),
        ...(credentials.code ? { 'x-collab-code': credentials.code } : {}),
      },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || `Bridge request failed (${response.status}).`);
    return result as T;
  }, [record?.url, url]);

  const connect = useCallback(async (next: RoomRecord, nextName: string) => {
    const joined = await request<RoomSnapshot & { memberId: string; cursor: number }>(
      '/collab/join',
      { roomId: next.roomId, memberId: next.memberId, name: nextName || 'Guest' },
      { code: next.code },
      next.url,
    );
    const updated = { ...next, memberId: joined.memberId };
    persist(updated);
    cursorRef.current = joined.cursor;
    setSnapshot(joined);
    setOnline(true);
    setError('');
  }, [persist, request]);

  const joinRoom = useCallback(async () => {
    const roomId = (roomIdDraft || record?.roomId || '').trim().toUpperCase();
    const code = (inviteDraft || record?.code || '').trim();
    const memberId = record?.memberId || memberIdFor(projectId);
    if (!url.trim() || !roomId || !code) {
      setError('Enter the host bridge URL, room ID, and invite code.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      localStorage.setItem('szrai.collab.name', name.trim());
      await connect({ url: url.trim(), roomId, code, memberId }, name.trim());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setOnline(false);
    } finally {
      setBusy(false);
    }
  }, [connect, inviteDraft, name, projectId, record, roomIdDraft, url]);

  const createRoom = useCallback(async () => {
    if (!url.trim() || !masterToken.trim()) {
      setError('The host must enter the LAN bridge URL and its bridge token to create a room.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const memberId = memberIdFor(projectId);
      const created = await request<RoomSnapshot & { code: string; memberId: string }>(
        '/collab/create',
        { memberId, name: name.trim() || 'Host', projectName, },
        { bridgeToken: masterToken.trim() },
        url.trim(),
      );
      localStorage.setItem('szrai.collab.name', name.trim() || 'Host');
      const next = { url: url.trim(), roomId: created.id, code: created.code, memberId: created.memberId };
      persist(next);
      setSnapshot(created);
      setRoomIdDraft(created.id);
      setInviteDraft(created.code);
      setOnline(true);
      setNotice('Room created. Share the bridge URL, room ID, and invite code with collaborators.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }, [masterToken, name, projectId, projectName, persist, request, url]);

  const action = useCallback(async (actionName: string, args: Record<string, unknown> = {}) => {
    if (!record) return;
    const result = await request<{ ok: boolean; snapshot?: RoomSnapshot; files?: MergedFile[] }>(
      '/collab/action',
      { action: actionName, roomId: record.roomId, memberId: record.memberId, ...args },
      { code: record.code },
    );
    if (result.snapshot) setSnapshot(result.snapshot);
    return result;
  }, [record, request]);

  const disconnect = useCallback(async () => {
    try {
      await action('leave');
    } catch {
      // The room may already have expired or the bridge may be offline.
    }
    streamRef.current?.abort();
    streamRef.current = null;
    setOnline(false);
    setSnapshot(null);
    persist(null);
  }, [action, persist]);

  useEffect(() => {
    if (!online || !record) return;
    let cancelled = false;
    let retryTimer = 0;
    const controller = new AbortController();
    streamRef.current = controller;
    const stream = async () => {
      while (!cancelled) {
        try {
          const response = await fetch(`${record.url.replace(/\/+$/, '')}/collab/events`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-collab-code': record.code },
            body: JSON.stringify({
              roomId: record.roomId,
              memberId: record.memberId,
              after: cursorRef.current,
            }),
            signal: controller.signal,
          });
          if (!response.ok || !response.body) {
            const result = await response.json().catch(() => null);
            throw new Error(result?.error || `Collaboration stream failed (${response.status}).`);
          }
          setError('');
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!cancelled) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let lineEnd = buffer.indexOf('\n\n');
            while (lineEnd >= 0) {
              const block = buffer.slice(0, lineEnd);
              buffer = buffer.slice(lineEnd + 2);
              const dataLine = block.split('\n').find((line) => line.startsWith('data:'));
              if (dataLine) {
                const event = JSON.parse(dataLine.slice(5).trim()) as {
                  id: number;
                  type: string;
                  data: {
                    id?: string;
                    memberId?: string;
                    name?: string;
                    text?: string;
                    at?: number;
                    paths?: string[];
                    proposalId?: string;
                  };
                };
                cursorRef.current = Math.max(cursorRef.current, event.id);
                if (event.type === 'message' && event.data.id && event.data.memberId &&
                  event.data.name && event.data.text && event.data.at) {
                  setSnapshot((current) => current && ({
                    ...current,
                    chat: [
                      ...current.chat.filter((item) => item.id !== event.data.id),
                      event.data as RoomMessage,
                    ].slice(-100),
                  }));
                }
                if (event.type === 'merged' && event.data.proposalId) {
                  void action('get-merged', { proposalId: event.data.proposalId })
                    .then((result) => onMerged(event.data.paths || [], result?.files || []))
                    .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
                }
                void action('heartbeat').catch(() => {});
              }
              lineEnd = buffer.indexOf('\n\n');
            }
          }
          if (!cancelled) throw new Error('Collaboration stream disconnected.');
        } catch (reason) {
          if (cancelled || controller.signal.aborted) return;
          setError(reason instanceof Error ? reason.message : String(reason));
          await new Promise<void>((resolve) => {
            retryTimer = window.setTimeout(resolve, 1500);
          });
        }
      }
    };
    void stream();
    return () => {
      cancelled = true;
      window.clearTimeout(retryTimer);
      controller.abort();
      if (streamRef.current === controller) streamRef.current = null;
    };
  }, [action, onMerged, online, record]);

  useEffect(() => {
    if (!online || !record) return;
    const timer = window.setInterval(() => {
      void action('heartbeat').catch((reason) => {
        setOnline(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      });
    }, 10000);
    return () => window.clearInterval(timer);
  }, [action, online, record]);

  const sendMessage = async () => {
    const text = messageDraft.trim();
    if (!text) return;
    setBusy(true);
    try {
      await action('message', { text });
      setMessageDraft('');
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const proposeChanges = async () => {
    if (!changes.length) return;
    if (changes.length > 12) {
      setError('A proposal can contain up to 12 files. Reduce the current change set first.');
      return;
    }
    setBusy(true);
    try {
      await action('propose', {
        title: title.trim() || 'Code proposal',
        files: changes.map(({ path, before, after }) => ({ path, before, after })),
      });
      setNotice('Proposal shared for review. Every connected collaborator must approve before merge.');
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const vote = async (proposalId: string, approved: boolean) => {
    setBusy(true);
    try {
      await action('vote', { proposalId, approved });
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const merge = async (proposalId: string) => {
    setBusy(true);
    try {
      await action('merge', { proposalId });
      setNotice('Approved proposal merged into the host workspace.');
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const copyInvite = async () => {
    if (!record) return;
    try {
      await navigator.clipboard.writeText(`SZRAI collaboration\nBridge: ${record.url}\nRoom: ${record.roomId}\nInvite code: ${record.code}`);
      setNotice('Invite details copied. Send them privately to collaborators.');
    } catch {
      setError('Could not access the clipboard. Copy the bridge URL, room ID, and code manually.');
    }
  };

  return (
    <div className="collab-panel">
      <div className="panel-head">
        <div>
          <strong>Collaboration</strong>
          <span>{online ? `${snapshot?.members.length ?? 1} connected` : 'Private LAN room'}</span>
        </div>
        {online && <span className="tag ok-tag">live</span>}
      </div>

      {!online ? (
        <div className="collab-connect">
          <p>Host a real-time room on your Wi-Fi, or join a teammate’s room. The invite code only grants access to this room; it is not the bridge’s file/shell token.</p>
          <label>Bridge URL<input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="http://192.168.1.20:4317" /></label>
          <label>Your name<input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name shown to teammates" maxLength={32} /></label>
          {record ? (
            <div className="collab-saved-room">
              <span>Saved room <strong>{record.roomId}</strong></span>
              <button className="btn tiny" onClick={() => void joinRoom()} disabled={busy}>Reconnect</button>
              <button className="btn tiny ghost-danger" onClick={() => persist(null)}>Forget</button>
            </div>
          ) : null}
          <details className="collab-host">
            <summary>Host a room</summary>
            <label>Host bridge token<input type="password" value={masterToken} onChange={(event) => setMasterToken(event.target.value)} placeholder="Only needed by the host" autoComplete="new-password" /></label>
            <button className="btn primary" onClick={() => void createRoom()} disabled={busy || !masterToken.trim()}>
              <Icon name="plus" size={12} /> Create room
            </button>
            <small>Start the bridge with <code>node bridge/server.mjs --root . --host 0.0.0.0</code>. Allow the port through your firewall only for your private network.</small>
          </details>
          <details className="collab-join" open={!record}>
            <summary>Join a room</summary>
            <label>Room ID<input value={roomIdDraft} onChange={(event) => setRoomIdDraft(event.target.value.toUpperCase())} placeholder="6-character room ID" maxLength={6} /></label>
            <label>Invite code<input value={inviteDraft} onChange={(event) => setInviteDraft(event.target.value)} placeholder="Ask the host to share it privately" /></label>
            <button className="btn" onClick={() => void joinRoom()} disabled={busy}>Join room</button>
          </details>
        </div>
      ) : (
        <>
          <div className="collab-room-head">
            <div><span>Room</span><strong>{record?.roomId}</strong></div>
            <button className="btn tiny" onClick={() => void copyInvite()} title="Copy invite details"><Icon name="copy" size={11} /> Invite</button>
            <button className="btn tiny ghost-danger" onClick={() => void disconnect()}>Leave</button>
          </div>
          <section className="collab-members">
            <div className="collab-section-title">Connected · {snapshot?.members.length ?? 0}</div>
            <div className="collab-member-list">
              {snapshot?.members.map((member) => <span className="collab-member" key={member.id}>{member.name}</span>)}
            </div>
          </section>
          <section className="collab-chat">
            <div className="collab-section-title">Live room chat</div>
            <div className="collab-messages">
              {snapshot?.chat.map((item) => (
                <div className="collab-message" key={item.id}>
                  <strong>{item.name}</strong><span>{new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  <p>{item.text}</p>
                </div>
              ))}
              {!snapshot?.chat.length && <small>Messages appear here for everyone in this room.</small>}
            </div>
            <div className="collab-send">
              <input value={messageDraft} onChange={(event) => setMessageDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void sendMessage(); }} placeholder="Message the room…" maxLength={2000} />
              <button className="icon-btn" onClick={() => void sendMessage()} disabled={busy || !messageDraft.trim()} title="Send message"><Icon name="send" size={13} /></button>
            </div>
          </section>
          <section className="collab-propose">
            <div className="collab-section-title">Propose a branch</div>
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={100} aria-label="Proposal title" />
            <button className="btn" onClick={() => void proposeChanges()} disabled={busy || !changes.length}>
              <Icon name="git" size={12} /> Share {changes.length} current file change{changes.length === 1 ? '' : 's'}
            </button>
            <small>Proposals keep each person’s edits separate until the whole room approves. Merge checks that shared base files have not changed.</small>
          </section>
          <section className="collab-proposals">
            <div className="collab-section-title">Review branches · {snapshot?.proposals.length ?? 0}</div>
            {snapshot?.proposals.map((proposal) => {
              const currentMemberId = record?.memberId;
              const approved = proposal.approvals.includes(currentMemberId || '');
              const rejected = proposal.rejections.includes(currentMemberId || '');
              const allApproved = !!snapshot.members.length &&
                snapshot.members.every((member) => proposal.approvals.includes(member.id));
              return (
                <article className="collab-proposal" key={proposal.id}>
                  <strong>{proposal.title}</strong>
                  <small>by {proposal.author} · {proposal.paths.length} file{proposal.paths.length === 1 ? '' : 's'}</small>
                  <div className="collab-paths">{proposal.paths.map((path) => <code key={path}>{path}</code>)}</div>
                  <div className="collab-votes">{proposal.approvals.length} / {snapshot.members.length} approvals{proposal.rejections.length ? ` · ${proposal.rejections.length} declined` : ''}</div>
                  {proposal.status === 'review' && (
                    <div className="collab-vote-actions">
                      <button className={`btn tiny ${approved ? 'primary' : ''}`} onClick={() => void vote(proposal.id, true)} disabled={busy}>Approve</button>
                      <button className={`btn tiny ${rejected ? 'primary' : ''}`} onClick={() => void vote(proposal.id, false)} disabled={busy}>Request changes</button>
                      <button className="btn tiny" onClick={() => void merge(proposal.id)} disabled={busy || !allApproved || snapshot.members.length < 2}>Merge</button>
                    </div>
                  )}
                  {proposal.status === 'merged' && <span className="tag ok-tag">merged</span>}
                </article>
              );
            })}
            {!snapshot?.proposals.length && <small>No proposals yet.</small>}
          </section>
        </>
      )}
      {notice && <div className="collab-notice">{notice}</div>}
      {error && <div className="collab-error"><Icon name="alert" size={12} /> {error}</div>}
      <div className="collab-footnote">Rooms live in the host bridge’s memory and end when that bridge restarts. Use only on a trusted network; the invite code is a secret.</div>
    </div>
  );
}
