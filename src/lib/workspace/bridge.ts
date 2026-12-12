import { WorkspaceError, normalizePath, type DirEntry, type RunResult, type Workspace } from './types';

export interface BridgeInfo {
  root: string;
  platform: string;
  allowAny: boolean;
  version: string;
}

/**
 * Talks to the optional local bridge (`node bridge/server.mjs`). This is what
 * gives the agent real shell execution and full-disk file access.
 */
export class BridgeWorkspace implements Workspace {
  kind = 'bridge' as const;
  label: string;
  info: BridgeInfo | null = null;

  constructor(
    private baseUrl: string,
    private token: string,
    label = 'local bridge',
  ) {
    this.label = label;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private async post<T>(route: string, body: Record<string, any> = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.baseUrl + route, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-bridge-token': this.token,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new WorkspaceError(
        `Cannot reach the local bridge at ${this.baseUrl}. Run "npm run bridge" in a terminal, then reconnect.`,
      );
    }
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* non-json */
    }
    if (!res.ok || json?.error) {
      throw new WorkspaceError(json?.error || `Bridge error ${res.status} ${res.statusText}`);
    }
    return json as T;
  }

  async connect(): Promise<BridgeInfo> {
    const info = await this.post<BridgeInfo>('/info');
    this.info = info;
    this.label = info.root;
    return info;
  }

  async list(path: string): Promise<DirEntry[]> {
    const res = await this.post<{ entries: DirEntry[] }>('/list', { path: normalizePath(path) });
    return res.entries;
  }

  async read(path: string): Promise<string> {
    const res = await this.post<{ content: string }>('/read', { path: normalizePath(path) });
    return res.content;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const res = await this.post<{ base64: string }>('/read-bytes', { path: normalizePath(path) });
    const b64 = res.base64 || '';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async write(path: string, content: string): Promise<void> {
    await this.post('/write', { path: normalizePath(path), content });
  }

  async writeBytes(path: string, content: Uint8Array<ArrayBuffer>): Promise<void> {
    let response: Response;
    try {
      response = await fetch(
        `${this.baseUrl}/write-bytes?path=${encodeURIComponent(normalizePath(path))}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'x-bridge-token': this.token,
          },
          body: content,
        },
      );
    } catch {
      throw new WorkspaceError(
        `Cannot reach the local bridge at ${this.baseUrl}. Run "npm run bridge" in a terminal, then reconnect.`,
      );
    }
    let result: any;
    try {
      result = await response.json();
    } catch {
      /* non-json */
    }
    if (!response.ok || result?.error) {
      throw new WorkspaceError(result?.error || `Bridge error ${response.status} ${response.statusText}`);
    }
  }

  async mkdir(path: string): Promise<void> {
    await this.post('/mkdir', { path: normalizePath(path) });
  }

  async remove(path: string): Promise<void> {
    await this.post('/remove', { path: normalizePath(path) });
  }

  async move(from: string, to: string): Promise<void> {
    await this.post('/move', { from: normalizePath(from), to: normalizePath(to) });
  }

  async run(command: string, cwd?: string, timeoutMs?: number, env?: Record<string, string>): Promise<RunResult> {
    return this.post<RunResult>('/run', {
      command,
      cwd: cwd ? normalizePath(cwd) : '/',
      timeoutMs,
      ...(env && Object.keys(env).length ? { env } : {}),
    });
  }
}
