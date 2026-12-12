import { normalizePath, type DirEntry, type RunResult, type Workspace } from './types';

function toInner(base: string, path: string): string {
  const p = normalizePath(path);
  return p === '/' ? normalizePath(base) : normalizePath(`${base}${p}`);
}

function toOuter(base: string, path: string): string {
  const p = normalizePath(path);
  const b = normalizePath(base);
  if (b === '/') return p;
  if (p === b) return '/';
  if (p.startsWith(`${b}/`)) return normalizePath(p.slice(b.length)) || '/';
  return p;
}

export class ScopedWorkspace implements Workspace {
  kind: Workspace['kind'];
  label: string;
  root: string;
  private inner: Workspace;
  private base: string;

  constructor(inner: Workspace, basePath: string, label?: string) {
    this.inner = inner;
    this.base = normalizePath(basePath || '/');
    this.kind = inner.kind;
    this.root = '/';
    const suffix = this.base === '/' ? '' : this.base;
    this.label = label ?? (suffix ? `${inner.label} ${suffix}` : inner.label);
  }

  get basePath(): string {
    return this.base;
  }

  async list(path: string): Promise<DirEntry[]> {
    const entries = await this.inner.list(toInner(this.base, path));
    return entries.map((entry) => ({
      ...entry,
      path: toOuter(this.base, entry.path),
    }));
  }

  async read(path: string): Promise<string> {
    return this.inner.read(toInner(this.base, path));
  }

  async readBytes(path: string): Promise<Uint8Array> {
    if (!this.inner.readBytes) throw new Error('readBytes not supported');
    return this.inner.readBytes(toInner(this.base, path));
  }

  async write(path: string, content: string): Promise<void> {
    return this.inner.write(toInner(this.base, path), content);
  }

  async writeBytes(path: string, content: Uint8Array<ArrayBuffer>): Promise<void> {
    return this.inner.writeBytes(toInner(this.base, path), content);
  }

  async mkdir(path: string): Promise<void> {
    return this.inner.mkdir(toInner(this.base, path));
  }

  async remove(path: string): Promise<void> {
    const p = normalizePath(path);
    if (p === '/') throw new Error('Refusing to delete the scoped project root.');
    return this.inner.remove(toInner(this.base, p));
  }

  async move(from: string, to: string): Promise<void> {
    return this.inner.move(toInner(this.base, from), toInner(this.base, to));
  }

  async run(command: string, cwd?: string, timeoutMs?: number, env?: Record<string, string>): Promise<RunResult> {
    if (!this.inner.run) throw new Error('Shell is not available for this workspace.');
    const innerCwd = cwd ? toInner(this.base, cwd) : this.base;
    return this.inner.run(command, innerCwd, timeoutMs, env);
  }
}

export function isScopedWorkspace(ws: Workspace): ws is ScopedWorkspace {
  return ws instanceof ScopedWorkspace;
}
