import type { Checkpoint } from '../types';
import type { Workspace } from './workspace';
import { uid } from './vault';

/** Reads the current bytes of every path so they can be restored later. */
export async function captureCheckpoint(
  workspace: Workspace,
  label: string,
  paths: string[],
): Promise<Checkpoint> {
  const unique = [...new Set(paths.filter(Boolean))];
  const files: Checkpoint['files'] = [];

  for (const path of unique) {
    try {
      const before = await workspace.read(path);
      files.push({ path, before });
    } catch {
      files.push({ path, before: null });
    }
  }

  return { id: uid('cp'), label, at: Date.now(), files };
}

export async function restoreCheckpoint(workspace: Workspace, checkpoint: Checkpoint): Promise<string[]> {
  const restored: string[] = [];
  for (const file of checkpoint.files) {
    if (file.before === null) {
      try {
        await workspace.remove(file.path);
        restored.push(`removed ${file.path}`);
      } catch {
        /* already gone */
      }
    } else {
      await workspace.write(file.path, file.before);
      restored.push(`restored ${file.path}`);
    }
  }
  return restored;
}
