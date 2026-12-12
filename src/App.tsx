import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type {
  AppSettings,
  ApprovalRequest,
  ChatMessage,
  Checkpoint,
  Connection,
  FileChange,
  GeneratedMediaRef,
  LearningState,
  ProbeReport,
  Session,
  Take,
  TakeMilestone,
  TakeProject,
  TakeSummary,
  WorkspaceProject,
} from './types';
import { Chat } from './components/Chat';
import { Composer } from './components/Composer';
import { CollaborationPanel } from './components/CollaborationPanel';
import { DiffView, diffLines } from './components/DiffView';
import { hasVisibleChange } from './lib/textDiff';
import { FilesPanel } from './components/FilesPanel';
import { HistoryPanel } from './components/HistoryPanel';
import { LearningPanel } from './components/LearningPanel';
import { SeezrrPanel } from './components/SeezrrPanel';
import { Icon, Logo } from './components/Icon';
import { MeshPanel } from './components/MeshPanel';
import { Palette, type PaletteCommand } from './components/Palette';
import { ResizeHandle } from './components/ResizeHandle';
import { DeployModal } from './components/DeployModal';
import { SettingsModal } from './components/SettingsModal';
import { Stage, type EditorFileState, type PreviewState, type StageTab } from './components/Stage';
import { TakesPopup } from './components/TakesPopup';
import { TopBar } from './components/TopBar';
import { Spinner } from './components/ui';
import {
  estimateTokens,
  runAgent,
  summarizeConversation,
  type AgentProgress,
} from './lib/agent';
import { fetchConnectionModels, probeConnection } from './lib/api/probe';
import { captureCheckpoint, restoreCheckpoint } from './lib/checkpoints';
import { buildFileIndex, loadProjectRules } from './lib/fileIndex';
import { idbDel, idbGet, idbGetStrict, idbSet, idbSetStrict } from './lib/idb';
import {
  clearAllTakeData,
  deleteTakeData,
  downloadTake,
  loadTake,
  loadTakeSummaries,
  readProjectMilestones,
  restoreTakeCode,
  saveTake as persistTake,
  writeProjectMilestones,
} from './lib/takes';
import { loadGeneratedMedia } from './lib/generatedMediaStore';
import {
  addRule,
  clearLearningState,
  composeLearnedRules,
  detectLearningCandidate,
  emptyLearningState,
  loadLearningState,
  removeRule,
  saveLearningState,
  type AddRuleInput,
} from './lib/learning';
import {
  collectPreviewFiles,
  previewSupported,
  previewText,
  previewUrl,
  pushPreviewFiles,
  registerPreviewWorker,
} from './lib/preview';
import {
  clearSessionStorage,
  DEFAULT_SYSTEM_PROMPT,
  loadSessions,
  loadSettings,
  loadActiveProjectId,
  loadActiveSeezrrSessionId,
  loadSeezrrSessions,
  newSession,
  loadProjects,
  resetAllStorage,
  saveProjects,
  saveActiveProjectId,
  saveActiveSeezrrSessionId,
  saveSeezrrSessions,
  saveSessions,
  saveSettings,
} from './lib/storage';
import { activeConnection, configFor, hasKey, isUsable, newConnection, uid } from './lib/vault';
import { buildChain } from './lib/router';
import { streamChat } from './lib/api/client';
import { stripThoughtMarkup } from './lib/reasoning';
import { generateMedia } from './lib/media';
import { fetchWebPage, searchWeb } from './lib/webtools';
import { storeAttachment } from './lib/attachmentStore';
import {
  BridgeWorkspace,
  BrowserWorkspace,
  ScopedWorkspace,
  ensurePermission,
  normalizePath,
  pickDirectory,
  type Workspace,
} from './lib/workspace';

function loadPanelWidth(key: string, fallback: number): number {
  const saved = Number(localStorage.getItem(key));
  return Number.isFinite(saved) && saved >= 220 ? saved : fallback;
}

interface Toast {
  id: string;
  text: string;
  tone: 'info' | 'ok' | 'error';
}

function uniqueProjectPreviews(projects: WorkspaceProject[], settings: AppSettings): WorkspaceProject[] {
  const usedPorts = new Map<string, Set<number>>();
  return projects.map((project) => {
    const bridgeKey = (project.bridgeUrl || settings.bridgeUrl).trim().replace(/\/+$/, '').toLowerCase();
    const ports = usedPorts.get(bridgeKey) ?? new Set<number>();
    let port =
      Number.isInteger(project.devPort) && project.devPort! >= 1 && project.devPort! <= 65535
        ? project.devPort!
        : settings.devPort || 5174;
    while (ports.has(port) && port < 65535) port += 1;
    ports.add(port);
    usedPorts.set(bridgeKey, ports);

    const currentUrl = project.devUrl || settings.devUrl || `http://localhost:${port}`;
    let devUrl = currentUrl;
    if (port !== project.devPort) {
      try {
        const parsed = new URL(currentUrl);
        parsed.port = String(port);
        devUrl = parsed.toString().replace(/\/$/, '');
      } catch {
        devUrl = `http://localhost:${port}`;
      }
    }
    return project.devPort === port && project.devUrl === devUrl
      ? project
      : { ...project, devPort: port, devUrl };
  });
}

interface RunningProgress extends AgentProgress {
  startedAt: number;
}

interface QueuedPrompt {
  id: string;
  sessionId: string;
  text: string;
  attachments: string[];
  files?: File[];
}

const RAIL_ITEMS: { id: 'files' | 'mesh' | 'history' | 'seezrr' | 'learning' | 'collaboration'; icon: string; label: string }[] = [
  { id: 'files', icon: 'folder', label: 'Workspace' },
  { id: 'mesh', icon: 'mesh', label: 'Provider mesh' },
  { id: 'history', icon: 'history', label: 'Threads' },
  { id: 'seezrr', icon: 'brain', label: 'seezrr' },
  { id: 'collaboration', icon: 'git', label: 'Collaborate' },
  { id: 'learning', icon: 'sparkles', label: 'Learning' },
];

export default function App() {
  const [boot] = useState(() => {
    const settings = loadSettings();
    const projects = uniqueProjectPreviews(loadProjects(), settings);
    return {
      settings,
      sessions: loadSessions().map((session) => ({
        ...session,
        projectId: session.projectId || projects[0]?.id,
      })),
      seezrrSessions: loadSeezrrSessions(),
      activeSeezrrSessionId: loadActiveSeezrrSessionId(),
      projects,
    };
  });
  const [settings, setSettings] = useState<AppSettings>(boot.settings);
  const [sessions, setSessions] = useState<Session[]>(boot.sessions);
  const [seezrrSessions, setSeezrrSessions] = useState<Session[]>(boot.seezrrSessions);
  const [activeSeezrrSessionId, setActiveSeezrrSessionId] = useState(
    boot.activeSeezrrSessionId ?? boot.seezrrSessions[0]?.id ?? '',
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(boot.sessions[0]?.id ?? '');
  const [projects, setProjects] = useState<WorkspaceProject[]>(boot.projects);
  const [activeProjectId, setActiveProjectId] = useState<string>(() =>
    loadActiveProjectId(boot.projects[0]?.id ?? ''),
  );
  const activeProjectIdRef = useRef(activeProjectId);
  activeProjectIdRef.current = activeProjectId;

  const [rail, setRail] = useState<'files' | 'mesh' | 'history' | 'seezrr' | 'learning' | 'collaboration' | null>('files');
  const [stageOpen, setStageOpen] = useState(true);
  const [stageTab, setStageTab] = useState<StageTab>('preview');
  const [sideWidth, setSideWidth] = useState(() => loadPanelWidth('szrai.layout.side-width', 292));
  const [stageWidth, setStageWidth] = useState(() => loadPanelWidth('szrai.layout.stage-width.v2', 720));
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);

  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [wsState, setWsState] = useState<'idle' | 'connecting' | 'ready'>('idle');
  const [wsError, setWsError] = useState<string | null>(null);
  const [permissionNeeded, setPermissionNeeded] = useState(false);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [treeToken, setTreeToken] = useState(0);
  const [fileIndex, setFileIndex] = useState<string[]>([]);
  const [rules, setRules] = useState('');
  const [learning, setLearning] = useState<LearningState>(() => emptyLearningState());
  const learningRef = useRef(learning);
  learningRef.current = learning;
  const [learnSeed, setLearnSeed] = useState<{ text: string; nonce: number } | null>(null);
  const [learningSuggestion, setLearningSuggestion] = useState<string | null>(null);
  const [projectRoots, setProjectRoots] = useState<{ path: string; label: string; marker?: string }[]>([]);

  const [editor, setEditor] = useState<EditorFileState>({
    path: null,
    content: '',
    savedContent: '',
    dirty: false,
    loading: false,
    saving: false,
  });
  const editorRef = useRef(editor);
  editorRef.current = editor;

  const [preview, setPreview] = useState<PreviewState>({
    mode: boot.settings.previewMode,
    syncing: false,
    count: 0,
    bytes: 0,
    nonce: 0,
    devUrl: boot.settings.devUrl,
    devRunning: false,
    devBusy: false,
    devLogs: [],
    runPhase: 'idle',
    runMessage: null,
    needsDevServer: false,
    suggestedDevCommand: null,
    suggestedInstallCommand: null,
    canAutoRun: false,
  });

  const [mode, setMode] = useState<'build' | 'plan'>('build');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<RunningProgress | null>(null);
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPrompt[]>([]);
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [showCheckpoints, setShowCheckpoints] = useState(false);
  const [deployModal, setDeployModal] = useState<{ open: boolean; provider: 'github-pages' | 'cloudflare-pages' }>({ open: false, provider: 'cloudflare-pages' });
  const [deploySuggest, setDeploySuggest] = useState(false);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [changesProjectId, setChangesProjectId] = useState<string | null>(null);
  const [takes, setTakes] = useState<TakeSummary[]>([]);
  const [takeBusy, setTakeBusy] = useState(false);
  const [takesOpen, setTakesOpen] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [reports, setReports] = useState<Record<string, ProbeReport>>({});
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [activeProviderIds, setActiveProviderIds] = useState<string[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const mutatingInRunRef = useRef(false);
  const approvalResolver = useRef<((value: boolean) => void) | null>(null);
  const previewTimer = useRef<number | null>(null);
  const queueDrainRef = useRef(false);
  const runActiveRef = useRef(false);
  const openFileRequestRef = useRef(0);
  /** Per-tool-call snapshot taken right before a mutation. */
  const beforeRef = useRef<Map<string, string | null>>(new Map());
  /** First-seen "before" per file in a thread, so repeated edits collapse into one diff. */
  const sessionBeforeRef = useRef<Map<string, string | null>>(new Map());
  const autoTakeIdentityRef = useRef<{ id: string; createdAt: number; name: string } | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const autoSavePendingRef = useRef(false);
  const autoSaveTakeRef = useRef<((additionalChanges?: FileChange[]) => Promise<void>) | null>(null);
  const autoSaveQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    localStorage.setItem('szrai.layout.side-width', String(Math.round(sideWidth)));
  }, [sideWidth]);
  useEffect(() => {
    localStorage.setItem('szrai.layout.stage-width.v2', String(Math.round(stageWidth)));
  }, [stageWidth]);
  const compactLayout = viewportWidth <= 1180;
  const overlaySidebar = viewportWidth <= 860;
  const railWidth = viewportWidth <= 620 ? 54 : 66;
  const sideMax = overlaySidebar
    ? Math.max(220, Math.min(440, viewportWidth - railWidth - 40))
    : compactLayout
      ? Math.max(220, Math.min(440, viewportWidth - 66 - 360 - 10))
      : Math.max(220, Math.min(440, viewportWidth - 66 - (stageOpen ? 330 : 0) - 360 - 10));
  const stageMax = compactLayout
    ? Math.max(320, Math.min(800, Math.floor(viewportWidth * 0.92)))
    : Math.max(320, Math.min(1100, viewportWidth - 66 - (rail ? sideWidth + 10 : 0) - 360 - 10));

  useEffect(() => {
    setSideWidth((width) => Math.min(width, sideMax));
    setStageWidth((width) => Math.min(width, stageMax));
  }, [sideMax, stageMax]);

  const session = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId],
  );
  const seezrrSession = useMemo(
    () => seezrrSessions.find((item) => item.id === activeSeezrrSessionId) ?? seezrrSessions[0],
    [seezrrSessions, activeSeezrrSessionId],
  );
  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId),
    [projects, activeProjectId],
  );
  const projectSessions = useMemo(
    () => sessions.filter((s) => s.projectId === activeProjectId || !s.projectId),
    [sessions, activeProjectId],
  );
  const projectLoadRef = useRef(0);
  const baseWorkspaceRef = useRef<Workspace | null>(null);
  const prevWorkdirRef = useRef<string | null>(null);
  const autoRunKeyRef = useRef<string>('');
  const messages = session?.messages ?? [];
  const active = activeConnection(settings);
  const contextTokens =
    estimateTokens(messages) + Math.round(settings.systemPrompt.length / 3.8);

  /* ------------------------------------------------------------ plumbing */

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = uid('toast');
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), tone === 'error' ? 8000 : 4000);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setChangesProjectId(null);
    setChanges([]);
    beforeRef.current.clear();
    sessionBeforeRef.current.clear();
    if (!activeProjectId) return () => { cancelled = true; };

    void (async () => {
      const saved = await idbGetStrict<FileChange[]>(`file-changes:${activeProjectId}`);
      let loaded = Array.isArray(saved) ? saved : [];
      if (workspace) {
        try {
          const diskChanges = await readProjectMilestones(workspace, activeProjectId, activeProject?.name || workspace.label);
          const byKey = new Map<string, FileChange>();
          for (const change of [...loaded, ...diskChanges]) {
            const key = `${change.sessionId}:${change.path}`;
            const current = byKey.get(key);
            if (!current || current.at <= change.at) byKey.set(key, change);
          }
          loaded = [...byKey.values()];
        } catch (error) {
          if (!cancelled) {
            toast(`Could not load project milestone files: ${error instanceof Error ? error.message : String(error)}`, 'error');
          }
        }
      }
      if (cancelled) return;
      setChanges(loaded);
      for (const change of loaded) {
        sessionBeforeRef.current.set(`${change.sessionId}:${change.path}`, change.before);
      }
      setChangesProjectId(activeProjectId);
    })().catch((error) => {
      if (!cancelled) toast(`Could not load saved code milestones: ${error instanceof Error ? error.message : String(error)}`, 'error');
    });

    return () => { cancelled = true; };
  }, [activeProjectId, toast, workspace]);

  useEffect(() => {
    let cancelled = false;
    void loadTakeSummaries()
      .then((saved) => {
        if (!cancelled) setTakes(saved);
      })
      .catch((error) => {
        if (!cancelled) toast(`Could not load saved takes: ${error instanceof Error ? error.message : String(error)}`, 'error');
      });
    return () => { cancelled = true; };
  }, [toast]);

  const updateMessagesFor = useCallback(
    (sessionId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const nextMessages = updater(s.messages);
          const firstUser = nextMessages.find((m) => m.role === 'user');
          const title =
            s.title === 'New thread' && firstUser
              ? firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 46) || 'New thread'
              : s.title;
          return { ...s, messages: nextMessages, title, updatedAt: Date.now() };
        }),
      );
    },
    [],
  );

  const updateMessages = useCallback(
    (updater: (prev: ChatMessage[]) => ChatMessage[]) => updateMessagesFor(activeSessionId, updater),
    [activeSessionId, updateMessagesFor],
  );

  const updateSeezrrMessages = useCallback(
    (sessionId: string, updater: (previous: ChatMessage[]) => ChatMessage[]) => {
      setSeezrrSessions((previous) =>
        previous.map((item) => {
          if (item.id !== sessionId) return item;
          const nextMessages = updater(item.messages);
          const firstUser = nextMessages.find((message) => message.role === 'user');
          const title =
            item.title === 'New seezrr chat' && firstUser
              ? firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 46) || 'New seezrr chat'
              : item.title;
          return { ...item, messages: nextMessages, title, updatedAt: Date.now() };
        }),
      );
    },
    [],
  );

  const newSeezrrChat = useCallback(() => {
    const created = newSession('New seezrr chat');
    setSeezrrSessions((previous) => [created, ...previous].slice(0, 30));
    setActiveSeezrrSessionId(created.id);
  }, []);

  useEffect(() => {
    if (seezrrSessions.some((item) => item.id === activeSeezrrSessionId)) return;
    setActiveSeezrrSessionId(seezrrSessions[0]?.id ?? '');
  }, [seezrrSessions, activeSeezrrSessionId]);

  const patchSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const patchProject = useCallback((id: string, patch: Partial<WorkspaceProject>) => {
    setProjects((prev) => prev.map((project) => project.id === id ? { ...project, ...patch } : project));
  }, []);

  const updateConnection = useCallback((id: string, patch: Partial<Connection>) => {
    setSettings((prev) => ({
      ...prev,
      connections: prev.connections.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  }, []);

  const setProviderInUse = useCallback((id: string, inUse: boolean) => {
    setActiveProviderIds((previous) =>
      inUse
        ? previous.includes(id) ? previous : [...previous, id]
        : previous.filter((providerId) => providerId !== id),
    );
  }, []);

  /* ------------------------------------------------------------- preview */

  const syncPreview = useCallback(async () => {
    if (!workspace) {
      setPreview((p) => ({ ...p, syncing: false, count: 0, bytes: 0, error: null, notice: null }));
      return;
    }
    const projectId = activeProjectId;
    if (!projectId) return;
    setPreview((p) => ({ ...p, syncing: true, error: null }));
    try {
      let rootEntries: Awaited<ReturnType<Workspace['list']>> = [];
      try {
        rootEntries = await workspace.list('/');
      } catch {
        rootEntries = [];
      }
      const rootIndex = rootEntries.find((entry) => entry.type === 'file' && /^index\.html?$/i.test(entry.name));
      let rootIndexHtml = '';
      if (rootIndex) {
        try {
          rootIndexHtml = await workspace.read(rootIndex.path);
        } catch {
          rootIndexHtml = '';
        }
      }
      let snapshotRootLabel = '';
      const rootLooksLikeSourceApp = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'][^"']*\/?src\//i.test(rootIndexHtml)
        || /\/@vite\/client/.test(rootIndexHtml);
      let snapshot: Awaited<ReturnType<typeof collectPreviewFiles>> | null = null;
      const shouldTryBuildOutput = !rootIndexHtml || rootLooksLikeSourceApp;
      if (shouldTryBuildOutput) {
        const rootDirectories = new Set(rootEntries.filter((entry) => entry.type === 'dir').map((entry) => entry.name));
        const candidates = ['dist', 'build', 'out', '.output/public', 'public', 'docs', 'site', '_site', 'storybook-static', 'www'];
        for (const dir of candidates) {
          if (!rootDirectories.has(dir.split('/')[0])) continue;
          try {
            const entries = await workspace.list(`/${dir}`);
            const hasIndex = entries.some((e) => e.type === 'file' && /^index\.html?$/i.test(e.name));
            if (!hasIndex) continue;
            const built = await collectPreviewFiles(new ScopedWorkspace(workspace, `/${dir}`));
            const builtIndex = previewText(built.files, '/index.html') ?? previewText(built.files, '/index.htm');
            if (builtIndex && built.count > 0) {
              const preferBuilt = !rootIndexHtml || rootLooksLikeSourceApp || !['public', 'docs', 'site', '_site'].includes(dir);
              if (preferBuilt) {
                snapshot = built;
                snapshotRootLabel = `/${dir}`;
                break;
              }
            }
          } catch { /* ignore candidate */ }
        }
      }
      if (!snapshot) snapshot = await collectPreviewFiles(workspace);

      const pushed = await pushPreviewFiles(projectId, snapshot.files);
      const entryHtml = previewText(snapshot.files, '/index.html') ?? previewText(snapshot.files, '/index.htm') ?? '';
      const hasAnyHtml = Object.keys(snapshot.files).some((p) => /\.html?$/i.test(p));
      const hasIndex = Boolean(entryHtml || snapshot.files['/index.html'] || snapshot.files['/index.htm']);

      let packageJsonText = previewText(snapshot.files, '/package.json') ?? '';
      if (!packageJsonText) {
        try { packageJsonText = await workspace.read('/package.json'); } catch { packageJsonText = ''; }
      }
      let pkg = null;
      try { pkg = JSON.parse(packageJsonText || 'null'); } catch { pkg = null; }
      const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
      const scriptsObj = { ...(pkg?.scripts || {}) };
      const scriptText = Object.values(scriptsObj).join('\n');
      const hasAnyDep = (...names: string[]) => names.some((n) => Boolean(deps[n]));
      const scriptHas = (re: RegExp) => re.test(scriptText);

      let pm: 'npm' | 'pnpm' | 'yarn' | 'bun' = 'npm';
      let hasNodeModules = false;
      try {
        const rootEntries = await workspace.list('/');
        const names = new Set(rootEntries.map((e) => e.name));
        pm = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('bun.lockb') || names.has('bun.lock') ? 'bun' : 'npm';
        hasNodeModules = rootEntries.some((e) => e.type === 'dir' && e.name === 'node_modules');
      } catch { /* ignore */ }

      let devCommandSuggestion = '';
      if (pkg?.scripts) {
        if (pkg.scripts.dev) devCommandSuggestion = 'npm run dev';
        else if (pkg.scripts.start) devCommandSuggestion = 'npm start';
        else if (pkg.scripts.serve) devCommandSuggestion = 'npm run serve';
        else if (pkg.scripts.preview) devCommandSuggestion = 'npm run preview';
        if (pm !== 'npm' && devCommandSuggestion.startsWith('npm ')) {
          devCommandSuggestion = devCommandSuggestion.replace(/^npm run /, `${pm} `).replace(/^npm start/, `${pm} start`);
        }
      }
      const installCommandSuggestion = pkg ? (pm === 'yarn' ? 'yarn install' : pm === 'pnpm' ? 'pnpm install' : pm === 'bun' ? 'bun install' : 'npm install') : null;

      const isFrameworkProject =
        hasAnyDep('next', 'vite', 'react-scripts', '@craco/craco', '@angular/core', 'nuxt', 'nuxt3', '@sveltejs/kit', 'astro', 'remix', '@remix-run/dev', 'gatsby', 'vue', 'svelte', 'solid-js', 'preact') ||
        scriptHas(/\b(next|vite|react-scripts|ng serve|nuxt|svelte-kit|astro|remix|gatsby|webpack-dev-server)\b/);
      const sourceNeedsDevServer = Boolean((isFrameworkProject || rootLooksLikeSourceApp) && !(snapshotRootLabel && !rootLooksLikeSourceApp));
      const needsDevServer = Boolean(sourceNeedsDevServer || (pkg && devCommandSuggestion && !hasIndex && !snapshotRootLabel));
      const canAutoRun = Boolean(workspace.run && devCommandSuggestion);

      const suggest = devCommandSuggestion ? ` Suggested command: \`${devCommandSuggestion}\`.` : '';
      let devServerHint: string | null = null;
      if (hasAnyDep('next') || scriptHas(/\bnext\b/)) {
        devServerHint = `Next.js project detected. SZRAI can run the dev server for an accurate preview.${suggest}`;
      } else if (hasAnyDep('vite') || scriptHas(/\bvite\b/)) {
        const usesModuleSrc = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["'][^"']*\/?src\//i.test(entryHtml) || rootLooksLikeSourceApp;
        devServerHint = usesModuleSrc
          ? `Vite source project detected. SZRAI can run the dev server for a correct render.${suggest}`
          : (snapshotRootLabel ? `Vite project: previewing built output from ${snapshotRootLabel}.` : (devCommandSuggestion ? `Vite project detected. SZRAI can run it for live development.${suggest}` : null));
      } else if (hasAnyDep('react-scripts', '@craco/craco') || scriptHas(/\breact-scripts\b/)) {
        devServerHint = `Create React App project detected. SZRAI can run the dev server.${suggest}`;
      } else if (hasAnyDep('@angular/core') || scriptHas(/\bng serve\b/)) {
        devServerHint = `Angular project detected. SZRAI can run the dev server.${suggest}`;
      } else if (hasAnyDep('nuxt', 'nuxt3') || scriptHas(/\bnuxt\b/)) {
        devServerHint = `Nuxt project detected. SZRAI can run the dev server.${suggest}`;
      } else if (hasAnyDep('@sveltejs/kit') || scriptHas(/\bsvelte-kit\b/)) {
        devServerHint = `SvelteKit project detected. SZRAI can run the dev server.${suggest}`;
      } else if (hasAnyDep('astro') || scriptHas(/\bastro\b/)) {
        devServerHint = `Astro project detected. SZRAI can run the dev server or preview built output.${suggest}`;
      } else if (hasAnyDep('remix', '@remix-run/dev') || scriptHas(/\bremix\b/)) {
        devServerHint = `Remix project detected. SZRAI can run the dev server.${suggest}`;
      } else if (hasAnyDep('gatsby') || scriptHas(/\bgatsby\b/)) {
        devServerHint = `Gatsby project detected. SZRAI can run the dev server or preview built output.${suggest}`;
      } else if (needsDevServer && devCommandSuggestion) {
        devServerHint = `Runnable project detected. SZRAI can install dependencies and start it.${suggest}`;
      }

      let missingDepsNotice = '';
      if (pkg && devCommandSuggestion && !hasNodeModules) {
        missingDepsNotice = `Dependencies not installed (node_modules missing). SZRAI can run \`${installCommandSuggestion}\` automatically.`;
      }

      const fatalError = !pushed
        ? 'Preview worker did not load the workspace snapshot. Reload SZRAI and try again.'
        : !hasAnyHtml
          ? (devCommandSuggestion ? `No static preview entry found. SZRAI can run this project.${suggest}` : 'No HTML entry document was found in this workspace snapshot. Add an index.html, set a project root to a subfolder/app, or use dev-server preview.')
          : null;

      const noticeParts: string[] = [];
      if (!fatalError && snapshotRootLabel) noticeParts.push(`Previewing built/static output from ${snapshotRootLabel}.`);
      if (!fatalError && devServerHint) noticeParts.push(devServerHint);
      if (!fatalError && missingDepsNotice) noticeParts.push(missingDepsNotice);
      if (!fatalError && hasAnyHtml && !hasIndex) {
        noticeParts.push('No root /index.html found; snapshot will serve another HTML entry when available, but root preview may be limited.');
      }
      if (!fatalError && snapshot.skipped > 0) {
        noticeParts.push(`${snapshot.skipped} file${snapshot.skipped === 1 ? '' : 's'} skipped by preview limits or unsupported type.`);
      }
      const notice = noticeParts.length ? noticeParts.join(' ') : null;

      if (activeProjectIdRef.current === projectId) {
        setPreview((p) => {
          const staticPreviewReady = !fatalError && hasAnyHtml;
          const preferSnapshot = staticPreviewReady && !needsDevServer && !p.devRunning;
          return {
            ...p,
            syncing: false,
            count: snapshot.count,
            bytes: snapshot.bytes,
            at: Date.now(),
            nonce: p.nonce + 1,
            error: fatalError,
            notice,
            mode: preferSnapshot ? 'snapshot' : p.mode,
            needsDevServer,
            suggestedDevCommand: devCommandSuggestion || null,
            suggestedInstallCommand: installCommandSuggestion,
            canAutoRun,
            runPhase: p.runPhase && p.runPhase !== 'idle' && p.runPhase !== 'error' ? p.runPhase : (p.devRunning ? 'running' : 'idle'),
            runMessage: p.runPhase && p.runPhase !== 'idle' && p.runPhase !== 'error' ? p.runMessage : (p.devRunning ? p.runMessage : null),
          };
        });
      }

    } catch (err: any) {
      if (activeProjectIdRef.current === projectId) {
        setPreview((p) => ({ ...p, syncing: false, error: err?.message || String(err), notice: null }));
      }
    }
  }, [activeProjectId, workspace]);

  const schedulePreview = useCallback(() => {

    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      void syncPreview();
    }, 700);
  }, [syncPreview]);

  /* -------------------------------------------------------------- changes */

  /**
   * Records a file the agent just touched: the diff is against the first state
   * seen in this thread, so several edits to one file collapse into one review.
   */
  const recordChange = useCallback(
    async (path: string, tool: string, sessionId: string) => {
      if (!workspace || !path) return null;
      const key = `${sessionId}:${path}`;
      const callBefore = beforeRef.current.has(path) ? beforeRef.current.get(path) ?? null : null;
      beforeRef.current.delete(path);
      const before = sessionBeforeRef.current.has(key) ? sessionBeforeRef.current.get(key)! : callBefore;

      let after: string | null = null;
      try {
        after = await workspace.read(path);
      } catch {
        after = null;
      }

      const unchanged =
        before === null || after === null
          ? before === after
          : !hasVisibleChange(before, after);
      if (unchanged) {
        sessionBeforeRef.current.delete(key);
        setChanges((prev) => prev.filter((c) => !(c.sessionId === sessionId && c.path === path)));
        return null;
      }

      sessionBeforeRef.current.set(key, before ?? null);

      const rows = diffLines(before ?? '', after ?? '');
      let added = 0;
      let removed = 0;
      for (const row of rows) {
        if (row.type === 'add') added += 1;
        else if (row.type === 'del') removed += 1;
      }

      const entry: FileChange = {
        id: uid('chg'),
        sessionId,
        path,
        before,
        after,
        tool,
        at: Date.now(),
        added,
        removed,
      };
      setChanges((prev) =>
        [entry, ...prev.filter((c) => !(c.sessionId === sessionId && c.path === path))].slice(0, 120),
      );
      return entry;
    },
    [workspace],
  );

  const refreshAfterCollaborationMerge = useCallback(async (
    paths: string[],
    mergedFiles: { path: string; before: string | null; after: string | null }[],
  ) => {
    if (workspace && mergedFiles.length) {
      const applicable: Array<{ path: string; before: string | null; after: string | null }> = [];
      const conflicts: string[] = [];
      for (const file of mergedFiles) {
        let current: string | null;
        try {
          current = await workspace.read(file.path);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/file not found|enoent|no such file/i.test(message)) current = null;
          else {
            toast(`Could not check ${file.path} before applying the merged change: ${message}`, 'error');
            return;
          }
        }
        if (current === file.after) continue;
        if (current !== file.before) conflicts.push(file.path);
        else applicable.push({ ...file, before: current });
      }
      if (conflicts.length) {
        toast(`Host merged the proposal, but local files differ and were left untouched: ${conflicts.join(', ')}`, 'error');
        return;
      }
      if (applicable.length) {
        const checkpoint = await captureCheckpoint(
          workspace,
          'Collaborative merge',
          applicable.map((file) => file.path),
        );
        setCheckpoints((previous) => [checkpoint, ...previous].slice(0, 40));
        try {
          for (const file of applicable) {
            if (file.after === null) await workspace.remove(file.path);
            else await workspace.write(file.path, file.after);
          }
          for (const file of applicable) {
            beforeRef.current.set(file.path, file.before);
            await recordChange(file.path, 'collaboration_merge', activeSessionId);
          }
        } catch (error) {
          let rollbackError = '';
          try {
            await restoreCheckpoint(workspace, checkpoint);
          } catch (reason) {
            rollbackError = reason instanceof Error ? reason.message : String(reason);
          }
          for (const file of applicable) beforeRef.current.delete(file.path);
          toast(
            `Could not apply the merged files locally: ${error instanceof Error ? error.message : String(error)}${rollbackError ? ` Rollback also failed: ${rollbackError}` : ''}`,
            'error',
          );
          return;
        }
      }
    } else if (!workspace && mergedFiles.length) {
      toast('The proposal merged on the host. Link the project workspace here to receive the files.', 'info');
    }

    setTreeToken((token) => token + 1);
    void syncPreview();
    if (workspace) {
      void buildFileIndex(workspace).then(setFileIndex).catch((error: unknown) => {
        toast(`Merged files, but could not refresh the workspace index: ${error instanceof Error ? error.message : String(error)}`, 'error');
      });
      const current = editorRef.current;
      if (current.path && paths.includes(current.path)) {
        if (current.dirty) {
          toast(`A collaborator merged ${current.path}, but your editor has unsaved changes. Save or reload it deliberately.`, 'error');
        } else {
          const requestId = ++openFileRequestRef.current;
          void workspace.read(current.path).then((content) => {
            if (requestId !== openFileRequestRef.current) return;
            setEditor((previous) => previous.path === current.path
              ? { ...previous, content, savedContent: content, dirty: false, loading: false }
              : previous);
          }).catch((error: unknown) => {
            toast(`Merged ${current.path}, but could not reload the open editor: ${error instanceof Error ? error.message : String(error)}`, 'error');
          });
        }
      }
    }
  }, [activeSessionId, recordChange, syncPreview, toast, workspace]);

  const clearChangesFor = useCallback((sessionId: string) => {
    setChanges((prev) => prev.filter((change) => change.sessionId !== sessionId));
    for (const key of [...sessionBeforeRef.current.keys()]) {
      if (key.startsWith(`${sessionId}:`)) sessionBeforeRef.current.delete(key);
    }
  }, []);

  const buildTakeSnapshot = useCallback(
    (requestedName: string, additionalChanges: FileChange[] = []): Take => {
      if (!activeProjectId && !seezrrSessions.length) {
        throw new Error('Link a project or create a seezrr chat before saving a take.');
      }
      const now = Date.now();
      const name = requestedName.trim() || `SZRAI - ${new Date(now).toLocaleString()}`;

      const allSessions = [
        ...sessions.map((item) => ({
          ...item,
          messages: item.messages.map((message) => {
            const snapshot = { ...message };
            delete snapshot.reasoning;
            return snapshot;
          }),
        })),
        ...seezrrSessions.map((item) => ({
          ...item,
          messages: item.messages.map((message) => {
            const snapshot = { ...message };
            delete snapshot.reasoning;
            return snapshot;
          }),
        })),
      ];

      const sessionTitles = new Map(sessions.map((item) => [item.id, item.title]));
      const milestoneChanges = activeProjectId && changesProjectId === activeProjectId ? changes : [];
      const changesByKey = new Map<string, FileChange>();
      for (const change of milestoneChanges) changesByKey.set(`${change.sessionId}:${change.path}`, change);
      for (const change of additionalChanges) changesByKey.set(`${change.sessionId}:${change.path}`, change);
      const projectName = activeProject?.name || workspace?.label || 'Project';
      const milestones: TakeMilestone[] = [...changesByKey.values()]
        .map((change): TakeMilestone => ({
          ...change,
          projectId: activeProjectId || change.projectId || '',
          projectName: activeProjectId ? projectName : (change.projectName || projectName),
          sessionTitle: sessionTitles.get(change.sessionId) || 'Project chat',
        }))
        .sort((a, b) => a.at - b.at);

      const projectMeta: TakeProject[] = projects.map((project) => {
        const { bridgeToken: _bridgeToken, ...rest } = project;
        return rest;
      });

      const projectIds = [...new Set([
        ...projectMeta.map((p) => p.id),
        ...milestones.map((m) => m.projectId).filter(Boolean),
      ])];
      const projectNames = [...new Set([
        ...projectMeta.map((p) => p.name),
        ...milestones.map((m) => m.projectName).filter(Boolean),
      ])];

      return {
        format: 'szrai-take',
        version: 3,
        id: uid('take'),
        name,
        createdAt: now,
        updatedAt: now,
        sessions: allSessions,
        projects: projectMeta,
        milestones,
        projectIds,
        projectNames,
      };
    },
    [activeProject, activeProjectId, changes, changesProjectId, projects, seezrrSessions, sessions, workspace],
  );

  const saveTakeSnapshot = useCallback(
    async (take: Take, shouldDownload: boolean) => {
      const next = await persistTake(take);
      setTakes(next);
      let downloadError: string | null = null;
      if (shouldDownload) {
        try {
          downloadTake(take);
        } catch (error) {
          downloadError = error instanceof Error ? error.message : String(error);
        }
      }
      return { downloadError };
    },
    [],
  );

  const autoSaveTake = useCallback(
    (additionalChanges: FileChange[] = []) => {
      const pending = autoSaveQueueRef.current.then(async () => {
        if (activeProjectId && changesProjectId !== activeProjectId) return;
        if (!activeProjectId && !seezrrSessions.length) return;
        try {
          let identity = autoTakeIdentityRef.current;
          if (!identity) {
            const createdAt = Date.now();
            identity = {
              id: uid('take'),
              createdAt,
              name: `Auto - SZRAI session - ${new Date(createdAt).toLocaleString()}`,
            };
            autoTakeIdentityRef.current = identity;
          }
          const take = buildTakeSnapshot(identity.name, additionalChanges);
          take.id = identity.id;
          take.createdAt = identity.createdAt;
          take.updatedAt = Date.now();
          await saveTakeSnapshot(take, false);
        } catch (error) {
          toast(`Automatic take save failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
        }
      });
      autoSaveQueueRef.current = pending.then(() => undefined, () => undefined);
      return pending;
    },
    [activeProjectId, buildTakeSnapshot, changesProjectId, saveTakeSnapshot, seezrrSessions.length, toast, workspace],
  );
  autoSaveTakeRef.current = autoSaveTake;

  /* ----------------------------------------------------------- workspace */

  const scopeWorkspace = useCallback((base: Workspace, project?: Pick<WorkspaceProject, 'workdir' | 'name'> | null): Workspace => {
    const workdir = project?.workdir && project.workdir !== '/' ? normalizePath(project.workdir) : '';
    if (!workdir) return base;
    return new ScopedWorkspace(base, workdir, project?.name ? `${base.label} ${workdir}` : undefined);
  }, []);

  const adoptWorkspace = useCallback(
    (base: Workspace, project?: Pick<WorkspaceProject, 'workdir' | 'name'> | null) => {
      baseWorkspaceRef.current = base;
      setWorkspace(scopeWorkspace(base, project));
      setWsState('ready');
      setWsError(null);
      setTreeToken((t) => t + 1);
    },
    [scopeWorkspace],
  );

  const resolveSeezrrWorkspace = useCallback(
    async (projectId: string): Promise<Workspace> => {
      const project = projects.find((item) => item.id === projectId);
      if (!project) throw new Error('That project is no longer linked.');
      if (projectId === activeProjectId && workspace) return workspace;
      if (project.kind === 'bridge') {
        const projectWorkspace = new BridgeWorkspace(
          project.bridgeUrl || settings.bridgeUrl,
          project.bridgeToken || settings.bridgeToken,
          project.name,
        );
        await projectWorkspace.connect();
        return scopeWorkspace(projectWorkspace, project);
      }

      const handle = await idbGetStrict<FileSystemDirectoryHandle>(`project-root:${project.id}`);
      if (!handle) throw new Error(`The folder handle for "${project.name}" is unavailable. Re-link this project.`);
      if (!(await ensurePermission(handle))) {
        throw new Error(`Folder access for "${project.name}" is not granted. Reopen that project to grant access.`);
      }
      const projectWorkspace = new BrowserWorkspace(handle, project.name);
      await projectWorkspace.list('/');
      return scopeWorkspace(projectWorkspace, project);
    },
    [projects, activeProjectId, workspace, settings.bridgeUrl, settings.bridgeToken, scopeWorkspace],
  );

  const createProject = useCallback(
    async (ws: Workspace, handle?: FileSystemDirectoryHandle, bridge?: { url: string; token: string }) => {
      await autoSaveTake();
      const candidate: WorkspaceProject = {
        id: uid('project'),
        name: ws.label,
        kind: ws.kind,
        bridgeUrl: bridge?.url,
        bridgeToken: bridge?.token,
        previewMode: settings.previewMode,
        devCommand: settings.devCommand,
        devPort: settings.devPort,
        devUrl: settings.devUrl,
        createdAt: Date.now(),
      };
      const normalizedProjects = uniqueProjectPreviews([...projects, candidate], settings);
      const project = normalizedProjects[normalizedProjects.length - 1];
      if (handle) await idbSet(`project-root:${project.id}`, handle);
      setProjects((prev) => {
        const next = uniqueProjectPreviews([...prev, project], settings);
        saveProjects(next);
        return next;
      });
      setActiveProjectId(project.id);
      saveActiveProjectId(project.id);

      if (projects.length === 0) {
        setSessions((prev) => {
          const next = prev.map((item) => item.projectId ? item : { ...item, projectId: project.id });
          return next.length ? next : [{ ...newSession(), projectId: project.id }];
        });
        const firstSession = sessions.find((item) => !item.projectId);
        if (firstSession) setActiveSessionId(firstSession.id);
      } else {
        const created = newSession();
        created.projectId = project.id;
        setSessions((prev) => [...prev, created]);
        setActiveSessionId(created.id);
      }

      adoptWorkspace(ws, project);
      setPermissionNeeded(false);
      setEditor({ path: null, content: '', savedContent: '', dirty: false, loading: false, saving: false });
      setCheckpoints([]);
    },
    [adoptWorkspace, autoSaveTake, projects, sessions, settings],
  );

  const connectBrowserHandle = useCallback(
    async (handle: FileSystemDirectoryHandle) => {
      if (running) {
        toast('Wait for the current agent run to finish before linking another folder.', 'error');
        return;
      }
      if (editorRef.current.dirty) {
        toast('Save or discard your unsaved editor changes before linking another folder.', 'error');
        return;
      }
      setWsState('connecting');
      setWsError(null);
      try {
        const permitted = await ensurePermission(handle);
        if (!permitted) {
          setPermissionNeeded(true);
          setWsState('idle');
          return;
        }
        const ws = new BrowserWorkspace(handle, handle.name);
        await ws.list('/');
        await createProject(ws, handle);
        patchSettings({ workspaceKind: 'browser' });
        toast(`Opened ${handle.name}`, 'ok');
      } catch (err: any) {
        setWsState('idle');
        setWsError(err?.message || String(err));
        toast(err?.message || 'Could not open that folder', 'error');
      }
    },
    [createProject, patchSettings, running, toast],
  );

  const pickFolder = useCallback(async () => {
    try {
      const handle = await pickDirectory();
      if (!handle) return;
      await connectBrowserHandle(handle);
    } catch (err: any) {
      toast(err?.message || String(err), 'error');
    }
  }, [connectBrowserHandle, toast]);

  const connectBridge = useCallback(async () => {
    if (running) {
      toast('Wait for the current agent run to finish before connecting another project.', 'error');
      return;
    }
    if (editorRef.current.dirty) {
      toast('Save or discard your unsaved editor changes before connecting another project.', 'error');
      return;
    }
    setBridgeBusy(true);
    setBridgeError(null);
    setWsState('connecting');
    try {
      const ws = new BridgeWorkspace(settings.bridgeUrl, settings.bridgeToken);
      const info = await ws.connect();
      await createProject(ws, undefined, { url: settings.bridgeUrl, token: settings.bridgeToken });
      setBridgeError(null);
      patchSettings({ workspaceKind: 'bridge' });
      toast(`Bridge connected · ${info.root}`, 'ok');
    } catch (err: any) {
      const message = err?.message || String(err);
      setBridgeError(message);
      setWsState('idle');
      toast(message, 'error');
    } finally {
      setBridgeBusy(false);
    }
  }, [settings.bridgeUrl, settings.bridgeToken, createProject, patchSettings, running, toast]);

  const selectProject = useCallback(async (id: string) => {
    if (!id || id === activeProjectId) return;
    if (running) {
      toast('Wait for the current agent run to finish before switching projects.', 'error');
      return;
    }
    if (takeBusy) {
      toast('Wait for the take operation to finish before switching projects.', 'error');
      return;
    }
    if (editorRef.current.dirty) {
      toast('Save or discard your unsaved editor changes before switching projects.', 'error');
      return;
    }
    const project = projects.find((item) => item.id === id);
    if (!project) return;
    await autoSaveTake();
    prevWorkdirRef.current = null;
    autoRunKeyRef.current = '';
    setPreview((previous) => ({
      ...previous,
      mode: project.previewMode ?? settings.previewMode,
      devUrl: project.devUrl ?? settings.devUrl,
      syncing: true,
      count: 0,
      bytes: 0,
      error: null,
      nonce: previous.nonce + 1,
      devRunning: false,
      devBusy: false,
      devLogs: [],
      devError: null,
      runPhase: 'idle',
      runMessage: null,
      needsDevServer: false,
      canAutoRun: false,
    }));
    setActiveProjectId(id);
    saveActiveProjectId(id);
    patchSettings({ workspaceKind: project.kind });
    const projectSession = sessions.find((item) => item.projectId === id);
    if (projectSession) {
      setActiveSessionId(projectSession.id);
    } else {
      const created = newSession();
      created.projectId = id;
      setSessions((prev) => [...prev, created]);
      setActiveSessionId(created.id);
    }
    setEditor({ path: null, content: '', savedContent: '', dirty: false, loading: false, saving: false });
    setCheckpoints([]);
    setPermissionNeeded(false);
    baseWorkspaceRef.current = null;
    setWorkspace(null);
    setWsError(null);
    setWsState('connecting');
    const requestId = ++projectLoadRef.current;
    try {
      if (project.kind === 'browser') {
        const handle = await idbGet<FileSystemDirectoryHandle>(`project-root:${project.id}`);
        if (!handle) throw new Error('Folder handle is missing. Relink this project folder to continue.');
        if (!(await ensurePermission(handle))) {
          if (requestId === projectLoadRef.current) {
            setPermissionNeeded(true);
            setWsState('idle');
          }
          return;
        }
        const ws = new BrowserWorkspace(handle, handle.name);
        await ws.list('/');
        if (requestId === projectLoadRef.current) {
          adoptWorkspace(ws, project);
          setPermissionNeeded(false);
        }
      } else {
        const ws = new BridgeWorkspace(project.bridgeUrl || settings.bridgeUrl, project.bridgeToken || settings.bridgeToken);
        await ws.connect();
        if (requestId === projectLoadRef.current) adoptWorkspace(ws, project);
      }
      if (requestId === projectLoadRef.current) prevWorkdirRef.current = project.workdir || '';
    } catch (err: any) {
      if (requestId === projectLoadRef.current) {
        setWsState('idle');
        setWsError(err?.message || String(err));
        toast(err?.message || 'Could not open this project', 'error');
      }
    }
  }, [activeProjectId, projects, sessions, running, takeBusy, settings.bridgeUrl, settings.bridgeToken, settings.previewMode, settings.devUrl, adoptWorkspace, autoSaveTake, patchSettings, toast]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (previewSupported()) void registerPreviewWorker();

      if (boot.projects.length) {
        const project = boot.projects.find((item) => item.id === activeProjectId) ?? boot.projects[0];
        if (project.id !== activeProjectId) {
          setActiveProjectId(project.id);
          saveActiveProjectId(project.id);
        }
        const projectSession = boot.sessions.find((item) => item.projectId === project.id);
        if (projectSession) setActiveSessionId(projectSession.id);
        else {
          const created = newSession();
          created.projectId = project.id;
          setSessions((prev) => [...prev, created]);
          setActiveSessionId(created.id);
        }
        if (project.kind === 'browser') {
          let handle = await idbGet<FileSystemDirectoryHandle>(`project-root:${project.id}`);
          if (!handle && boot.projects.length === 1) handle = await idbGet<FileSystemDirectoryHandle>('root-handle');
          if (handle) {
            try {
              const state = await (handle as any).queryPermission?.({ mode: 'readwrite' });
              if (state === 'granted') {
                const ws = new BrowserWorkspace(handle, handle.name);
                await ws.list('/');
                if (!cancelled) {
                  adoptWorkspace(ws, project);
                  prevWorkdirRef.current = project.workdir || '';
                  void idbSet(`project-root:${project.id}`, handle);
                }
              } else if (!cancelled) setPermissionNeeded(true);
            } catch {
              if (!cancelled) setPermissionNeeded(true);
            }
          } else if (!cancelled) {
            setPermissionNeeded(true);
          }
        } else {
          try {
            const ws = new BridgeWorkspace(project.bridgeUrl || boot.settings.bridgeUrl, project.bridgeToken || boot.settings.bridgeToken);
            await ws.connect();
            if (!cancelled) {
              adoptWorkspace(ws, project);
              prevWorkdirRef.current = project.workdir || '';
            }
          } catch {
            if (!cancelled) setWsState('idle');
          }
        }
        return;
      }

      const handle = await idbGet<FileSystemDirectoryHandle>('root-handle');
      if (handle) {
        try {
          const state = await (handle as any).queryPermission?.({ mode: 'readwrite' });
          if (state === 'granted') {
            const ws = new BrowserWorkspace(handle, handle.name);
            await ws.list('/');
            if (!cancelled) {
              const project: WorkspaceProject = {
                id: uid('project'),
                name: handle.name,
                kind: 'browser',
                previewMode: boot.settings.previewMode,
                devCommand: boot.settings.devCommand,
                devPort: boot.settings.devPort,
                devUrl: boot.settings.devUrl,
                createdAt: Date.now(),
              };
              adoptWorkspace(ws, project);
              prevWorkdirRef.current = project.workdir || '';
              setProjects([project]);
              setActiveProjectId(project.id);
              saveActiveProjectId(project.id);
              saveProjects([project]);
              void idbSet(`project-root:${project.id}`, handle);
              setSessions((prev) => prev.map((item) => ({ ...item, projectId: item.projectId || project.id })));
            }
          } else if (!cancelled) {
            setPermissionNeeded(true);
          }
        } catch {
          /* ignore */
        }
      }

      if (boot.settings.workspaceKind === 'bridge' && boot.settings.bridgeToken) {
        try {
          const ws = new BridgeWorkspace(boot.settings.bridgeUrl, boot.settings.bridgeToken);
          await ws.connect();
          if (!cancelled) {
            const project: WorkspaceProject = {
              id: uid('project'),
              name: ws.label,
              kind: 'bridge',
              bridgeUrl: boot.settings.bridgeUrl,
              bridgeToken: boot.settings.bridgeToken,
              previewMode: boot.settings.previewMode,
              devCommand: boot.settings.devCommand,
              devPort: boot.settings.devPort,
              devUrl: boot.settings.devUrl,
              createdAt: Date.now(),
            };
            adoptWorkspace(ws, project);
            prevWorkdirRef.current = project.workdir || '';
            setProjects([project]);
            setActiveProjectId(project.id);
            saveActiveProjectId(project.id);
            saveProjects([project]);
            setSessions((prev) => prev.map((item) => ({ ...item, projectId: item.projectId || project.id })));
          }
        } catch {
          /* stay disconnected, no toast on boot */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!baseWorkspaceRef.current || !activeProject) return;
    const expected = activeProject.workdir || '';
    const prev = prevWorkdirRef.current ?? null;
    // handled on first load by adoptWorkspace; re-scope when user changes workdir
    if (prev === null) {
      prevWorkdirRef.current = expected;
      return;
    }
    if (prev !== expected) {
      prevWorkdirRef.current = expected;
      autoRunKeyRef.current = '';
      baseWorkspaceRef.current && adoptWorkspace(baseWorkspaceRef.current, activeProject);
    }
  }, [activeProject, activeProject?.id, activeProject?.workdir, adoptWorkspace]);

  useEffect(() => {
    if (!workspace) {
      setFileIndex([]);
      setRules('');
      setProjectRoots([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [index, ruleText] = await Promise.all([buildFileIndex(workspace), loadProjectRules(workspace)]);
        if (cancelled) return;
        setFileIndex(index);
        setRules(ruleText);
        void syncPreview();

        const markers = ['package.json', 'index.html', 'index.htm', 'vite.config.ts', 'vite.config.js', 'next.config.js', 'next.config.mjs', 'angular.json'];
        const found: { path: string; label: string; marker?: string; score: number }[] = [];
        const seen = new Set<string>();
        let inspectedDirectories = 0;
        const inspectDir = async (dir: string, depth: number) => {
          if (cancelled || depth > 2 || inspectedDirectories >= 180) return;
          inspectedDirectories += 1;
          let entries: any[] = [];
          try { entries = await workspace.list(dir); } catch { return; }
          for (const entry of entries) {
            if (cancelled || entry.type !== 'dir') continue;
            if (/^(node_modules|\.git|dist|build|out|coverage|\.next|\.turbo|\.cache)$/i.test(entry.name)) continue;
            const child = entry.path as string;
            let marker: string | undefined;
            let score = 0;
            try {
              const inner = await workspace.list(child);
              const names = new Set(inner.filter((e: any) => e.type === 'file').map((e: any) => e.name));
              marker = markers.find((m) => names.has(m));
              if (marker) score += marker === 'package.json' ? 3 : 2;
              if (names.has('package.json')) score += 1;
              if (names.has('index.html') || names.has('index.htm')) score += 1;
            } catch {
              /* ignore */
            }
            if (score > 0 && !seen.has(child)) {
              seen.add(child);
              found.push({ path: child, label: child.replace(/^\//, '') || child, marker, score });
            }
            if (depth < 2) await inspectDir(child, depth + 1);
          }
        };
        await inspectDir('/', 0);
        if (!cancelled) {
          found.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
          setProjectRoots(found.slice(0, 24).map(({ path, label, marker }) => ({ path, label, marker })));
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspace, syncPreview]);

  /* -------------------------------------------------------------- editor */

  const openFile = useCallback(
    async (path: string) => {
      if (!workspace) return;
      const currentEditor = editorRef.current;
      if (currentEditor.path === path) {
        setStageOpen(true);
        setStageTab('editor');
        return;
      }
      if (currentEditor.dirty && !window.confirm(`Discard unsaved changes to ${currentEditor.path}?`)) return;

      const requestId = ++openFileRequestRef.current;

      // Avoid treating folders as files (e.g. from stale/ambiguous paths).
      try {
        const entries = await workspace.list(path);
        if (requestId !== openFileRequestRef.current) return;
        if (Array.isArray(entries)) {
          // It's a directory: do not attempt to open it in the editor.
          setEditor((prev) => (prev.loading && prev.path === path ? { ...prev, path: null, content: '', savedContent: '', dirty: false, loading: false, saving: false } : prev));
          return;
        }
      } catch {
        // Not listable as a directory (or not accessible as one) — continue and try opening as file.
      }

      setStageOpen(true);
      setStageTab('editor');
      setEditor({
        path,
        content: '',
        savedContent: '',
        dirty: false,
        loading: true,
        saving: false,
      });
      try {
        const content = await workspace.read(path);
        if (requestId !== openFileRequestRef.current) return;
        setEditor({ path, content, savedContent: content, dirty: false, loading: false, saving: false });
      } catch (err: any) {
        if (requestId !== openFileRequestRef.current) return;
        const message = err?.message || String(err);
        if (/as a file because it is a folder/i.test(message)) {
          setEditor((prev) => (prev.path === path ? { ...prev, path: null, content: '', savedContent: '', dirty: false, loading: false, saving: false } : prev));
          return;
        }
        toast(`Could not open ${path}: ${message}`, 'error');
        setEditor((prev) => ({ ...prev, loading: false }));
      }
    },
    [workspace, toast],
  );

  const saveFile = useCallback(async () => {
    if (!workspace || !editor.path) return;
    const path = editor.path;
    const contentToSave = editor.content;
    setEditor((prev) => ({ ...prev, saving: true }));
    beforeRef.current.set(path, editor.savedContent);
    try {
      await workspace.write(path, contentToSave);
      const change = await recordChange(path, 'editor', activeSessionId);
      if (change) await autoSaveTake([change]);
      setEditor((prev) =>
        prev.path === path
          ? {
              ...prev,
              savedContent: contentToSave,
              saving: false,
              dirty: prev.content !== contentToSave,
            }
          : prev,
      );
      setTreeToken((t) => t + 1);
      schedulePreview();
      toast(`Saved ${path}`, 'ok');
    } catch (err: any) {
      beforeRef.current.delete(path);
      setEditor((prev) => (prev.path === path ? { ...prev, saving: false } : prev));
      toast(`Save failed: ${err?.message || err}`, 'error');
    }
  }, [workspace, editor.path, editor.content, editor.savedContent, activeSessionId, recordChange, autoSaveTake, schedulePreview, toast]);

  const closeFile = useCallback(() => {
    const currentEditor = editorRef.current;
    if (currentEditor.dirty && !window.confirm(`Discard unsaved changes to ${currentEditor.path}?`)) return;
    openFileRequestRef.current += 1;
    setEditor({ path: null, content: '', savedContent: '', dirty: false, loading: false, saving: false });
  }, []);

  useEffect(() => {
    if (!editor.dirty) return;
    const preventDataLoss = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventDataLoss);
    return () => window.removeEventListener('beforeunload', preventDataLoss);
  }, [editor.dirty]);

  /* ------------------------------------------------------------ learning */

  useEffect(() => {
    let cancelled = false;
    void loadLearningState().then((state) => {
      if (!cancelled) {
        learningRef.current = state;
        setLearning(state);
      }
    });
    return () => { cancelled = true; };
  }, []);

  /** Bounded block appended to the agent's system prompt for this project. */
  const learnedRules = useMemo(
    () => composeLearnedRules(learning, activeProjectId),
    [learning, activeProjectId],
  );

  const teachRule = useCallback(
    async (input: AddRuleInput) => {
      const result = addRule(learningRef.current, input);
      learningRef.current = result.state;
      setLearning(result.state);
      try {
        await saveLearningState(result.state);
        toast(
          result.reinforced
            ? 'Already remembered — reinforced this preference.'
            : 'Saved. szrai will follow this in future chats.',
          'ok',
        );
      } catch (error) {
        toast(`Could not save preference: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [toast],
  );

  const forgetRule = useCallback(
    async (id: string) => {
      const next = removeRule(learningRef.current, id);
      learningRef.current = next;
      setLearning(next);
      try {
        await saveLearningState(next);
        toast('Preference forgotten.', 'ok');
      } catch (error) {
        toast(`Could not remove preference: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [toast],
  );

  const clearLearned = useCallback(async () => {
    const next = emptyLearningState();
    learningRef.current = next;
    setLearning(next);
    try {
      await clearLearningState();
      toast('All learned preferences forgotten.', 'ok');
    } catch (error) {
      toast(`Could not clear preferences: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  }, [toast]);

  const teachFromMessage = useCallback((text: string) => {
    setLearnSeed({ text, nonce: Date.now() });
    setRail('learning');
  }, []);

  /* --------------------------------------------------------------- agent */

  const decide = useCallback((approved: boolean) => {
    approvalResolver.current?.(approved);
    approvalResolver.current = null;
    setApproval(null);
  }, []);

  const stop = useCallback(() => {
    approvalResolver.current?.(false);
    approvalResolver.current = null;
    setApproval(null);
    abortRef.current?.abort();
  }, []);

  const saveGeneratedMedia = useCallback(
    async (media: GeneratedMediaRef) => {
      if (!workspace) {
        toast('Link a workspace before saving generated media.', 'error');
        return;
      }
      try {
        let blob: Blob | undefined;
        if (media.dataUrl) {
          const res = await fetch(media.dataUrl);
          blob = await res.blob();
        } else {
          blob = await loadGeneratedMedia(media.id);
        }
        if (!blob) throw new Error('Generated media is missing from this browser’s storage.');
        const directory = '/generated';
        await workspace.mkdir(directory);
        const entries = await workspace.list(directory);
        const existing = new Set(entries.filter((entry) => entry.type === 'file').map((entry) => entry.name));
        const extensionAt = media.filename.lastIndexOf('.');
        const stem = extensionAt > 0 ? media.filename.slice(0, extensionAt) : media.filename;
        const extension = extensionAt > 0 ? media.filename.slice(extensionAt) : '';
        let filename = media.filename;
        let suffix = 2;
        while (existing.has(filename)) filename = `${stem}-${suffix++}${extension}`;
        const path = `${directory}/${filename}`;
        await workspace.writeBytes(path, new Uint8Array(await blob.arrayBuffer()));
        setTreeToken((token) => token + 1);
        void buildFileIndex(workspace).then(setFileIndex).catch((error: unknown) => {
          toast(error instanceof Error ? error.message : String(error), 'error');
        });
        toast(`Saved ${path}`, 'ok');
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), 'error');
      }
    },
    [workspace, toast],
  );

  const send = useCallback(
    async (
      text: string,
      attachmentPaths: string[],
      targetSessionId = activeSessionId,
      fromQueue = false,
      uploadFiles: File[] = [],
    ) => {
      if (runActiveRef.current && !fromQueue) {
        setQueuedPrompts((prev) => [
          ...prev,
          { id: uid('queued'), sessionId: targetSessionId, text, attachments: attachmentPaths, files: uploadFiles },
        ]);
        return;
      }
      if (!workspace) {
        toast('Connect a workspace first.', 'error');
        setRail('files');
        return;
      }
      if (!active) {
        toast('No provider has a key yet. Open the mesh panel.', 'error');
        setRail('mesh');
        return;
      }
      const targetSession = sessions.find((item) => item.id === targetSessionId);
      if (!targetSession) {
        toast('That thread is no longer available.', 'error');
        return;
      }

      runActiveRef.current = true;
      mutatingInRunRef.current = false;
      setDeploySuggest(false);
      const controller = new AbortController();
      abortRef.current = controller;
      const startedAt = Date.now();
      setRunning(true);
      setProgress({
        phase: 'preparing',
        label: 'Preparing request',
        detail: workspace.label,
        step: 0,
        maxSteps: settings.maxSteps,
        owner: 'lead',
        startedAt,
      });

      const attachments: NonNullable<ChatMessage['attachments']> = [];
      for (const path of attachmentPaths) {
        try {
          const content = await workspace.read(path);
          attachments.push({ path, content: content.slice(0, 60000), truncated: content.length > 60000 });
        } catch (error) {
          toast(`Could not read attachment ${path}: ${error instanceof Error ? error.message : String(error)}`, 'error');
        }
      }
      try {
        for (const file of uploadFiles) {
          const mimeType = file.type || 'application/octet-stream';
          const textLike =
            mimeType.startsWith('text/') ||
            /\.(?:json|md|mdx|csv|tsv|xml|ya?ml|html?|css|scss|less|[cm]?js|tsx?|jsx?|py|go|rs|java|kt|c|h|cpp|hpp|cs|php|rb|sh|ps1|sql|log|toml|ini|env)$/i.test(file.name);
          const content = textLike
            ? (await file.text()).slice(0, 60_000)
            : `[Binary attachment: ${mimeType}, ${(file.size / 1024).toFixed(0)} KB. Its bytes are retained locally and are sent only when the selected model supports this file type.]`;
          const dataRef = await storeAttachment(file);
          attachments.push({
            path: file.name,
            content,
            truncated: textLike && file.size > 60_000,
            mimeType,
            sizeBytes: file.size,
            dataRef,
          });
        }
      } catch (error) {
        runActiveRef.current = false;
        queueDrainRef.current = false;
        setRunning(false);
        setProgress(null);
        abortRef.current = null;
        toast(`Could not attach file: ${error instanceof Error ? error.message : String(error)}`, 'error');
        return;
      }

      const userMessage: ChatMessage = {
        id: uid('msg'),
        role: 'user',
        content: text || '(see attached files)',
        attachments: attachments.length ? attachments : undefined,
        createdAt: Date.now(),
      };

      // Suggest (never silently save) a standing instruction detected in free text.
      if (!fromQueue && text && !text.startsWith('/')) {
        const candidate = detectLearningCandidate(text);
        const alreadyKnown = candidate && learningRef.current.rules.some(
          (rule) => rule.text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, '') ===
            candidate.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]+$/, ''),
        );
        if (candidate && !alreadyKnown) setLearningSuggestion(candidate);
      }

      const history = [...targetSession.messages, userMessage];
      updateMessagesFor(targetSessionId, () => history);
      const failedOver = new Set<string>();

      try {
        await runAgent({
          settings,
          messages: history,
          workspace,
          signal: controller.signal,
          mode,
          rules,
          learnedRules,
          store: {
            addMessage: (message) => updateMessagesFor(targetSessionId, (prev) => [...prev, message]),
            patchMessage: (id, patch) =>
              updateMessagesFor(targetSessionId, (prev) =>
                prev.map((m) => (m.id === id ? { ...m, ...patch } : m)),
              ),
          },
          approve: (request) =>
            new Promise<boolean>((resolve) => {
              approvalResolver.current = resolve;
              setApproval(request);
            }),
          onBeforeMutate: async (paths, label) => {
            mutatingInRunRef.current = true;
            try {
              const checkpoint = await captureCheckpoint(workspace, label, paths);
              setCheckpoints((prev) => [checkpoint, ...prev].slice(0, 40));
              for (const file of checkpoint.files) beforeRef.current.set(file.path, file.before);
            } catch {
              /* checkpoint is best effort */
            }
          },
          onUsage: (id, usage) => {
            setSettings((prev) => ({
              ...prev,
              connections: prev.connections.map((c) =>
                c.id === id
                  ? {
                      ...c,
                      status: 'ok',
                      stats: {
                        ...c.stats,
                        requests: c.stats.requests + 1,
                        inputTokens: c.stats.inputTokens + usage.input,
                        outputTokens: c.stats.outputTokens + usage.output,
                      },
                    }
                  : c,
              ),
            }));
          },
          onConnectionSuccess: (id) => {
            setProviderInUse(id, false);
            updateConnection(id, {
              status: 'ok',
              lastError: undefined,
              lastChecked: Date.now(),
              cooldownUntil: undefined,
            });
          },
          onRoute: (connection, index, error) => {
            setProviderInUse(connection.id, !error);
            if (error) updateConnection(connection.id, { status: 'error', lastError: error, lastChecked: Date.now() });
            if (error && settings.autoRoute && index === 0 && !failedOver.has(connection.id)) {
              failedOver.add(connection.id);
              toast(`${connection.label} failed — failing over`, 'error');
            }
          },
          onProgress: (next) => setProgress({ ...next, startedAt }),
          onFileTouched: (path, tool) => {
            setTreeToken((t) => t + 1);
            schedulePreview();
            void recordChange(path, tool, targetSessionId);
            // Never replace unsaved edits the user is making by hand.
            if (settings.follow && path && !editorRef.current.dirty) void openFile(path);
          },
          generateMedia: (kind, prompt, signal) =>
            generateMedia(settings, kind, prompt, signal, (connection, phase, error) => {
              setProviderInUse(connection.id, phase === 'start');
              if (phase === 'success') {
                updateConnection(connection.id, { status: 'ok', lastError: undefined, lastChecked: Date.now() });
              } else if (phase === 'error') {
                updateConnection(connection.id, { status: 'error', lastError: error, lastChecked: Date.now() });
              }
            }),
          fetchUrl: (url, maxChars, signal) => fetchWebPage(settings, url, { maxChars, signal }),
          searchWeb: (query, maxResults, signal) => searchWeb(settings, query, { maxResults, signal }),
          runCreative: async (kind, instruction, name) => {
            const payload = { instruction: { ...instruction, kind, name } };
            // Prefer bridge when connected (works in dev and production), fallback to dev API.
            const bridgeUrl = settings.bridgeUrl?.trim();
            const bridgeToken = settings.bridgeToken?.trim();
            if (settings.workspaceKind === 'bridge' && bridgeUrl && bridgeToken) {
              const res = await fetch(`${bridgeUrl.replace(/\/$/, '')}/creative/run`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
                body: JSON.stringify(payload),
              });
              const json = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(json?.error || `Creative bridge error ${res.status}`);
              return json;
            }
            const res = await fetch('/api/creative/run', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json?.error || `Creative API error ${res.status}`);
            return json;
          },
        });

        setTreeToken((t) => t + 1);
        schedulePreview();
        void buildFileIndex(workspace).then(setFileIndex).catch(() => {});
        void loadProjectRules(workspace).then(setRules).catch(() => {});
        if (mutatingInRunRef.current && workspace) setDeploySuggest(true);
      } catch (err: any) {
        const message = err?.message || String(err);
        if (err?.name !== 'AbortError' && !/aborted/i.test(message)) {
          toast(message.split('\n')[0], 'error');
        }
      } finally {
        runActiveRef.current = false;
        queueDrainRef.current = false;
        setActiveProviderIds([]);
        setRunning(false);
        setProgress(null);
        abortRef.current = null;
        approvalResolver.current = null;
        setApproval(null);
      }
    },
    [
      activeSessionId,
      workspace,
      active,
      sessions,
      updateMessagesFor,
      settings,
      mode,
      rules,
      learnedRules,
      toast,
      schedulePreview,
      openFile,
      updateConnection,
      recordChange,
      setProviderInUse,
    ],
  );

  useEffect(() => {
    if (running || queueDrainRef.current || queuedPrompts.length === 0 || !workspace || !active) return;
    const [next, ...remaining] = queuedPrompts;
    if (!sessions.some((item) => item.id === next.sessionId)) {
      setQueuedPrompts(remaining);
      toast('Skipped a queued request because its thread was deleted.', 'error');
      return;
    }
    queueDrainRef.current = true;
    runActiveRef.current = true;
    setQueuedPrompts(remaining);
    void send(next.text, next.attachments, next.sessionId, true, next.files);
  }, [active, queuedPrompts, running, send, sessions, toast, workspace]);

  const removeQueuedPrompt = useCallback((id: string) => {
    setQueuedPrompts((prev) => prev.filter((prompt) => prompt.id !== id));
  }, []);

  /* ------------------------------------------------------------- sessions */

  const newThread = useCallback(() => {
    const created = newSession();
    created.projectId = activeProjectId || undefined;
    setSessions((prev) => [...prev, created]);
    setActiveSessionId(created.id);
    setRail('history');
  }, [activeProjectId]);

  const deleteThread = useCallback(
    (id: string) => {
      setQueuedPrompts((prev) => prev.filter((prompt) => prompt.sessionId !== id));
      clearChangesFor(id);
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        if (!next.length) {
          const created = newSession();
          created.projectId = activeProjectId || undefined;
          setActiveSessionId(created.id);
          return [created];
        }
        if (id === activeSessionId) {
          setActiveSessionId(next.find((item) => item.projectId === activeProjectId)?.id ?? next[0].id);
        }
        return next;
      });
    },
    [activeSessionId, activeProjectId, clearChangesFor],
  );

  const clearThread = useCallback(() => {
    updateMessages(() => []);
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSessionId ? { ...s, title: 'New thread' } : s)),
    );
    setCheckpoints([]);
    clearChangesFor(activeSessionId);
    toast('Thread cleared');
  }, [activeSessionId, updateMessages, clearChangesFor, toast]);

  useEffect(() => {
    if (!sessions.length) {
      const created = newSession();
      created.projectId = activeProjectId || undefined;
      setSessions([created]);
      setActiveSessionId(created.id);
      return;
    }
    if (!sessions.some((s) => s.id === activeSessionId)) {
      setActiveSessionId(sessions[0].id);
    }
  }, [sessions, activeSessionId, activeProjectId]);

  /* --------------------------------------------------------------- mesh */

  const testConnection = useCallback(
    async (id: string, deep = false) => {
      const conn = settings.connections.find((c) => c.id === id);
      if (!conn) return;
      setTesting((prev) => ({ ...prev, [id]: true }));
      updateConnection(id, { status: 'checking' });
      try {
        const report = await probeConnection(conn, settings, deep);
        setReports((prev) => ({ ...prev, [id]: report }));
        updateConnection(id, {
          status: report.ok ? 'ok' : 'error',
          latencyMs: report.latencyMs,
          lastChecked: Date.now(),
          models: report.models?.length ? report.models : conn.models,
          lastError: report.ok ? undefined : report.steps.filter((s) => !s.ok && !s.skipped).map((s) => `${s.name}: ${s.detail}`).join(' · '),
        });
        if (report.ok && !conn.model.trim()) toast(`${conn.label} key is valid · choose one of ${report.models?.length ?? 0} models`, 'ok');
        else if (report.ok) toast(`${conn.label} is ready (${report.latencyMs}ms)`, 'ok');
        else toast(`${conn.label}: ${report.steps.find((s) => !s.ok && !s.skipped)?.detail ?? 'check failed'}`, 'error');
      } catch (err: any) {
        updateConnection(id, { status: 'error', lastError: err?.message || String(err) });
        toast(`${conn.label}: ${err?.message || err}`, 'error');
      } finally {
        setTesting((prev) => ({ ...prev, [id]: false }));
      }
    },
    [settings, updateConnection, toast],
  );

  const testAll = useCallback(async () => {
    const targets = settings.connections.filter((c) => hasKey(c));
    if (!targets.length) {
      toast('Add at least one API key first', 'error');
      return;
    }
    await Promise.all(targets.map((c) => testConnection(c.id, false)));
  }, [settings.connections, testConnection, toast]);

  const fetchModels = useCallback(
    async (id: string) => {
      const conn = settings.connections.find((c) => c.id === id);
      if (!conn) return;
      try {
        const models = await fetchConnectionModels(conn, settings);
        updateConnection(id, { models });
        toast(`${models.length} models loaded for ${conn.label}`, 'ok');
      } catch (err: any) {
        toast(err?.message || String(err), 'error');
      }
    },
    [settings, updateConnection, toast],
  );

  const addModelVariant = useCallback(
    (id: string) => {
      const source = settings.connections.find((connection) => connection.id === id);
      if (!source) return;
      const maxPriority = settings.connections.reduce((max, connection) => Math.max(max, connection.priority), -1);
      const model = source.models?.find((candidate) => candidate !== source.model) ?? '';
      const created = newConnection(source.providerId, {
        label: `${source.label} · ${model || 'alternate model'}`,
        baseUrl: source.baseUrl,
        apiKey: source.apiKey,
        model,
        models: source.models,
        priority: maxPriority + 1,
      });
      setSettings((prev) => ({ ...prev, connections: [...prev.connections, created] }));
      toast(model ? `Added ${model} with the same API key` : 'Added a model slot with the same API key');
    },
    [settings.connections, toast],
  );

  const addConnection = useCallback(
    (providerId: string) => {
      const maxPriority = settings.connections.reduce((max, c) => Math.max(max, c.priority), -1);
      const created = newConnection(providerId, { priority: maxPriority + 1, model: '' });
      setSettings((prev) => ({ ...prev, connections: [...prev.connections, created] }));
      toast(`Added ${created.label}`);
    },
    [settings.connections, toast],
  );

  const removeConnection = useCallback(
    (id: string) => {
      setSettings((prev) => ({
        ...prev,
        connections: prev.connections.filter((c) => c.id !== id),
        activeId: prev.activeId === id ? null : prev.activeId,
      }));
    },
    [],
  );

  const reorderConnection = useCallback(
    (id: string, dir: -1 | 1) => {
      setSettings((prev) => {
        const ordered = [...prev.connections].sort((a, b) => a.priority - b.priority);
        const index = ordered.findIndex((c) => c.id === id);
        const swapWith = index + dir;
        if (index < 0 || swapWith < 0 || swapWith >= ordered.length) return prev;
        const a = ordered[index];
        const b = ordered[swapWith];
        return {
          ...prev,
          connections: prev.connections.map((c) =>
            c.id === a.id ? { ...c, priority: b.priority } : c.id === b.id ? { ...c, priority: a.priority } : c,
          ),
        };
      });
    },
    [],
  );

  /* -------------------------------------------------------------- preview */

  const startDev = useCallback(async () => {
    if (!(workspace instanceof BridgeWorkspace)) {
      toast('Dev-server preview uses the optional local bridge. Static snapshot previews do not need it.', 'error');
      setRail('files');
      return;
    }
    const projectId = activeProjectId;
    const project = projects.find((item) => item.id === projectId);
    const bridgeUrl = (project?.bridgeUrl || settings.bridgeUrl).replace(/\/+$/, '');
    const bridgeToken = project?.bridgeToken || settings.bridgeToken;
    let configuredCommand = (project?.devCommand ?? settings.devCommand ?? '').trim();
    if (!configuredCommand) {
      try {
        const pkgText = await workspace.read('/package.json');
        const pkg = JSON.parse(pkgText || 'null');
        if (pkg?.scripts) {
          if (pkg.scripts.dev) configuredCommand = 'npm run dev';
          else if (pkg.scripts.start) configuredCommand = 'npm start';
          else if (pkg.scripts.serve) configuredCommand = 'npm run serve';
          try {
            const rootEntries = await workspace.list('/');
            const names = new Set(rootEntries.map((e) => e.name));
            const pm = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('bun.lockb') || names.has('bun.lock') ? 'bun' : 'npm';
            if (pm !== 'npm' && configuredCommand.startsWith('npm ')) {
              configuredCommand = configuredCommand.replace(/^npm run /, `${pm} `).replace(/^npm start/, `${pm} start`);
            }
          } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
    if (!configuredCommand) {
      toast('No dev command configured or detected. Set one in Settings or run it from Terminal.', 'error');
      return;
    }
    const configuredPort = project?.devPort ?? settings.devPort;
    const configuredUrl = project?.devUrl ?? settings.devUrl;
    const rawCommand = configuredCommand;
    const devPort =
      Number.isInteger(configuredPort) && configuredPort >= 1 && configuredPort <= 65535
        ? configuredPort
        : 5174;
    const command =
      /^(npm run dev|npm start|pnpm dev|pnpm start|yarn dev|yarn start|bun dev|bun start)(?:\s|$)/i.test(rawCommand) && !/(?:^|\s)--port(?:=|\s)/.test(rawCommand)
        ? `${rawCommand}${rawCommand.includes(' -- ') ? '' : ' --'} --port ${devPort}`
        : rawCommand;
    setPreview((p) => ({ ...p, devBusy: true, devError: null }));
    try {
      const res = await fetch(`${bridgeUrl}/dev/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
        body: JSON.stringify({ command, cwd: project?.workdir || '/', projectId, env: settings.envVars ?? {} }),
      });
      const json: any = await res.json();
      if (!res.ok || json.error) throw new Error(json.error || `HTTP ${res.status}`);
      if (activeProjectIdRef.current === projectId) {
        setPreview((p) => ({
          ...p,
          devBusy: false,
          devRunning: true,
          devUrl: json.url || configuredUrl,
          devLogs: json.logs ?? [],
          devError: null,
        }));
      }
      if (projectId) {
        patchProject(projectId, {
          previewMode: 'dev',
          devUrl: json.url || configuredUrl,
          devPort: Number.isInteger(json.port) ? json.port : devPort,
          devCommand: configuredCommand,
        });
      }
      if (json.hint) toast(json.hint, 'error');
      else toast(`Dev server running at ${json.url}`, 'ok');
    } catch (err: any) {
      if (activeProjectIdRef.current === projectId) {
        setPreview((p) => ({ ...p, devBusy: false, devError: err?.message || String(err) }));
      }
      toast(err?.message || 'Could not start the dev server', 'error');
    }
  }, [activeProject, activeProjectId, workspace, settings.bridgeUrl, settings.bridgeToken, settings.devCommand, settings.devPort, settings.devUrl, patchProject, toast]);

  const autoRunProject = useCallback(async () => {
    const projectId = activeProjectId;
    const project = projects.find((item) => item.id === projectId);
    if (!projectId || !project || !workspace) return;

    const bridgeUrl = (project.bridgeUrl || settings.bridgeUrl).replace(/\/+$/, '');
    const bridgeToken = project.bridgeToken || settings.bridgeToken;
    const canBridge = workspace.kind === 'bridge' && Boolean(bridgeUrl && bridgeToken);

    // Refresh detection
    try { await syncPreview(); } catch { /* ignore */ }

    let pkg: any = null;
    try { pkg = JSON.parse(await workspace.read('/package.json')); } catch { pkg = null; }
    let pm: 'npm' | 'pnpm' | 'yarn' | 'bun' = 'npm';
    let hasNodeModules = false;
    try {
      const rootEntries = await workspace.list('/');
      const names = new Set(rootEntries.map((e) => e.name));
      pm = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('bun.lockb') || names.has('bun.lock') ? 'bun' : 'npm';
      hasNodeModules = rootEntries.some((e) => e.type === 'dir' && e.name === 'node_modules');
    } catch { /* ignore */ }

    let devCommand = (project.devCommand ?? settings.devCommand ?? '').trim();
    if (!devCommand && pkg?.scripts) {
      if (pkg.scripts.dev) devCommand = 'npm run dev';
      else if (pkg.scripts.start) devCommand = 'npm start';
      else if (pkg.scripts.serve) devCommand = 'npm run serve';
      else if (pkg.scripts.preview) devCommand = 'npm run preview';
      if (pm !== 'npm' && devCommand.startsWith('npm ')) {
        devCommand = devCommand.replace(/^npm run /, `${pm} `).replace(/^npm start/, `${pm} start`);
      }
    }
    const installCommand = pm === 'yarn' ? 'yarn install' : pm === 'pnpm' ? 'pnpm install' : pm === 'bun' ? 'bun install' : 'npm install';

    // Static site / already previewable snapshot without needing a server
    let hasIndex = false;
    try {
      const rootEntries = await workspace.list('/');
      hasIndex = rootEntries.some((e) => e.type === 'file' && /^index\.html?$/i.test(e.name));
    } catch { /* ignore */ }

    const needsRun = Boolean(pkg && devCommand);
    if (!needsRun) {
      setPreview((p) => ({ ...p, mode: 'snapshot', runPhase: 'idle', runMessage: null, devError: null }));
      await syncPreview();
      if (!hasIndex) {
        toast('No runnable project command detected. Showing snapshot preview if available; set a project root or use Terminal.', 'info');
      } else {
        toast('Static project ready in snapshot preview.', 'ok');
      }
      return;
    }

    if (!canBridge) {
      setPreview((p) => ({ ...p, runPhase: 'error', runMessage: 'Connect the local bridge so SZRAI can install and run this project.' }));
      setRail('files');
      toast('Connect the local bridge so SZRAI can run this project automatically.', 'error');
      return;
    }

    try {
      if (!hasNodeModules) {
        setPreview((p) => ({ ...p, devBusy: true, runPhase: 'installing', runMessage: `Installing dependencies (${installCommand})…`, devError: null }));
        const res = await fetch(`${bridgeUrl}/run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
          body: JSON.stringify({ command: installCommand, cwd: project.workdir || '/', timeoutMs: 600000 }),
        });
        const json: any = await res.json().catch(() => ({}));
        if (!res.ok || json.error) throw new Error(json.error || `Install failed (HTTP ${res.status})`);
        if (Number(json.code) !== 0) {
          const tail = String(json.stderr || json.stdout || '').slice(-1200);
          throw new Error(`Dependency install failed (exit ${json.code}).${tail ? `\n${tail}` : ''}`);
        }
        toast('Dependencies installed.', 'ok');
      }

      setPreview((p) => ({ ...p, mode: 'dev', devBusy: true, runPhase: 'starting', runMessage: `Starting ${devCommand}…`, devError: null }));
      if (activeProjectId) patchProject(activeProjectId, { previewMode: 'dev' });

      const devPort = Number.isInteger(project.devPort) && (project.devPort as number) >= 1 && (project.devPort as number) <= 65535 ? (project.devPort as number) : settings.devPort;
      const command = /^(npm run dev|npm start|pnpm dev|pnpm start|yarn dev|yarn start|bun dev|bun start)(?:\s|$)/i.test(devCommand) && !/(?:^|\s)--port(?:=|\s)/.test(devCommand)
        ? `${devCommand}${devCommand.includes(' -- ') ? '' : ' --'} --port ${devPort}`
        : devCommand;

      const res = await fetch(`${bridgeUrl}/dev/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
        body: JSON.stringify({ command, cwd: project.workdir || '/', projectId, env: settings.envVars ?? {} }),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok || json.error) throw new Error(json.error || `HTTP ${res.status}`);
      if (activeProjectIdRef.current === projectId) {
        setPreview((p) => ({
          ...p,
          mode: 'dev',
          devBusy: false,
          devRunning: true,
          devUrl: json.url || project.devUrl || settings.devUrl,
          devLogs: json.logs ?? [],
          devError: null,
          runPhase: 'running',
          runMessage: json.url ? `Running at ${json.url}` : 'Dev server started. Set the preview URL if it was not detected.',
        }));
      }
      if (projectId) {
        patchProject(projectId, {
          previewMode: 'dev',
          devUrl: json.url || project.devUrl || settings.devUrl,
          devPort: Number.isInteger(json.port) ? json.port : devPort,
          devCommand,
        });
      }
      if (json.hint) toast(json.hint, 'info'); else toast(`Project running${json.url ? ` at ${json.url}` : ''}`, 'ok');
    } catch (err: any) {
      const message = err?.message || String(err);
      if (activeProjectIdRef.current === projectId) {
        setPreview((p) => ({ ...p, devBusy: false, devRunning: false, devError: message, runPhase: 'error', runMessage: message }));
      }
      toast(message, 'error');
    }
  }, [activeProjectId, projects, workspace, settings.bridgeUrl, settings.bridgeToken, settings.devCommand, settings.devPort, settings.devUrl, syncPreview, patchProject, toast]);

  useEffect(() => {
    if (!workspace || !activeProjectId) return;
    const key = `${activeProjectId}:${activeProject?.workdir || '/'}`;
    if (preview.syncing || preview.devBusy || preview.devRunning) return;
    if (!preview.canAutoRun || !preview.needsDevServer) return;
    if (workspace.kind !== 'bridge') return;
    if (autoRunKeyRef.current === key) return;
    autoRunKeyRef.current = key;
    void autoRunProject();
  }, [workspace, activeProjectId, activeProject?.workdir, preview.syncing, preview.devBusy, preview.devRunning, preview.canAutoRun, preview.needsDevServer, autoRunProject]);

  const stopDev = useCallback(async () => {
    const projectId = activeProjectId;
    const bridgeUrl = (activeProject?.bridgeUrl || settings.bridgeUrl).replace(/\/+$/, '');
    const bridgeToken = activeProject?.bridgeToken || settings.bridgeToken;
    try {
      await fetch(`${bridgeUrl}/dev/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
        body: JSON.stringify({ projectId }),
      });
    } catch {
      /* ignore */
    }
    if (activeProjectIdRef.current === projectId) {
      setPreview((p) => ({ ...p, devRunning: false, devLogs: [] }));
    }
  }, [activeProject, activeProjectId, settings.bridgeUrl, settings.bridgeToken]);

  useEffect(() => {
    if (preview.mode !== 'dev' || !(workspace instanceof BridgeWorkspace)) return;
    const bridgeUrl = (activeProject?.bridgeUrl || settings.bridgeUrl).replace(/\/+$/, '');
    const bridgeToken = activeProject?.bridgeToken || settings.bridgeToken;
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch(`${bridgeUrl}/dev/status`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-bridge-token': bridgeToken },
          body: JSON.stringify({ projectId: activeProjectId }),
        });
        const json: any = await res.json();
        if (!alive || !res.ok) return;
        setPreview((p) => ({
          ...p,
          devRunning: !!json.running,
          devLogs: json.logs?.length ? json.logs : p.devLogs,
          ...(json.url ? { devUrl: json.url } : {}),
        }));
      } catch {
        /* offline */
      }
    };
    void poll();
    const timer = window.setInterval(poll, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [preview.mode, workspace, activeProject, activeProjectId, settings.bridgeUrl, settings.bridgeToken]);

  const refreshPreview = useCallback(() => {
    if (preview.mode === 'dev') {
      setPreview((p) => ({ ...p, nonce: p.nonce + 1 }));
    } else {
      void syncPreview();
    }
  }, [preview.mode, syncPreview]);

  const openExternal = useCallback(() => {
    const url = preview.mode === 'snapshot'
      ? previewUrl(activeProjectId, preview.nonce)
      : preview.devUrl;
    window.open(url, '_blank', 'noopener');
  }, [activeProjectId, preview.mode, preview.devUrl, preview.nonce]);

  /* ---------------------------------------------------------- checkpoints */

  const restore = useCallback(
    async (checkpoint: Checkpoint) => {
      if (!workspace) return;
      try {
        const result = await restoreCheckpoint(workspace, checkpoint);
        setTreeToken((t) => t + 1);
        schedulePreview();
        toast(`Restored ${result.length} path${result.length === 1 ? '' : 's'}`, 'ok');
      } catch (err: any) {
        toast(`Restore failed: ${err?.message || err}`, 'error');
      }
    },
    [workspace, schedulePreview, toast],
  );

  const createTake = useCallback(
    async (requestedName: string) => {
      if (!activeProjectId && !seezrrSessions.length) {
        toast('Link a project or create a seezrr chat before saving a take.', 'error');
        return;
      }
      if (running) {
        toast('Wait for the current agent run to finish before saving a take.', 'error');
        return;
      }
      if (editorRef.current.dirty) {
        toast('Save or discard the open editor changes before saving a take.', 'error');
        return;
      }
      let take: Take;
      try {
        take = buildTakeSnapshot(requestedName);
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), 'error');
        return;
      }

      setTakeBusy(true);
      try {
        const { downloadError } = await saveTakeSnapshot(take, true);
        if (downloadError) {
          toast(`Take saved locally, but download failed: ${downloadError}`, 'error');
        } else {
          toast(
            `Saved "${take.name}" locally with ${take.sessions.length} chat${take.sessions.length === 1 ? '' : 's'} and ${take.milestones.length} code milestone${take.milestones.length === 1 ? '' : 's'}.`,
            'ok',
          );
        }
      } catch (error) {
        toast(`Could not save take: ${error instanceof Error ? error.message : String(error)}`, 'error');
      } finally {
        setTakeBusy(false);
      }
    },
    [activeProjectId, buildTakeSnapshot, running, saveTakeSnapshot, seezrrSessions.length, toast],
  );

  const exportTake = useCallback(
    async (summary: TakeSummary) => {
      try {
        const take = await loadTake(summary.id);
        downloadTake(take);
      } catch (error) {
        toast(`Could not export take: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    },
    [toast],
  );

  const linkProjectForTake = useCallback(
    async (takeProject: TakeProject): Promise<string | null> => {
      const byName = projects.find((p) => p.name === takeProject.name);
      if (byName) {
        if (window.confirm(`Project "${takeProject.name}" is already linked as "${byName.name}". Use it for restoring "${takeProject.name}" from this take?`)) {
          return byName.id;
        }
        return null;
      }
      if (!window.confirm(`Take requires project "${takeProject.name}". Link a local folder for it now?`)) return null;
      const handle = await pickDirectory();
      if (!handle) return null;
      const permitted = await ensurePermission(handle);
      if (!permitted) {
        toast(`Folder access for "${handle.name}" was not granted.`, 'error');
        return null;
      }
      const ws = new BrowserWorkspace(handle, handle.name);
      await ws.list('/');
      const project: WorkspaceProject = {
        id: uid('project'),
        name: takeProject.name || handle.name,
        kind: 'browser',
        previewMode: settings.previewMode,
        devCommand: settings.devCommand,
        devPort: settings.devPort,
        devUrl: settings.devUrl,
        createdAt: Date.now(),
      };
      await idbSet(`project-root:${project.id}`, handle);
      setProjects((prev) => {
        const next = uniqueProjectPreviews([...prev, project], settings);
        saveProjects(next);
        return next;
      });
      return project.id;
    },
    [projects, settings, toast],
  );

  const restoreSavedTake = useCallback(
    async (summary: TakeSummary) => {
      if (running) {
        toast('Wait for the current agent run to finish before restoring a take.', 'error');
        return;
      }
      if (editorRef.current.dirty) {
        toast('Save or discard the open editor changes before restoring a take.', 'error');
        return;
      }

      setTakeBusy(true);
      try {
        const take = await loadTake(summary.id);
        const projectIdsWithMilestones = [...new Set(take.milestones.map((m) => m.projectId).filter(Boolean))];
        if (!projectIdsWithMilestones.length) {
          toast('This take has no code milestones to restore.', 'info');
          return;
        }

        const projectIdMap = new Map<string, string>(); // take projectId -> local projectId
        const localProjectsById = new Map(projects.map((p) => [p.id, p]));
        const localProjectsByName = new Map(projects.map((p) => [p.name, p]));

        for (const takeProjectId of projectIdsWithMilestones) {
          if (localProjectsById.has(takeProjectId)) {
            projectIdMap.set(takeProjectId, takeProjectId);
            continue;
          }
          const takeProject = take.projects.find((p) => p.id === takeProjectId) || {
            id: takeProjectId,
            name: take.projectNames?.[projectIdsWithMilestones.indexOf(takeProjectId)] || 'Project',
            kind: 'browser' as const,
            createdAt: Date.now(),
          };
          const byName = localProjectsByName.get(takeProject.name);
          if (byName) {
            if (window.confirm(`Take project "${takeProject.name}" is not linked by id, but a project with the same name is linked. Use "${byName.name}" for restore?`)) {
              projectIdMap.set(takeProjectId, byName.id);
              continue;
            }
          }
          const linkedId = await linkProjectForTake(takeProject);
          if (linkedId) {
            projectIdMap.set(takeProjectId, linkedId);
            localProjectsById.set(linkedId, projects.find((p) => p.id === linkedId) || { ...takeProject, id: linkedId } as WorkspaceProject);
          }
        }

        const restorableProjectIds = projectIdsWithMilestones.filter((id) => projectIdMap.has(id));
        if (!restorableProjectIds.length) {
          toast('No linked projects were selected for restore.', 'error');
          return;
        }

        const totalFiles = new Set(
          take.milestones
            .filter((m) => projectIdMap.has(m.projectId))
            .map((m) => `${projectIdMap.get(m.projectId)}:${m.path}`),
        ).size;
        if (
          !window.confirm(
            `Restore ${totalFiles} tracked file${totalFiles === 1 ? '' : 's'} across ${restorableProjectIds.length} project${restorableProjectIds.length === 1 ? '' : 's'} from "${take.name}"? Only paths recorded in this take will be replaced.`,
          )
        ) {
          return;
        }

        let restoredTotal = 0;
        const allFailed: string[] = [];
        const restoredByLocalProject = new Map<string, { restoredPaths: Set<string>; milestones: TakeMilestone[] }>();

        for (const takeProjectId of restorableProjectIds) {
          const localProjectId = projectIdMap.get(takeProjectId)!;
          const milestones = take.milestones.filter((m) => m.projectId === takeProjectId);
          if (!milestones.length) continue;

          let ws: Workspace | null = null;
          if (localProjectId === activeProjectId && workspace) {
            ws = workspace;
          } else {
            try {
              ws = await resolveSeezrrWorkspace(localProjectId);
            } catch (error) {
              allFailed.push(`${localProjectId}: ${error instanceof Error ? error.message : String(error)}`);
              continue;
            }
          }
          if (!ws) continue;

          try {
            const projectTake: Take = { ...take, milestones };
            const result = await restoreTakeCode(ws, projectTake);
            restoredTotal += result.restored;
            for (const fail of result.failed) allFailed.push(fail);
            restoredByLocalProject.set(localProjectId, {
              restoredPaths: new Set(result.restoredPaths),
              milestones: milestones.map((m) => ({ ...m, projectId: localProjectId })),
            });
          } catch (error) {
            allFailed.push(`${localProjectId}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }

        // Update in-memory changes for active project if restored
        if (activeProjectId && restoredByLocalProject.has(activeProjectId)) {
          const info = restoredByLocalProject.get(activeProjectId)!;
          const snapshotsByPath = new Map<string, TakeMilestone>();
          for (const milestone of [...info.milestones].sort((a, b) => a.at - b.at)) {
            if (info.restoredPaths.has(milestone.path)) snapshotsByPath.set(milestone.path, milestone);
          }
          setChanges((previous) =>
            previous.flatMap((change) => {
              if (change.projectId && change.projectId !== activeProjectId) return [change];
              const snapshot = snapshotsByPath.get(change.path);
              if (!snapshot) return [change];
              const after = snapshot.after;
              if ((change.before ?? null) === (after ?? null)) return [];
              let added = 0;
              let removed = 0;
              for (const row of diffLines(change.before ?? '', after ?? '')) {
                if (row.type === 'add') added += 1;
                else if (row.type === 'del') removed += 1;
              }
              return [{ ...change, after, added, removed, at: Date.now(), projectId: activeProjectId }];
            }),
          );
          const currentPath = editorRef.current.path;
          const latest = currentPath ? snapshotsByPath.get(currentPath) : undefined;
          if (currentPath && latest) {
            if (latest.after === null) {
              setEditor({ path: null, content: '', savedContent: '', dirty: false, loading: false, saving: false });
            } else {
              setEditor((previous) =>
                previous.path === currentPath
                  ? { ...previous, content: latest.after!, savedContent: latest.after!, dirty: false }
                  : previous,
              );
            }
          }
        }

        setTreeToken((token) => token + 1);
        schedulePreview();

        if (allFailed.length) {
          toast(
            `Restored ${restoredTotal} tracked file${restoredTotal === 1 ? '' : 's'}; ${allFailed.length} failed: ${allFailed.slice(0, 2).join('; ')}`,
            'error',
          );
        } else {
          toast(`Restored ${restoredTotal} tracked file${restoredTotal === 1 ? '' : 's'} from "${take.name}".`, 'ok');
        }
      } catch (error) {
        toast(`Could not restore take: ${error instanceof Error ? error.message : String(error)}`, 'error');
      } finally {
        setTakeBusy(false);
      }
    },
    [activeProjectId, linkProjectForTake, projects, resolveSeezrrWorkspace, running, schedulePreview, toast, workspace],
  );

  const deleteSavedTake = useCallback(
    async (summary: TakeSummary) => {
      if (!window.confirm(`Delete take "${summary.name}"? This cannot be undone.`)) return;
      setTakeBusy(true);
      try {
        await deleteTakeData(summary.id);
        setTakes((prev) => prev.filter((t) => t.id !== summary.id));
        toast(`Deleted take "${summary.name}".`, 'ok');
      } catch (error) {
        toast(`Could not delete take: ${error instanceof Error ? error.message : String(error)}`, 'error');
      } finally {
        setTakeBusy(false);
      }
    },
    [toast],
  );

  /* ------------------------------------------------ review + revert files */

  const revertChange = useCallback(
    async (change: FileChange) => {
      if (!workspace) return;
      try {
        if (change.before === null) await workspace.remove(change.path);
        else await workspace.write(change.path, change.before);
      } catch (err: any) {
        toast(`Revert failed for ${change.path}: ${err?.message || err}`, 'error');
        return;
      }

      setChanges((prev) => prev.filter((item) => item.id !== change.id));
      sessionBeforeRef.current.delete(`${change.sessionId}:${change.path}`);

      const current = editorRef.current;
      if (current.path === change.path) {
        if (current.dirty) {
          toast(`Reverted ${change.path} on disk — your editor still has unsaved edits.`, 'error');
        } else if (change.before === null) {
          setEditor({ path: null, content: '', savedContent: '', dirty: false, loading: false, saving: false });
        } else {
          setEditor((prev) =>
            prev.path === change.path
              ? { ...prev, content: change.before!, savedContent: change.before!, dirty: false }
              : prev,
          );
        }
      }

      setTreeToken((t) => t + 1);
      schedulePreview();
      toast(`Reverted ${change.path}`, 'ok');
    },
    [workspace, schedulePreview, toast],
  );

  const revertAllChanges = useCallback(async () => {
    const list = changes.filter((change) => change.sessionId === activeSessionId);
    if (!workspace || !list.length) return;
    if (
      !window.confirm(
        `Revert ${list.length} file${list.length === 1 ? '' : 's'} to the state before the agent changed them?`,
      )
    ) {
      return;
    }

    let reverted = 0;
    const failed: string[] = [];
    for (const change of list) {
      try {
        if (change.before === null) await workspace.remove(change.path);
        else await workspace.write(change.path, change.before);
        sessionBeforeRef.current.delete(`${change.sessionId}:${change.path}`);
        reverted += 1;
      } catch {
        failed.push(change.path);
      }
    }

    setChanges((prev) => prev.filter((change) => !list.some((item) => item.id === change.id)));

    const current = editorRef.current;
    const openEntry = current.path ? list.find((change) => change.path === current.path) : undefined;
    if (openEntry && !current.dirty && openEntry.before !== null) {
      setEditor((prev) =>
        prev.path === openEntry.path
          ? { ...prev, content: openEntry.before!, savedContent: openEntry.before!, dirty: false }
          : prev,
      );
    }

    setTreeToken((t) => t + 1);
    schedulePreview();
    if (failed.length) {
      toast(`Reverted ${reverted}, ${failed.length} failed: ${failed.slice(0, 2).join(', ')}`, 'error');
    } else {
      toast(`Reverted ${reverted} file${reverted === 1 ? '' : 's'}`, 'ok');
    }
  }, [changes, activeSessionId, workspace, schedulePreview, toast]);

  /* ------------------------------------------------------------ compaction */

  const compactThread = useCallback(async () => {
    if (running) {
      toast('Wait for the current run to finish, then compact.', 'error');
      return;
    }
    if (!active) {
      toast('Add an API key before compacting.', 'error');
      return;
    }
    if (messages.length < 4) {
      toast('This thread is short enough already — nothing to compact.', 'error');
      return;
    }

    const startedAt = Date.now();
    const source = session;
    runActiveRef.current = true;
    setRunning(true);
    setProgress({
      phase: 'preparing',
      label: 'Compacting the thread',
      detail: `${messages.length} messages`,
      step: 0,
      maxSteps: 1,
      startedAt,
    });
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await summarizeConversation({
        settings,
        messages,
        signal: controller.signal,
        onAttempt: (attempt) => {
          setProgress({
            phase: attempt.error ? 'retrying' : 'connecting',
            label: attempt.error
              ? `Trying another provider after ${attempt.connection.label} failed`
              : `Summarizing with ${attempt.connection.label}`,
            detail: attempt.error ? attempt.error.split('\n')[0].slice(0, 120) : attempt.connection.model,
            step: 1,
            maxSteps: 1,
            provider: attempt.connection.label,
            startedAt,
          });
        },
      });

      const created = newSession(
        `Compacted · ${(source?.title ?? 'thread').replace(/^Compacted · /, '').slice(0, 34)}`,
      );
      created.projectId = source?.projectId ?? activeProjectId ?? undefined;
      created.messages = [
        {
          id: uid('msg'),
          role: 'user',
          content: `Handoff brief from an earlier thread. The full conversation was compacted, so this is the context to continue from:\n\n${result.summary}`,
          createdAt: Date.now(),
        },
      ];
      setSessions((prev) => [...prev, created]);
      setActiveSessionId(created.id);
      toast(`Compacted ${messages.length} messages into a fresh thread`, 'ok');
    } catch (err: any) {
      const message = err?.message || String(err);
      if (err?.name !== 'AbortError' && !/aborted/i.test(message)) {
        toast(`Compaction failed: ${message.split('\n')[0]}`, 'error');
      }
    } finally {
      runActiveRef.current = false;
      setRunning(false);
      setProgress(null);
      abortRef.current = null;
    }
  }, [running, active, messages, session, settings, toast, activeProjectId]);

  /* -------------------------------------------------------------- wipe */

  const wipe = useCallback(async () => {
    if (!window.confirm('Delete all local SZRAI data — keys, chats, takes, code milestones, learned preferences and saved folders? Project milestone files in linked workspaces and downloaded takes are not deleted. This cannot be undone.')) {
      return;
    }
    resetAllStorage();
    clearSessionStorage();
    try {
      await Promise.all([
        idbDel('root-handle'),
        ...projects.map((project) => idbDel(`project-root:${project.id}`)),
        clearAllTakeData(),
        clearLearningState(),
      ]);
    } catch (error) {
      toast(`Could not remove all saved takes: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((reg) => reg.unregister()));
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    } catch {
      /* ignore */
    }
    location.reload();
  }, [projects, toast]);

  /* ----------------------------------------------------------- persistence */

  useEffect(() => {
    const timer = window.setTimeout(() => saveSettings(settings), 400);
    return () => window.clearTimeout(timer);
  }, [settings]);

  useEffect(() => {
    const timer = window.setTimeout(() => saveSessions(sessions), 900);
    return () => window.clearTimeout(timer);
  }, [sessions]);

  useEffect(() => {
    const timer = window.setTimeout(() => saveSeezrrSessions(seezrrSessions), 300);
    return () => window.clearTimeout(timer);
  }, [seezrrSessions]);

  useEffect(() => {
    if (activeSeezrrSessionId) saveActiveSeezrrSessionId(activeSeezrrSessionId);
  }, [activeSeezrrSessionId]);

  useEffect(() => {
    if (!activeProjectId || changesProjectId !== activeProjectId) return;
    const timer = window.setTimeout(() => {
      void idbSetStrict(`file-changes:${activeProjectId}`, changes).catch((error) => {
        toast(`Could not save code milestones: ${error instanceof Error ? error.message : String(error)}`, 'error');
      });
      if (workspace) {
        void writeProjectMilestones(workspace, activeProjectId, changes, activeProject?.name || workspace.label).catch((error) => {
          toast(`Could not save project milestone files: ${error instanceof Error ? error.message : String(error)}`, 'error');
        });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [activeProject?.name, activeProjectId, changes, changesProjectId, toast, workspace]);

  useEffect(() => {
    if (activeProjectId && changesProjectId !== activeProjectId) return;
    if (!activeProjectId && !seezrrSessions.length) return;
    autoSavePendingRef.current = true;
    const savePendingTake = () => {
      autoSaveTimerRef.current = null;
      if (!autoSavePendingRef.current) return;
      autoSavePendingRef.current = false;
      void autoSaveTakeRef.current?.();
    };

    if (autoSaveTimerRef.current !== null && !running) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (autoSaveTimerRef.current === null) {
      autoSaveTimerRef.current = window.setTimeout(savePendingTake, running ? 1000 : 120);
    }
  }, [
    activeProjectId,
    activeSessionId,
    changes,
    changesProjectId,
    projectSessions,
    running,
    seezrrSessions,
    workspace,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => saveProjects(projects), 400);
    return () => window.clearTimeout(timer);
  }, [projects]);

  useEffect(() => {
    const project = activeProject;
    setPreview((previous) => ({
      ...previous,
      mode: project?.previewMode ?? settings.previewMode,
      devUrl: project?.devUrl ?? settings.devUrl,
      syncing: false,
      count: 0,
      bytes: 0,
      error: null,
      nonce: previous.nonce + 1,
      devRunning: false,
      devBusy: false,
      devLogs: [],
      devError: null,
    }));
  }, [activeProjectId]);

  useEffect(() => {
    setPreview((previous) => ({
      ...previous,
      mode: activeProject?.previewMode ?? settings.previewMode,
      devUrl: activeProject?.devUrl ?? settings.devUrl,
    }));
  }, [activeProject?.previewMode, activeProject?.devUrl, settings.previewMode, settings.devUrl]);

  /* -------------------------------------------------------------- hotkeys */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (mod && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setStageOpen((v) => !v);
        return;
      }
      if (!typing && event.key === 'Tab' && event.shiftKey) {
        event.preventDefault();
        setMode((m) => (m === 'build' ? 'plan' : 'build'));
        return;
      }
      if (event.key === 'Escape') {
        if (paletteOpen) {
          setPaletteOpen(false);
          return;
        }
        if (settingsOpen) {
          setSettingsOpen(false);
          return;
        }
        if (running) stop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteOpen, settingsOpen, running, stop]);

  /* -------------------------------------------------------------- palette */

  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [
      { id: 'new', label: 'New thread', hint: 'fresh context', icon: 'plus', group: 'Thread', run: newThread },
      { id: 'takes', label: 'Open takes', hint: 'save, restore, export snapshots', icon: 'camera', group: 'Project', run: () => setTakesOpen(true) },
      { id: 'learning', label: 'Open learning', hint: 'view and teach saved preferences', icon: 'sparkles', group: 'App', run: () => setRail('learning') },
      { id: 'collaboration', label: 'Open collaboration', hint: 'live LAN room and review branches', icon: 'git', group: 'Project', run: () => setRail('collaboration') },
      { id: 'plan', label: mode === 'plan' ? 'Switch to build mode' : 'Switch to plan mode', hint: 'shift+tab', icon: 'layers', group: 'Agent', run: () => setMode((m) => (m === 'build' ? 'plan' : 'build')) },
      { id: 'mesh', label: 'Open provider mesh', hint: 'keys, models, health', icon: 'mesh', group: 'Panel', run: () => setRail('mesh') },
      { id: 'test', label: 'Test every provider', hint: 'reachability + auth + model', icon: 'zap', group: 'Mesh', run: () => void testAll() },
      { id: 'folder', label: 'Open a folder', hint: 'File System Access API', icon: 'folder', group: 'Workspace', run: () => void pickFolder() },
      { id: 'bridge', label: 'Connect the local bridge', hint: 'shell + dev servers', icon: 'terminal', group: 'Workspace', run: () => void connectBridge() },
      { id: 'preview', label: stageOpen ? 'Hide preview' : 'Show preview', hint: 'ctrl+b', icon: 'panelRight', group: 'View', run: () => setStageOpen((v) => !v) },
      { id: 'refresh', label: 'Refresh preview snapshot', icon: 'refresh', group: 'View', run: refreshPreview },
      { id: 'settings', label: 'Open settings', icon: 'gear', group: 'App', run: () => setSettingsOpen(true) },
      { id: 'clear', label: 'Clear this thread', icon: 'trash', group: 'Thread', run: clearThread },
      {
        id: 'compact',
        label: 'Compact this thread',
        hint: 'summarize, then continue in a fresh thread',
        icon: 'layers',
        group: 'Thread',
        run: () => void compactThread(),
      },
      { id: 'wipe', label: 'Wipe all local data', hint: 'destructive', icon: 'alert', group: 'App', run: () => void wipe() },
    ];

    if (checkpoints.length) {
      list.splice(2, 0, {
        id: 'restore',
        label: `Restore checkpoint: ${checkpoints[0].label}`,
        hint: 'undo the last agent edits',
        icon: 'undo',
        group: 'Checkpoints',
        run: () => void restore(checkpoints[0]),
      });
    }

    const sessionChanges = changes.filter((change) => change.sessionId === activeSessionId);
    if (sessionChanges.length) {
      list.splice(2, 0, {
        id: 'changes',
        label: `Review ${sessionChanges.length} changed file${sessionChanges.length === 1 ? '' : 's'}`,
        hint: 'diff + one-click revert',
        icon: 'diff',
        group: 'Review',
        run: () => {
          setStageOpen(true);
          setStageTab('changes');
        },
      });
    }

    for (const conn of settings.connections) {
      if (!hasKey(conn)) continue;
      list.push({
        id: `model-${conn.id}`,
        label: `Use ${conn.model}`,
        hint: conn.label,
        icon: 'code',
        group: 'Model',
        run: () => patchSettings({ activeId: conn.id }),
      });
    }

    return list;
  }, [
    mode,
    newThread,
    testAll,
    pickFolder,
    connectBridge,
    stageOpen,
    refreshPreview,
    clearThread,
    wipe,
    checkpoints,
    restore,
    changes,
    activeSessionId,
    compactThread,
    settings.connections,
    patchSettings,
  ]);

  const enhanceVoiceTranscript = useCallback(
    async (raw: string): Promise<string> => {
      const text = raw.replace(/\s+/g, ' ').trim();
      if (!text) return raw;

      const chain = buildChain(settings).filter((c) => isUsable(c));
      const primary = chain[0] || settings.connections.find((c) => isUsable(c));
      if (!primary) return raw;
      // Dahl can include reasoning/thought text with its answer; prefer another model for polishing.
      const connection =
        primary.providerId === 'dahl'
          ? chain.find((c) => c.providerId !== 'dahl') || settings.connections.find((c) => isUsable(c) && c.providerId !== 'dahl') || primary
          : primary;

      try {
        const config = {
          ...configFor(connection, settings),
          temperature: 0.2,
          maxTokens: Math.max(256, Math.min(settings.maxTokens || 1024, 1024)),
        };
        const system = [
          'You clean up dictated speech transcripts for a coding/chat input box.',
          'Rewrite the text to be clear and professional while preserving the speaker’s meaning and intent.',
          'Remove filler words (um, uh, ah, like, you know), fix punctuation/capitalization, and correct obvious transcription mistakes from context.',
          'Do not answer the request, do not add explanations, and do not invent details.',
          'Return only the cleaned transcript.',
        ].join(' ');
        const result = await streamChat({
          settings: config,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: `Clean this transcript:\n${text}` },
          ],
          tools: [],
          signal: AbortSignal.timeout(30000),
          handlers: {},
        });
        const rawOut = (result.text || '').trim();
        const cleaned = connection.providerId === 'dahl' ? stripThoughtMarkup(rawOut).trim() : rawOut;
        return cleaned || raw;
      } catch {
        return raw;
      }
    },
    [settings],
  );

  /* ---------------------------------------------------------------- render */

  return (
    <div className="app">
      <TopBar
        workspaceLabel={workspace?.label}
        workspaceKind={workspace?.kind}
        hasWorkspace={!!workspace}
        settings={settings}
        active={active}
        stageOpen={stageOpen}
        onOpenFiles={() => setRail('files')}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenMesh={() => setRail('mesh')}
        onSetActive={(id) => patchSettings({ activeId: id })}
        onToggleAutoRoute={() => patchSettings({ autoRoute: !settings.autoRoute })}
        onToggleStage={() => setStageOpen((v) => !v)}
        onNewChat={newThread}
      />

      <div
        className={`shell ${rail ? 'rail-open' : ''} ${stageOpen ? 'stage-open' : ''}`}
        style={
          {
            '--side-width': `${sideWidth}px`,
            '--stage-width': `${stageWidth}px`,
            '--rail-width': `${railWidth}px`,
          } as CSSProperties
        }
      >
        <nav className="rail">
          {RAIL_ITEMS.map((item) => (
            <button
              key={item.id}
              className={`rail-btn ${rail === item.id ? 'active' : ''}`}
              onClick={() => setRail((current) => (current === item.id ? null : item.id))}
              title={item.label}
            >
              <Icon name={item.icon} size={17} />
              <span>{item.label}</span>
            </button>
          ))}
          <div className="rail-spacer" />
          <button className="rail-btn" onClick={() => setPaletteOpen(true)} title="Command palette">
            <Icon name="command" size={17} />
            <span>Commands</span>
          </button>
          <button className="rail-btn" onClick={() => setSettingsOpen(true)} title="Settings">
            <Icon name="gear" size={17} />
            <span>Settings</span>
          </button>
        </nav>

        {rail && (
          <aside className="side">
            {rail === 'files' && (
              <FilesPanel
                workspace={workspace}
                connecting={wsState === 'connecting'}
                permissionNeeded={permissionNeeded}
                error={wsError}
                fileIndex={fileIndex}
                activePath={editor.path ?? undefined}
                token={treeToken}
                onPickFolder={pickFolder}
                onConnectBridge={connectBridge}
                onOpenFile={openFile}
                onRefresh={() => {
                  setTreeToken((t) => t + 1);
                  void syncPreview();
                }}
                onOpenSettings={() => setSettingsOpen(true)}
                projects={projects}
                activeProjectId={activeProjectId}
                onSelectProject={(id) => void selectProject(id)}
              />
            )}
            {rail === 'mesh' && (
              <MeshPanel
                settings={settings}
                reports={reports}
                testing={testing}
                activeProviderIds={activeProviderIds}
                onUpdate={updateConnection}
                onAdd={addConnection}
                onRemove={removeConnection}
                onTest={testConnection}
                onTestAll={testAll}
                onFetchModels={fetchModels}
                onCloneModel={addModelVariant}
                onSetActive={(id) => patchSettings({ activeId: id })}
                onReorder={reorderConnection}
                onToggleAutoRoute={() => patchSettings({ autoRoute: !settings.autoRoute })}
                mediaTesting={{}}
                onTestAllMedia={() => {}}
                onTestMedia={() => {}}
              />
            )}
            {rail === 'history' && (
              <HistoryPanel
                sessions={projectSessions}
                activeId={activeSessionId}
                onSelect={setActiveSessionId}
                onNew={newThread}
                onDelete={deleteThread}
              />
            )}
            {rail === 'seezrr' && (
              <SeezrrPanel
                settings={settings}
                projects={projects}
                resolveProjectWorkspace={resolveSeezrrWorkspace}
                sessions={seezrrSessions}
                activeSession={seezrrSession}
                onSelectSession={setActiveSeezrrSessionId}
                onNewSession={newSeezrrChat}
                onUpdateMessages={updateSeezrrMessages}
                activeProjectId={activeProjectId}
                onSendToProjectChat={() => {}}
                onSaveMedia={() => {}}
                workspaceReady={!!workspace}
              />
            )}
            {rail === 'collaboration' && (
              <CollaborationPanel
                key={activeProjectId || 'unlinked'}
                projectId={activeProjectId || 'unlinked'}
                projectName={activeProject?.name || workspace?.label || 'Project'}
                bridgeUrl={activeProject?.bridgeUrl || settings.bridgeUrl}
                bridgeToken={activeProject?.bridgeToken || settings.bridgeToken}
                changes={changesProjectId === activeProjectId ? changes : []}
                onMerged={refreshAfterCollaborationMerge}
              />
            )}
            {rail === 'learning' && (
              <LearningPanel
                key={learnSeed?.nonce ?? 0}
                state={learning}
                projectId={activeProjectId || null}
                projectName={activeProject?.name || workspace?.label || 'Project'}
                seed={learnSeed?.text}
                onAdd={(input) => void teachRule(input)}
                onRemove={(id) => void forgetRule(id)}
                onClear={() => void clearLearned()}
              />
            )}
          </aside>
        )}

        {rail && (
          <ResizeHandle
            panel="sidebar"
            label="Resize sidebar"
            value={sideWidth}
            min={220}
            max={sideMax}
            direction={1}
            onResize={(width) => setSideWidth(Math.round(width))}
          />
        )}

        <main className="main">
          <Chat
            messages={messages}
            running={running}
            progress={progress}
            queuedPrompts={queuedPrompts}
            hasWorkspace={!!workspace}
            workspaceLabel={workspace?.label}
            onConnect={() => setRail('files')}
            onSuggestion={(prompt) => void send(prompt, [])}
            onRemoveQueuedPrompt={removeQueuedPrompt}
            onSaveMedia={(media) => void saveGeneratedMedia(media)}
            onTeach={teachFromMessage}
            onBuildPlan={() => {
              setMode('build');
              void send('Implement the plan above, step by step. Verify as you go.', []);
            }}
          />

          <div className="dock">
            {checkpoints.length > 0 && (
              <div className="checkpoint-bar">
                <button className="checkpoint-main" onClick={() => setShowCheckpoints((v) => !v)}>
                  <Icon name="undo" size={12} />
                  {checkpoints.length} checkpoint{checkpoints.length === 1 ? '' : 's'}
                  <span>· last: {checkpoints[0].label.slice(0, 48)}</span>
                  <Icon name={showCheckpoints ? 'chevronUp' : 'chevronDown'} size={11} />
                </button>
                <button
                  className="chip-btn"
                  onClick={() => {
                    if (window.confirm(`Restore "${checkpoints[0].label}"? Files touched by the latest step will be reverted.`)) {
                      void restore(checkpoints[0]);
                    }
                  }}
                >
                  <Icon name="undo" size={11} /> undo last
                </button>
              </div>
            )}

            {showCheckpoints && checkpoints.length > 0 && (
              <div className="checkpoint-list">
                {checkpoints.map((checkpoint) => (
                  <div key={checkpoint.id} className="checkpoint-row">
                    <span className="checkpoint-when">
                      {new Date(checkpoint.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <span className="checkpoint-label">{checkpoint.label}</span>
                    <span className="checkpoint-count">{checkpoint.files.length} file(s)</span>
                    <button className="btn tiny" onClick={() => void restore(checkpoint)}>
                      restore
                    </button>
                  </div>
                ))}
              </div>
            )}

            {approval && (
              <div className="approval">
                <div className="approval-head">
                  <span className={`approval-icon ${approval.kind}`}>
                    <Icon
                      name={
                        approval.kind === 'command'
                          ? 'terminal'
                          : approval.kind === 'delete'
                            ? 'trash'
                            : approval.kind === 'subagent'
                              ? 'mesh'
                              : 'save'
                      }
                      size={14}
                    />
                  </span>
                  <div>
                    <strong>
                      {approval.title}
                      {approval.source === 'subagent' && <span className="approval-source">subagent</span>}
                    </strong>
                    <em>{approval.detail}</em>
                  </div>
                </div>

                {approval.command && <pre className="approval-cmd">$ {approval.command}</pre>}

                {approval.diff && (
                  <div className="approval-diff">
                    <DiffView
                      before={approval.diff.before}
                      after={approval.diff.after}
                      path={approval.diff.path}
                      compact
                    />
                  </div>
                )}

                <div className="approval-actions">
                  <button className="btn" onClick={() => decide(false)}>
                    Decline
                  </button>
                  <button className="btn primary" onClick={() => decide(true)}>
                    <Icon name="check" size={13} />
                    {approval.diff && approval.title.startsWith('Create ') ? 'Create file' : approval.diff ? 'Apply edit' : 'Approve'}
                  </button>
                </div>
              </div>
            )}

            {learningSuggestion && !running && (
              <div className="learn-suggestion">
                <Icon name="sparkles" size={13} />
                <span className="learn-suggestion-text">
                  Remember: <strong>{learningSuggestion}</strong>
                </span>
                <button
                  className="chip-btn"
                  onClick={() => {
                    void teachRule({ text: learningSuggestion, scope: 'global' });
                    setLearningSuggestion(null);
                  }}
                >
                  All projects
                </button>
                <button
                  className="chip-btn"
                  onClick={() => {
                    void teachRule({
                      text: learningSuggestion,
                      scope: 'project',
                      projectId: activeProjectId || undefined,
                      projectName: activeProject?.name || workspace?.label || 'Project',
                    });
                    setLearningSuggestion(null);
                  }}
                  disabled={!activeProjectId}
                >
                  This project
                </button>
                <button
                  className="icon-btn"
                  title="Dismiss"
                  onClick={() => setLearningSuggestion(null)}
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            )}

            {deploySuggest && workspace && !running && (
              <div className="deploy-suggest" role="status">
                <div className="deploy-suggest-copy">
                  <Icon name="rocket" size={14} />
                  <div>
                    <strong>Project ready to deploy?</strong>
                    <span>Ship it directly from SZRAI.</span>
                  </div>
                </div>
                <div className="deploy-suggest-actions">
                  <button className="btn tiny" onClick={() => setDeployModal({ open: true, provider: 'github-pages' })}>
                    <Icon name="github" size={13} /> Deploy to GitHub
                  </button>
                  <button className="btn tiny" onClick={() => setDeployModal({ open: true, provider: 'cloudflare-pages' })}>
                    <Icon name="cloud" size={13} /> Deploy to Cloudflare
                  </button>
                  <button className="icon-btn" title="Dismiss" onClick={() => setDeploySuggest(false)}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
              </div>
            )}

            <Composer
              running={running}
              mode={mode}
              files={fileIndex}
              activeLabel={active?.label}
              activeModel={active?.model}
              contextTokens={contextTokens}
              contextLimit={active?.contextWindow ?? 128000}
              onSend={(text, attachments, files) => void send(text, attachments, activeSessionId, false, files)}
              onStop={stop}
              onModeChange={setMode}
              onOpenModels={() => setRail('mesh')}
              onLearn={(text) => void teachRule({ text, scope: 'global' })}
              onAction={(action) => {
                if (action === 'clear') clearThread();
                if (action === 'compact') void compactThread();
                if (action === 'learn') setRail('learning');
              }}
              enhanceTranscript={enhanceVoiceTranscript}
            />
          </div>
        </main>

        {stageOpen && (
          <ResizeHandle
            panel="stage"
            label="Resize preview panel"
            value={stageWidth}
            min={320}
            max={stageMax}
            direction={-1}
            onResize={(width) => setStageWidth(Math.round(width))}
          />
        )}

        {stageOpen && (
          <Stage
            tab={stageTab}
            onTab={setStageTab}
            preview={preview}
            activeProjectId={activeProjectId}
            editor={editor}
            changes={changes.filter((change) => change.sessionId === activeSessionId)}
            milestoneChanges={changes}
            sessionTitles={Object.fromEntries(projectSessions.map((item) => [item.id, item.title]))}
            workspaceReady={!!workspace}
            onPickFolder={pickFolder}
            onRefresh={refreshPreview}
            workdir={activeProject?.workdir || '/'}
            projectRoots={projectRoots}
            bridge={activeProject ? { url: activeProject.bridgeUrl || settings.bridgeUrl, token: activeProject.bridgeToken || settings.bridgeToken } : null}
            devCommand={activeProject?.devCommand ?? settings.devCommand}
            envVars={settings.envVars}
            onWorkdirChange={(nextWorkdir) => {
              if (!activeProjectId) return;
              const normalized = nextWorkdir && nextWorkdir !== '/' ? normalizePath(nextWorkdir) : undefined;
              patchProject(activeProjectId, { workdir: normalized });
              setProjects((prev) => {
                const next = prev.map((p) => p.id === activeProjectId ? { ...p, workdir: normalized } : p);
                saveProjects(next);
                return next;
              });
              toast(normalized ? `Project root set to ${normalized}` : 'Project root set to workspace root', 'ok');
            }}
            onPreviewMode={(previewMode) => {
              setPreview((previous) => ({
                ...previous,
                mode: previewMode,
                ...(previewMode === 'snapshot' ? { syncing: true } : {}),
              }));
              if (activeProjectId) patchProject(activeProjectId, { previewMode });
              if (previewMode === 'snapshot') void syncPreview();
              if (previewMode === 'dev') setPreview((previous) => ({ ...previous, nonce: previous.nonce + 1 }));
            }}
            onStartDev={() => void startDev()}
            onStopDev={() => void stopDev()}
            onAutoRun={() => void autoRunProject()}
            onDevUrl={(devUrl) => {
              setPreview((previous) => ({ ...previous, devUrl }));
              if (activeProjectId) patchProject(activeProjectId, { devUrl });
            }}
            onOpenExternal={openExternal}
            onEditorChange={(content) =>
              setEditor((prev) => ({ ...prev, content, dirty: content !== prev.savedContent }))
            }
            onSave={() => void saveFile()}
            onCloseFile={closeFile}
            onOpenPath={(path) => void openFile(path)}
            onRevertChange={(change) => void revertChange(change)}
            onRevertAll={() => void revertAllChanges()}
            onClearChanges={() => clearChangesFor(activeSessionId)}
            onSendToAgent={(prompt) => void send(prompt, [], activeSessionId)}
            onDeploy={() => setDeployModal((d) => ({ ...d, open: true }))}
          />
        )}
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onPatch={patchSettings}
        workspace={workspace}
        onPickFolder={() => void pickFolder()}
        onConnectBridge={() => void connectBridge()}
        bridgeBusy={bridgeBusy}
        bridgeError={bridgeError}
        checkpoints={checkpoints.length}
        onClearCheckpoints={() => {
          setCheckpoints([]);
          toast('Checkpoints dropped');
        }}
        onWipe={() => void wipe()}
        onResetPrompt={() => patchSettings({ systemPrompt: DEFAULT_SYSTEM_PROMPT })}
        onOpenTakes={() => {
          setSettingsOpen(false);
          setTakesOpen(true);
        }}
        takesCount={takes.length}
      />

      <DeployModal
        open={deployModal.open}
        initialProvider={deployModal.provider}
        onClose={() => setDeployModal((d) => ({ ...d, open: false }))}
        settings={settings}
        onPatchSettings={patchSettings}
        workspaceLabel={workspace?.label || activeProject?.name}
        hasBridge={!!(settings.bridgeUrl && settings.bridgeToken && activeProject?.bridgeUrl && activeProject?.bridgeToken) || !!(settings.bridgeUrl && settings.bridgeToken)}
        onDeploy={(_provider, prompt) => {
          setDeploySuggest(false);
          void send(prompt, [], activeSessionId, false);
        }}
      />

      <TakesPopup
        open={takesOpen}
        onClose={() => setTakesOpen(false)}
        takes={takes}
        takeBusy={takeBusy || running}
        onSaveTake={(name) => void createTake(name)}
        onExportTake={(take) => void exportTake(take)}
        onRestoreTake={(take) => void restoreSavedTake(take)}
        onDeleteTake={(take) => void deleteSavedTake(take)}
      />

      <Palette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={commands} />

      <div className="toasts">
        {toasts.map((item) => (
          <div key={item.id} className={`toast ${item.tone}`}>
            <Icon name={item.tone === 'error' ? 'alert' : item.tone === 'ok' ? 'check' : 'info'} size={13} />
            <span>{item.text}</span>
          </div>
        ))}
      </div>

      {wsState === 'connecting' && (
        <div className="boot-overlay">
          <Logo size={28} />
          <Spinner size={16} />
          <span>connecting…</span>
        </div>
      )}
    </div>
  );
}
