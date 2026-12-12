import type { FileChange, Session, Take, TakeMilestone, TakeProject, TakeSummary } from '../types';
import type { DirEntry, Workspace } from './workspace';
import { idbDelStrict, idbGetStrict, idbHas, idbSetStrict } from './idb';
import { basename, dirname } from './workspace';

const indexKey = 'take-index:all';
const takeKey = (takeId: string) => `take:${takeId}`;

function isSession(value: unknown): value is Session {
  if (!value || typeof value !== 'object') return false;
  const session = value as Session;
  return typeof session.id === 'string' && typeof session.title === 'string' && Array.isArray(session.messages);
}

function isFileChange(value: unknown): value is FileChange {
  if (!value || typeof value !== 'object') return false;
  const milestone = value as FileChange;
  return (
    typeof milestone.id === 'string' &&
    typeof milestone.sessionId === 'string' &&
    typeof milestone.path === 'string' &&
    typeof milestone.at === 'number' &&
    typeof milestone.tool === 'string' &&
    (milestone.before === null || typeof milestone.before === 'string') &&
    (milestone.after === null || typeof milestone.after === 'string') &&
    typeof milestone.added === 'number' &&
    typeof milestone.removed === 'number'
  );
}

function isMilestone(value: unknown): value is TakeMilestone {
  return isFileChange(value) &&
    typeof (value as TakeMilestone).projectId === 'string' &&
    typeof (value as TakeMilestone).projectName === 'string' &&
    typeof (value as TakeMilestone).sessionTitle === 'string';
}

function isTakeProject(value: unknown): value is TakeProject {
  if (!value || typeof value !== 'object') return false;
  const project = value as TakeProject;
  return (
    typeof project.id === 'string' &&
    typeof project.name === 'string' &&
    (project.kind === 'browser' || project.kind === 'bridge') &&
    typeof project.createdAt === 'number'
  );
}

/** Never persist a bridge token inside a portable take file. */
function sanitizeProject(value: TakeProject): TakeProject {
  const { bridgeToken: _bridgeToken, ...safe } = value as TakeProject & { bridgeToken?: string };
  return safe;
}

function normalizeTake(value: unknown): Take | null {
  if (!value || typeof value !== 'object') return null;
  const parsed = value as Record<string, unknown>;
  if (
    parsed.format !== 'szrai-take' ||
    typeof parsed.id !== 'string' ||
    typeof parsed.name !== 'string' ||
    typeof parsed.createdAt !== 'number'
  ) return null;

  // Version 3: app-level take — sessions, opened projects and milestones at top level.
  if (parsed.version === 3 && Array.isArray(parsed.milestones)) {
    const sessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
    const milestones = parsed.milestones as unknown[];
    if (!sessions.every(isSession) || !milestones.every(isMilestone)) return null;
    const projects = Array.isArray(parsed.projects)
      ? (parsed.projects as unknown[]).filter(isTakeProject).map(sanitizeProject)
      : [];
    const validMilestones = milestones as TakeMilestone[];
    return {
      format: 'szrai-take',
      version: 3,
      id: parsed.id,
      name: parsed.name,
      createdAt: parsed.createdAt,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : parsed.createdAt,
      sessions: sessions as Session[],
      projects,
      milestones: validMilestones,
      projectIds: [...new Set([
        ...(Array.isArray(parsed.projectIds) ? (parsed.projectIds as string[]) : []),
        ...projects.map((p) => p.id),
        ...validMilestones.map((m) => m.projectId),
      ].filter(Boolean))],
      projectNames: [...new Set([
        ...(Array.isArray(parsed.projectNames) ? (parsed.projectNames as string[]) : []),
        ...projects.map((p) => p.name),
        ...validMilestones.map((m) => m.projectName),
      ].filter(Boolean))],
    };
  }

  // Version 2: legacy per-project take — migrate to app-level.
  if (parsed.version === 2 && Array.isArray(parsed.projects)) {
    const projects = parsed.projects as unknown[];
    const allSessions: Session[] = [];
    const allMilestones: TakeMilestone[] = [];
    const allProjects: TakeProject[] = [];
    const projectIds: string[] = [];
    const projectNames: string[] = [];
    for (const project of projects) {
      if (!project || typeof project !== 'object') continue;
      const p = project as Record<string, unknown>;
      if (typeof p.projectId === 'string') projectIds.push(p.projectId);
      if (typeof p.projectName === 'string') projectNames.push(p.projectName);
      if (
        typeof p.projectId === 'string' &&
        typeof p.projectName === 'string' &&
        (p.kind === 'browser' || p.kind === 'bridge' || p.kind === undefined)
      ) {
        allProjects.push({
          id: p.projectId,
          name: p.projectName,
          kind: p.kind === 'bridge' ? 'bridge' : 'browser',
          createdAt: typeof p.createdAt === 'number' ? p.createdAt : parsed.createdAt as number,
        });
      }
      if (Array.isArray(p.sessions)) {
        for (const s of p.sessions) if (isSession(s)) allSessions.push(s);
      }
      if (Array.isArray(p.milestones)) {
        for (const m of p.milestones) if (isMilestone(m)) allMilestones.push(m);
      }
    }
    return {
      format: 'szrai-take',
      version: 3,
      id: parsed.id,
      name: parsed.name,
      createdAt: parsed.createdAt,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : parsed.createdAt,
      sessions: allSessions,
      projects: allProjects,
      milestones: allMilestones,
      projectIds: [...new Set([...projectIds, ...allProjects.map((p) => p.id), ...allMilestones.map((m) => m.projectId)])],
      projectNames: [...new Set([...projectNames, ...allProjects.map((p) => p.name), ...allMilestones.map((m) => m.projectName)])],
    };
  }

  // Version 1: single-project take — migrate to app-level.
  if (
    parsed.version === 1 &&
    typeof parsed.projectId === 'string' &&
    typeof parsed.projectName === 'string' &&
    Array.isArray(parsed.sessions) &&
    parsed.sessions.every(isSession) &&
    Array.isArray(parsed.milestones)
  ) {
    const milestones = parsed.milestones as unknown[];
    const validMilestones = milestones.filter(
      (m) => isFileChange(m) && typeof (m as TakeMilestone).sessionTitle === 'string',
    ) as TakeMilestone[];
    for (const m of validMilestones) {
      m.projectId = parsed.projectId;
      m.projectName = parsed.projectName;
    }
    return {
      format: 'szrai-take',
      version: 3,
      id: parsed.id,
      name: parsed.name,
      createdAt: parsed.createdAt,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : parsed.createdAt,
      sessions: parsed.sessions as Session[],
      projects: [{
        id: parsed.projectId,
        name: parsed.projectName,
        kind: 'browser',
        createdAt: parsed.createdAt,
      }],
      milestones: validMilestones,
      projectIds: [parsed.projectId],
      projectNames: [parsed.projectName],
    };
  }

  return null;
}

function summarize(take: Take): TakeSummary {
  return {
    id: take.id,
    name: take.name,
    createdAt: take.createdAt,
    updatedAt: take.updatedAt ?? take.createdAt,
    projectIds: take.projectIds,
    projectNames: take.projectNames,
    sessionCount: take.sessions.length,
    milestoneCount: take.milestones.length,
  };
}

async function readSummaryIndex(): Promise<TakeSummary[]> {
  const saved = await idbGetStrict<TakeSummary[]>(indexKey);
  return Array.isArray(saved) ? saved : [];
}

/** Load all app-level takes (not per-project). Self-heals stale index entries. */
export async function loadTakeSummaries(): Promise<TakeSummary[]> {
  const saved = await readSummaryIndex();
  if (!saved.length) return saved;
  const alive: TakeSummary[] = [];
  let dropped = 0;
  for (const item of saved) {
    try {
      // Key-only existence check; never clone whole take payloads just to verify them.
      if (await idbHas(takeKey(item.id))) alive.push(item);
      else dropped += 1;
    } catch {
      alive.push(item); // storage error — keep the entry rather than lose it
    }
  }
  if (dropped > 0) {
    try {
      await idbSetStrict(indexKey, alive);
    } catch {
      /* best effort */
    }
  }
  return alive;
}

/** Delete a take and remove it from the summary index. Returns the fresh index. */
export async function deleteTakeData(takeId: string): Promise<TakeSummary[]> {
  const summaries = await readSummaryIndex();
  await idbDelStrict(takeKey(takeId));
  const next = summaries.filter((item) => item.id !== takeId);
  await idbSetStrict(indexKey, next);
  return next;
}

export async function loadTake(takeId: string): Promise<Take> {
  const saved = await idbGetStrict<unknown>(takeKey(takeId));
  const take = normalizeTake(saved);
  if (!take) throw new Error('This take is missing or has an unsupported format.');
  return take;
}

export function saveTake(take: Take): Promise<TakeSummary[]> {
  const pending = saveTakeInOrder(take);
  return pending;
}

async function saveTakeInOrder(incoming: Take): Promise<TakeSummary[]> {
  const key = takeKey(incoming.id);
  const previous = await idbGetStrict<unknown>(key);
  const existing = normalizeTake(previous);
  const take = existing && (existing.updatedAt ?? existing.createdAt) > (incoming.updatedAt ?? incoming.createdAt)
    ? existing
    : incoming;
  const summaries = await readSummaryIndex();
  const next = [summarize(take), ...summaries.filter((item) => item.id !== take.id)]
    .sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));

  await idbSetStrict(key, take);
  try {
    await idbSetStrict(indexKey, next);
    return next;
  } catch (error) {
    if (previous === undefined) await idbDelStrict(key);
    else await idbSetStrict(key, previous);
    throw error;
  }
}

const LEGACY_MILESTONE_FILE = '/milestones/milestones.json';
const MILESTONE_FORMAT = 'szrai-milestones';

/** Milestones live in one file per project, never in a shared global file. */
export function milestoneFile(projectId: string): string {
  const safe = projectId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
  return `/milestones/${safe}.json`;
}

function withProject(changes: FileChange[], projectId: string, projectName: string): FileChange[] {
  return changes.map((change) => ({ ...change, projectId, projectName }));
}

function parseMilestoneFile(content: string, projectId: string, projectName: string): FileChange[] {
  const parsed = JSON.parse(content) as {
    format?: unknown;
    version?: unknown;
    projectId?: unknown;
    milestones?: unknown;
  };
  if (
    parsed.format !== MILESTONE_FORMAT ||
    (parsed.version !== 1 && parsed.version !== 2) ||
    !Array.isArray(parsed.milestones) ||
    !parsed.milestones.every(isFileChange)
  ) {
    throw new Error('Unsupported project milestone file format.');
  }
  // A v2 file belongs to exactly one project. Never leak it into another project.
  if (parsed.version === 2 && typeof parsed.projectId === 'string' && parsed.projectId !== projectId) return [];
  return withProject(parsed.milestones as FileChange[], projectId, projectName);
}

/**
 * Read this project's milestones. A legacy global milestones.json is moved into
 * the current project's file once, so it can never be adopted by every project.
 */
export async function readProjectMilestones(
  workspace: Workspace | null,
  projectId: string,
  projectName = '',
): Promise<FileChange[]> {
  if (!workspace) return [];
  const root = await workspace.list('/');
  if (!root.some((entry: DirEntry) => entry.type === 'dir' && entry.name === 'milestones')) return [];

  let content: string | null = null;
  try {
    content = await workspace.read(milestoneFile(projectId));
  } catch {
    /* no per-project file yet */
  }
  if (content !== null) return parseMilestoneFile(content, projectId, projectName);

  let legacy: string | null = null;
  try {
    legacy = await workspace.read(LEGACY_MILESTONE_FILE);
  } catch {
    return [];
  }
  if (legacy === null) return [];
  const changes = parseMilestoneFile(legacy, projectId, projectName);
  await writeProjectMilestones(workspace, projectId, changes, projectName);
  try {
    await workspace.remove(LEGACY_MILESTONE_FILE);
  } catch {
    /* best effort: the per-project file now exists, so it will be used from here on */
  }
  return changes;
}

export async function writeProjectMilestones(
  workspace: Workspace | null,
  projectId: string,
  milestones: FileChange[],
  projectName = '',
): Promise<void> {
  if (!workspace || !projectId) return;
  const root = await workspace.list('/');
  const hasFolder = root.some((entry: DirEntry) => entry.type === 'dir' && entry.name === 'milestones');
  if (!hasFolder && !milestones.length) return;
  await workspace.mkdir('/milestones');
  await workspace.write(milestoneFile(projectId), JSON.stringify({
    format: MILESTONE_FORMAT,
    version: 2,
    projectId,
    projectName,
    milestones: withProject(milestones, projectId, projectName),
  }, null, 2));
}

export async function clearAllTakeData(): Promise<void> {
  const summaries = await readSummaryIndex();
  await Promise.all([
    idbDelStrict(indexKey),
    ...summaries.map((summary) => idbDelStrict(takeKey(summary.id))),
  ]);
}

export function downloadTake(take: Take): void {
  const slug = take.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'take';
  const stamp = new Date(take.createdAt).toISOString().replace(/[:.]/g, '-');
  const blob = new Blob([JSON.stringify(take, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `szrai-${slug}-${stamp}.take.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function restoreTakeCode(
  workspace: Workspace,
  take: Take,
): Promise<{ restored: number; restoredPaths: string[]; failed: string[] }> {
  const latestByPath = new Map<string, TakeMilestone>();
  for (const milestone of [...take.milestones].sort((a, b) => a.at - b.at)) {
    latestByPath.set(milestone.path, milestone);
  }

  let restored = 0;
  const restoredPaths: string[] = [];
  const failed: string[] = [];
  for (const milestone of latestByPath.values()) {
    try {
      if (milestone.after === null) {
        try {
          await workspace.remove(milestone.path);
        } catch (error) {
          const entries = await workspace.list(dirname(milestone.path));
          if (entries.some((entry) => entry.name === basename(milestone.path))) throw error;
        }
      } else {
        await workspace.write(milestone.path, milestone.after);
      }
      restored += 1;
      restoredPaths.push(milestone.path);
    } catch (error) {
      failed.push(`${milestone.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { restored, restoredPaths, failed };
}
