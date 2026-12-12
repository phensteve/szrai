import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import {
  WorkspaceError,
  dirname,
  joinPath,
  normalizePath,
  type DirEntry,
  type RunResult,
  type Workspace,
} from './types';

const execAsync = promisify(exec) as (
  command: string,
  options: { cwd?: string; timeout?: number; maxBuffer?: number },
) => Promise<{ stdout: string; stderr: string }>;

/**
 * A workspace bound to a real directory on the local filesystem — the shape a
 * headless/scripted agent run needs (no browser, no bridge). Paths use the same
 * '/'-rooted convention as the rest of the agent tools.
 */
export class FsWorkspace implements Workspace {
  kind = 'bridge' as const;
  label: string;
  root: string;

  constructor(root: string, label = 'headless workspace') {
    this.root = root.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    this.label = label;
  }

  private abs(path: string): string {
    const normalized = normalizePath(path);
    const base = this.root === '/' ? '' : this.root;
    return `${base}${normalized === '/' ? '/' : normalized}`;
  }

  async list(path: string): Promise<DirEntry[]> {
    const absolute = this.abs(path);
    const entries: DirEntry[] = [];
    try {
      const fs = await import('node:fs/promises');
      const dirents = await fs.readdir(absolute, { withFileTypes: true });
      for (const entry of dirents) {
        entries.push({
          name: entry.name,
          path: joinPath(normalizePath(path), entry.name),
          type: entry.isDirectory() ? 'dir' : 'file',
          size: entry.isFile() ? entry.size : undefined,
        });
      }
    } catch (err: any) {
      throw new WorkspaceError(`Cannot list ${normalizePath(path)}: ${err?.message || String(err)}`);
    }
    return entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  async read(path: string): Promise<string> {
    try {
      const fs = await import('node:fs/promises');
      return await fs.readFile(this.abs(path), 'utf8');
    } catch (err: any) {
      throw new WorkspaceError(`Cannot read ${normalizePath(path)}: ${err?.message || String(err)}`);
    }
  }

  async readBytes(path: string): Promise<Uint8Array> {
    try {
      const fs = (await import('node:fs/promises')) as any;
      const buf = await fs.readFile(this.abs(path));
      const bytes = buf as Uint8Array;
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    } catch (err: any) {
      throw new WorkspaceError(`Cannot read ${normalizePath(path)}: ${err?.message || String(err)}`);
    }
  }

  async write(path: string, content: string): Promise<void> {
    try {
      const fs = await import('node:fs/promises');
      await fs.mkdir(dirname(this.abs(path)), { recursive: true });
      await fs.writeFile(this.abs(path), content, 'utf8');
    } catch (err: any) {
      throw new WorkspaceError(`Cannot write ${normalizePath(path)}: ${err?.message || String(err)}`);
    }
  }

  async writeBytes(path: string, content: Uint8Array<ArrayBuffer>): Promise<void> {
    try {
      const fs = (await import('node:fs/promises')) as any;
      await fs.mkdir(dirname(this.abs(path)), { recursive: true });
      await fs.writeFile(this.abs(path), content);
    } catch (err: any) {
      throw new WorkspaceError(`Cannot write ${normalizePath(path)}: ${err?.message || String(err)}`);
    }
  }

  async mkdir(path: string): Promise<void> {
    try {
      const fs = await import('node:fs/promises');
      await fs.mkdir(this.abs(path), { recursive: true });
    } catch (err: any) {
      throw new WorkspaceError(`Cannot mkdir ${normalizePath(path)}: ${err?.message || String(err)}`);
    }
  }

  async remove(path: string): Promise<void> {
    const normalized = normalizePath(path);
    if (normalized === '/') throw new WorkspaceError('Refusing to delete the workspace root.');
    try {
      const fs = await import('node:fs/promises');
      await fs.rm(this.abs(path), { recursive: true, force: true });
    } catch (err: any) {
      throw new WorkspaceError(`Cannot delete ${normalized}: ${err?.message || String(err)}`);
    }
  }

  async move(from: string, to: string): Promise<void> {
    const fromPath = normalizePath(from);
    const toPath = normalizePath(to);
    if (fromPath === '/' || toPath === '/') throw new WorkspaceError('Cannot move the workspace root.');
    try {
      const fs = await import('node:fs/promises');
      await fs.rename(this.abs(fromPath), this.abs(toPath));
    } catch (err: any) {
      throw new WorkspaceError(`Cannot move ${fromPath} → ${toPath}: ${err?.message || String(err)}`);
    }
  }

  async run(command: string, cwd?: string, timeoutMs?: number, env?: Record<string, string>): Promise<RunResult> {
    const workingDir = cwd ? this.abs(cwd) : this.root;
    const extraEnv =
      env && typeof env === 'object' && !Array.isArray(env)
        ? Object.fromEntries(
            Object.entries(env).filter(([k, v]) => typeof k === 'string' && k && typeof v === 'string'),
          )
        : {};
    try {
      const nodeProcess = (globalThis as any).process as { env?: Record<string, string | undefined> } | undefined;
      const { stdout, stderr } = await execAsync(command, {
        cwd: workingDir,
        timeout: timeoutMs ?? 60_000,
        maxBuffer: 1_000_000,
        env: { ...(nodeProcess?.env ?? {}), ...extraEnv },
      } as any);
      return { stdout: stdout?.toString?.() ?? '', stderr: stderr?.toString?.() ?? '', code: 0 };
    } catch (err: any) {
      const e = err as any;
      const timedOut = /timeout|ETIMEDOUT/i.test(String(e?.message ?? ''));
      return {
        stdout: e?.stdout?.toString?.() ?? '',
        stderr: e?.stderr?.toString?.() ?? '',
        code: typeof e?.code === 'number' ? e.code : 1,
        timedOut,
      };
    }
  }
}
