import { joinPath, SKIP_DIRS, type Workspace } from './workspace';

export async function buildFileIndex(workspace: Workspace, limit = 500): Promise<string[]> {
  const files: string[] = [];
  let frontier = [{ path: '/', depth: 0 }];
  let directoriesVisited = 0;
  while (frontier.length && files.length < limit && directoriesVisited < 350) {
    const batch = frontier.splice(0, 4);
    directoriesVisited += batch.length;
    const results = await Promise.all(batch.map(async (directory) => {
      try {
        return { directory, entries: await workspace.list(directory.path) };
      } catch {
        return { directory, entries: [] };
      }
    }));
    const next: typeof frontier = [];
    for (const { directory, entries } of results) {
      for (const entry of entries) {
        if (entry.type === 'dir') {
          if (directory.depth < 6 && !SKIP_DIRS.has(entry.name)) {
            next.push({ path: entry.path, depth: directory.depth + 1 });
          }
        } else {
          files.push(entry.path);
          if (files.length >= limit) break;
        }
      }
      if (files.length >= limit) break;
    }
    frontier = next;
  }
  return files;
}

const RULE_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'DESIGN.md',
  '.szrai/rules.md',
  '.cursorrules',
  '.github/copilot-instructions.md',
];

export async function loadProjectRules(workspace: Workspace, maxChars = 9000): Promise<string> {
  const chunks: string[] = [];
  let total = 0;

  const contents = await Promise.all(RULE_FILES.map(async (path) => {
    try {
      return await workspace.read(joinPath('/', path));
    } catch {
      return '';
    }
  }));
  for (let i = 0; i < RULE_FILES.length && total < maxChars; i++) {
    const content = contents[i];
    if (!content.trim()) continue;
    const clipped = content.slice(0, maxChars - total);
    chunks.push(`### ${RULE_FILES[i]}\n${clipped}`);
    total += clipped.length;
  }

  return chunks.join('\n\n');
}
