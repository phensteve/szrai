import {
  WorkspaceError,
  basename,
  dirname,
  joinPath,
  normalizePath,
  segments,
  type DirEntry,
  type Workspace,
} from './types';

/**
 * A workspace backed by the File System Access API. The user explicitly picks
 * a folder, so the agent can only touch files inside it. Handles are persisted
 * in IndexedDB and permission is re-requested on reload.
 */
export class BrowserWorkspace implements Workspace {
  kind = 'browser' as const;
  /** Workspace root path used for external-path scoping (always "/" — the picker is the boundary). */
  root = '/';
  label: string;
  constructor(
    private dir: FileSystemDirectoryHandle,
    label: string,
  ) {
    this.label = label;
  }

  private async dirHandle(path: string, create = false): Promise<FileSystemDirectoryHandle> {
    let handle = this.dir;
    for (const part of segments(path)) {
      try {
        handle = await handle.getDirectoryHandle(part, { create });
      } catch (err: any) {
        if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
          throw new WorkspaceError('Folder access was denied or expired. Reconnect the workspace and try again.');
        }
        throw new WorkspaceError(
          `Cannot open directory "${normalizePath(path)}"${create ? '' : ' — does it exist?'}. Use list_files to inspect the workspace.`,
        );
      }
    }
    return handle;
  }

  private async fileHandle(path: string, create = false): Promise<FileSystemFileHandle> {
    const parent = await this.dirHandle(dirname(path), create);
    try {
      return await parent.getFileHandle(basename(path), { create });
    } catch (err: any) {
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        throw new WorkspaceError('Folder access was denied or expired. Reconnect the workspace and try again.');
      }
      if (err?.name === 'TypeMismatchError') {
        throw new WorkspaceError(`Cannot open "${normalizePath(path)}" as a file because it is a folder.`);
      }
      throw new WorkspaceError(`File not found: ${normalizePath(path)}`);
    }
  }

  async list(path: string): Promise<DirEntry[]> {
    const p = normalizePath(path);
    const handle = await this.dirHandle(p);
    const entries: DirEntry[] = [];
    const anyHandle = handle as any;
    if (typeof anyHandle.values === 'function') {
      for await (const child of anyHandle.values()) {
        entries.push({
          name: child.name,
          path: joinPath(p, child.name),
          type: child.kind === 'directory' ? 'dir' : 'file',
        });
      }
    } else if (typeof anyHandle.entries === 'function') {
      for await (const [name, child] of anyHandle.entries()) {
        entries.push({
          name,
          path: joinPath(p, name),
          type: child.kind === 'directory' ? 'dir' : 'file',
        });
      }
    }
    return sortEntries(entries);
  }

  async read(path: string): Promise<string> {
    const handle = await this.fileHandle(path);
    const file = await handle.getFile();
    return file.text();
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const handle = await this.fileHandle(path);
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async write(path: string, content: string): Promise<void> {
    const handle = await this.fileHandle(path, true);
    const writable = await handle.createWritable();
    try {
      await writable.write(content);
    } finally {
      await writable.close();
    }
  }

  async writeBytes(path: string, content: Uint8Array<ArrayBuffer>): Promise<void> {
    const handle = await this.fileHandle(path, true);
    const writable = await handle.createWritable();
    try {
      await writable.write(content);
    } finally {
      await writable.close();
    }
  }

  async mkdir(path: string): Promise<void> {
    await this.dirHandle(path, true);
  }

  async remove(path: string): Promise<void> {
    const normalized = normalizePath(path);
    if (normalized === '/') throw new WorkspaceError('Refusing to delete the workspace root.');
    const parent = await this.dirHandle(dirname(normalized));
    await parent.removeEntry(basename(normalized), { recursive: true });
  }

  async move(from: string, to: string): Promise<void> {
    const sourcePath = normalizePath(from);
    const targetPath = normalizePath(to);
    if (sourcePath === '/' || targetPath === '/') {
      throw new WorkspaceError('Cannot move the workspace root.');
    }
    if (sourcePath === targetPath) return;
    if (targetPath.startsWith(`${sourcePath}/`)) {
      throw new WorkspaceError('Cannot move a folder into itself.');
    }

    const sourceParent = await this.dirHandle(dirname(sourcePath));
    const targetParent = await this.dirHandle(dirname(targetPath), true);
    const sourceName = basename(sourcePath);
    const targetName = basename(targetPath);
    let sourceFile: FileSystemFileHandle | null = null;
    let sourceDir: FileSystemDirectoryHandle | null = null;

    try {
      sourceFile = await sourceParent.getFileHandle(sourceName);
    } catch {
      try {
        sourceDir = await sourceParent.getDirectoryHandle(sourceName);
      } catch {
        throw new WorkspaceError(`Path not found: ${sourcePath}`);
      }
    }

    const copyDirectory = async (
      source: FileSystemDirectoryHandle,
      target: FileSystemDirectoryHandle,
    ): Promise<void> => {
      const sourceEntries = source as any;
      const copyFile = async (name: string, file: FileSystemFileHandle): Promise<void> => {
        const targetFile = await target.getFileHandle(name, { create: true });
        const writable = await targetFile.createWritable();
        try {
          await writable.write(await (await file.getFile()).arrayBuffer());
        } finally {
          await writable.close();
        }
      };

      if (typeof sourceEntries.values === 'function') {
        for await (const child of sourceEntries.values()) {
          if (child.kind === 'directory') {
            const childTarget = await target.getDirectoryHandle(child.name, { create: true });
            await copyDirectory(child, childTarget);
          } else {
            await copyFile(child.name, child);
          }
        }
      } else if (typeof sourceEntries.entries === 'function') {
        for await (const [name, child] of sourceEntries.entries()) {
          if (child.kind === 'directory') {
            const childTarget = await target.getDirectoryHandle(name, { create: true });
            await copyDirectory(child, childTarget);
          } else {
            await copyFile(name, child);
          }
        }
      } else {
        throw new WorkspaceError('This browser cannot enumerate folder contents.');
      }
    };

    if (sourceFile) {
      const targetFile = await targetParent.getFileHandle(targetName, { create: true });
      const writable = await targetFile.createWritable();
      try {
        await writable.write(await (await sourceFile.getFile()).arrayBuffer());
      } finally {
        await writable.close();
      }
    } else if (sourceDir) {
      const targetDir = await targetParent.getDirectoryHandle(targetName, { create: true });
      await copyDirectory(sourceDir, targetDir);
    }

    await sourceParent.removeEntry(sourceName, { recursive: true });
  }
}

export function sortEntries(entries: DirEntry[]): DirEntry[] {
  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export async function pickDirectory(): Promise<FileSystemDirectoryHandle | null> {
  if (!window.showDirectoryPicker) {
    throw new WorkspaceError(
      'This browser does not support the File System Access API. Use Chrome, Edge, Opera or another Chromium browser — or connect the local bridge.',
    );
  }
  try {
    return await window.showDirectoryPicker({ id: 'szr-workspace', mode: 'readwrite' });
  } catch (err: any) {
    if (err?.name === 'AbortError') return null;
    throw err;
  }
}

export async function ensurePermission(handle: FileSystemDirectoryHandle): Promise<boolean> {
  const anyHandle = handle as any;
  try {
    const opts = { mode: 'readwrite' as const };
    if (typeof anyHandle.queryPermission === 'function') {
      const state = await anyHandle.queryPermission(opts);
      if (state === 'granted') return true;
      const asked = await anyHandle.requestPermission(opts);
      return asked === 'granted';
    }
    return true;
  } catch {
    return false;
  }
}
