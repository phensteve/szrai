export type EntryType = 'file' | 'dir';

export interface DirEntry {
  name: string;
  path: string;
  type: EntryType;
  size?: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
  timedOut?: boolean;
}

export interface Workspace {
  kind: 'browser' | 'bridge';
  /** Human-readable label, e.g. folder name or bridge root. */
  label: string;
  /** Workspace root path (normalized, e.g. "/") used for external-path scoping. */
  root?: string;
  list(path: string): Promise<DirEntry[]>;
  read(path: string): Promise<string>;
  readBytes?(path: string): Promise<Uint8Array>;
  write(path: string, content: string): Promise<void>;
  writeBytes(path: string, content: Uint8Array<ArrayBuffer>): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
  /** Only available when a real shell exists (bridge workspace). */
  run?(command: string, cwd?: string, timeoutMs?: number, env?: Record<string, string>): Promise<RunResult>;
}

export class WorkspaceError extends Error {}

export function normalizePath(input: string): string {
  const raw = (input || '/').replace(/\\/g, '/');
  const parts: string[] = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return '/' + parts.join('/');
}

export function segments(path: string): string[] {
  return normalizePath(path).split('/').filter(Boolean);
}

export function dirname(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

export function basename(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

export function joinPath(base: string, name: string): string {
  return normalizePath(`${base}/${name}`);
}

export function extname(path: string): string {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i).toLowerCase();
}

export function humanSize(bytes?: number): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function looksBinary(text: string): boolean {
  const sample = text.slice(0, 2000);
  if (sample.includes('\u0000')) return true;
  let control = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code < 9 || (code > 13 && code < 32)) control++;
  }
  return control / Math.max(1, sample.length) > 0.1;
}

export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.output',
  'coverage',
  'takes',
  'milestones',
  '.turbo',
  '.cache',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
]);

export function truncate(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: text.slice(0, max), truncated: true };
}
