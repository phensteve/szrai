// File System Access API surface that TypeScript's DOM lib does not ship yet.
interface Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
  }) => Promise<FileSystemDirectoryHandle>;
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    types?: { description?: string; accept: Record<string, string[]> };
  }) => Promise<FileSystemFileHandle[]>;
  SpeechRecognition?: any;
  webkitSpeechRecognition?: any;
}

declare module 'node:child_process' {
  interface ExecOptions {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
  }
  interface ExecResult {
    stdout: string;
    stderr: string;
  }
  export function exec(command: string, options: ExecOptions): Promise<ExecResult>;
}
declare module 'node:util' {
  export function promisify<T>(fn: (...args: any[]) => Promise<T>): (...args: any[]) => Promise<T>;
}
declare module 'node:fs/promises' {
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  export function writeFile(path: string, data: any, encoding: string): Promise<void>;
  export function readFile(path: string, encoding: string): Promise<string>;
  export function readdir(path: string, options: { withFileTypes: boolean }): Promise<any[]>;
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function rename(from: string, to: string): Promise<void>;
}
