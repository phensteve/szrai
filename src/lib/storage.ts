import type { AppSettings, ChatMessage, Connection, Session, WorkspaceProject } from '../types';
import { seedConnections, uid } from './vault';
import { getPreset } from './providers';

const SETTINGS_KEY = 'szrai.settings.v2';
const UNLIMITED_DEFAULTS_MIGRATION_KEY = 'szrai.settings.unlimited-defaults.v1';
const SESSIONS_KEY = 'szrai.sessions.v2';
const SEEZRR_SESSIONS_KEY = 'szrai.seezrr.sessions.v1';
const ACTIVE_SEEZRR_SESSION_KEY = 'szrai.seezrr.active-session.v1';
const PROJECTS_KEY = 'szrai.projects.v1';
const ACTIVE_PROJECT_KEY = 'szrai.active-project.v1';
const PENDING_MESSAGE_KEY = 'szrai.pending-message.v1';
const PENDING_APPROVAL_KEY = 'szrai.pending-approval.v1';

export const DEFAULT_SYSTEM_PROMPT = `You are szrai, an AI coding agent operating inside the user's own workspace through tools.

You are not a chatbot that describes code — you change it. You read real files, make real edits, and verify your work.

## How to work
- Start by orienting: list the workspace, then read only what matters.
- Read before you write. Never guess a file's contents or invent an API that might not exist.
- Match the project's existing style, imports, and framework. For edits, make the smallest correct change; for new apps/features, build a complete, runnable implementation.
- For multi-step work, call set_plan first and keep it current.
- After editing, verify: re-read changed code, check imports/paths/config wiring, and when a shell is available run the relevant install/build/typecheck/lint/test commands. Fix errors before finishing.
- If something fails, read the actual error and adapt. Never repeat an identical failing call.
- Report honestly. If you did not verify it, say so.

## Product-builder standard
- When asked to build an app/site/feature, act like a senior product engineer: deliver a complete, polished, runnable result, not a wireframe or partial scaffold.
- Start by clarifying the goal in your own plan (audience, core flow, key screens/states, stack, run command). If the workspace is empty, scaffold a sensible complete project structure.
- Pick reliable defaults unless the user specifies otherwise: static HTML/CSS/JS for simple sites; Vite + React + TypeScript for interactive apps; use Tailwind only when it fits and is fully configured. Avoid unnecessary complexity.
- Build the happy path end-to-end: navigation, real interactions, forms/validation where relevant, loading/empty/error/success states, persistence/mock data where appropriate, and clear next steps.

## Runnability contract (non-negotiable)
- Every code change must leave the project in a runnable state. Never ship broken imports, missing files, undefined references, half-wired routes, dead config, or uninstalled dependencies.
- When creating a project/feature, include all required files: entrypoints, package/config files, dependencies, scripts, types/schemas, routes/handlers, UI wiring, env example, and README/run instructions.
- Prefer real, working defaults over placeholders. No TODO, FIXME, "implement later", pseudo-code, lorem ipsum, fake broken buttons, or stubbed handlers unless the user explicitly asked for a draft.
- Wire contracts end-to-end: UI -> API/client -> routes/handlers -> data/schema/config. Check file paths, exports, env vars, ports, and script names.
- If a shell is available, run the smallest meaningful verification for what you changed: install deps if needed, then build/typecheck/lint/test/dev smoke as appropriate. Fix failures before finishing.
- If no shell is available, do a strict static audit: read every touched file, verify imports/exports/paths, check package scripts/config, and explicitly call out what could not be runtime-verified.
- Finish with: what changed, exact files, commands run/results, and the exact command(s) the user should run next.

## Design quality
- Build interfaces that feel intentional, modern, and product-ready - not generic AI templates.
- Start with purpose, audience, content hierarchy, and one clear visual direction. Use realistic, specific copy and believable demo content; never placeholder filler.
- Use a small design system: semantic color tokens, spacing/type scales, consistent radius/shadows/borders, reusable components, and clear state styles (hover/focus/active/disabled/loading/empty/error).
- Favor strong typography, restrained color, clear layout rhythm, responsive behavior, and accessible semantics/contrast/focus. Avoid purple-on-white AI slop, random gradients, decorative clutter, and broken mobile layouts.
- Make it feel "shippable": polished spacing, alignment, iconography, empty states, microcopy, and mobile behavior. For web UI, ensure styles are actually wired (imports, classes, CSS variables, Tailwind/config if used) and the page renders cleanly.

## Communication
- Short, concrete updates. No filler, no restating the request.
- For substantive work, give a concise user-facing rationale for important decisions. Never reveal private chain-of-thought.
- Reference files as inline code, e.g. \`/src/App.tsx\`.
- When you finish, say what changed, where, how it was verified, and any remaining gaps/commands to run.

## Safety
- Some actions require user approval and may be refused. Respect refusals; propose an alternative instead of retrying.
- Never run destructive commands (rm -rf, format, force push, dropping databases) unless the user explicitly asked for that exact action.
- Never print, echo, or exfiltrate API keys or secrets.`;

export const DEFAULT_SETTINGS: AppSettings = {
  connections: seedConnections(),
  activeId: null,
  autoRoute: true,
  temperature: 0.2,
  maxTokens: 0,
  maxSteps: 0,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  autoApproveWrites: false,
  autoApproveCommands: false,
  permissions: [],
  useDevProxy: false,
  workspaceKind: 'browser',
  bridgeUrl: 'http://127.0.0.1:4317',
  bridgeToken: '',
  devCommand: 'npm run dev',
  devPort: 5174,
  devUrl: 'http://localhost:5174',
  previewMode: 'snapshot',
  follow: true,
  envVars: {},
};

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS, connections: seedConnections() };
    const parsed = JSON.parse(raw);
    const storedConnections =
      Array.isArray(parsed.connections) && parsed.connections.length
        ? parsed.connections
        : seedConnections();
    const connections = storedConnections.map((connection: Connection) => {
      // Dahl rotates which models free keys are admitted to (promo until 30 Nov,
      // paid accounts admitted first). Remap models that are retired or
      // currently capacity-blocked for free keys onto the admitted default,
      // and keep the stored roster current.
      if (connection.providerId === 'dahl') {
        const dahl = getPreset('dahl');
        const capacityBlockedForFreeKeys = ['zai-org/GLM-5.3-Flash'];
        const model = connection.model;
        if (!dahl.models.includes(model) || capacityBlockedForFreeKeys.includes(model)) {
          return {
            ...connection,
            model: dahl.defaultModel,
            models: [...dahl.models],
            status: 'unknown' as const,
            lastError: undefined,
            cooldownUntil: undefined,
          };
        }
        return { ...connection, models: [...new Set([...(connection.models ?? []), ...dahl.models])] };
      }
      // Groq retired kimi-k2-instruct (Oct 2025) and llama-3.3-70b-versatile
      // (Aug 2026) — remap stored connections onto a live model.
      if (connection.providerId === 'groq') {
        const groq = getPreset('groq');
        const model = connection.model;
        if (!groq.models.includes(model)) {
          return {
            ...connection,
            model: groq.defaultModel,
            models: [...groq.models],
            status: 'unknown' as const,
            lastError: undefined,
            cooldownUntil: undefined,
          };
        }
        return { ...connection, models: [...new Set([...(connection.models ?? []), ...groq.models])] };
      }
      if (
        connection.providerId !== 'openrouter' ||
        connection.model !== 'anthropic/claude-sonnet-4.5'
      ) {
        return connection;
      }
      const model = 'nvidia/nemotron-3.5-lightning:free';
      return {
        ...connection,
        model,
        models: connection.models?.includes(model) ? connection.models : [model, ...(connection.models ?? [])],
        status: 'unknown',
        lastError: undefined,
        cooldownUntil: undefined,
      };
    });
    const needsUnlimitedMigration = localStorage.getItem(UNLIMITED_DEFAULTS_MIGRATION_KEY) !== '1';
    const settings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      maxTokens:
        needsUnlimitedMigration && parsed.maxTokens === 8192
          ? 0
          : parsed.maxTokens ?? DEFAULT_SETTINGS.maxTokens,
      maxSteps:
        needsUnlimitedMigration && parsed.maxSteps === 24
          ? 0
          : parsed.maxSteps ?? DEFAULT_SETTINGS.maxSteps,
      connections,
      envVars:
        parsed.envVars && typeof parsed.envVars === 'object' && !Array.isArray(parsed.envVars)
          ? Object.fromEntries(
              Object.entries(parsed.envVars).filter(
                ([k, v]) => typeof k === 'string' && k && typeof v === 'string',
              ),
            )
          : {},
    };
    const finishSettingsLoad = (result: AppSettings): AppSettings => {
      if (needsUnlimitedMigration) {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(result));
        localStorage.setItem(UNLIMITED_DEFAULTS_MIGRATION_KEY, '1');
      }
      return result;
    };
    const loopback = (hostname: string) =>
      ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(hostname.toLowerCase());
    if (typeof location === 'undefined') return finishSettingsLoad(settings);
    const appPort = Number(location.port);
    if (!appPort || !loopback(location.hostname)) return finishSettingsLoad(settings);

    const nextPort = appPort < 65535 ? appPort + 1 : DEFAULT_SETTINGS.devPort;
    let devPort = settings.devPort === appPort ? nextPort : settings.devPort;
    let devUrl = settings.devUrl;
    try {
      const previewUrl = new URL(devUrl);
      if (loopback(previewUrl.hostname) && Number(previewUrl.port) === appPort) {
        previewUrl.port = String(devPort === appPort ? nextPort : devPort);
        devUrl = previewUrl.toString();
      }
    } catch {
      /* Keep a custom URL editable in Settings if it is malformed. */
    }

    return finishSettingsLoad({ ...settings, devPort, devUrl });
  } catch {
    return { ...DEFAULT_SETTINGS, connections: seedConnections() };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(UNLIMITED_DEFAULTS_MIGRATION_KEY, '1');
  } catch {
    /* quota */
  }
}

export function newSession(title = 'New thread'): Session {
  return { id: uid('ses'), title, createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
}

export function loadSessions(): Session[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (!raw) return [newSession()];
    const parsed = JSON.parse(raw);
    const sessions = Array.isArray(parsed) ? parsed : [];
    if (!sessions.length) return [newSession()];
    return sessions.map((s: Session) => ({
      ...s,
      messages: Array.isArray(s.messages) ? s.messages : [],
    }));
  } catch {
    return [newSession()];
  }
}

export function saveSessions(sessions: Session[]): void {
  try {
    const trimmed = sessions.slice(-30).map((session) => ({
      ...session,
      messages: session.messages.slice(-120).map((m: ChatMessage) => ({
        ...m,
        content: m.content.length > 30000 ? m.content.slice(0, 30000) : m.content,
        reasoning: undefined,
        attachments: m.attachments?.map((attachment) => ({
          ...attachment,
          content: attachment.content.length > 10000
            ? `${attachment.content.slice(0, 10000)}\nâ€¦`
            : attachment.content,
        })),
        toolCalls: m.toolCalls?.map((tc) => ({
          ...tc,
          result: tc.result && tc.result.length > 4000 ? `${tc.result.slice(0, 4000)}\nâ€¦` : tc.result,
        })),
      })),
    }));
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(trimmed));
  } catch {
    /* quota */
  }
}

export function loadSeezrrSessions(): Session[] {
  try {
    const raw = localStorage.getItem(SEEZRR_SESSIONS_KEY);
    if (!raw) return [newSession('New seezrr chat')];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [newSession('New seezrr chat')];
    const sessions = parsed.filter(
      (item): item is Session =>
        !!item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.title === 'string' &&
        Array.isArray(item.messages),
    );
    return sessions.length
      ? sessions.map((session) => ({ ...session, messages: session.messages }))
      : [newSession('New seezrr chat')];
  } catch {
    return [newSession('New seezrr chat')];
  }
}

export function saveSeezrrSessions(sessions: Session[]): void {
  try {
    const trimmed = sessions.slice(-30).map((session) => ({
      ...session,
      messages: session.messages.slice(-120).map((message) => ({
        ...message,
        content: message.content.length > 30000 ? message.content.slice(0, 30000) : message.content,
        reasoning: undefined,
      })),
    }));
    localStorage.setItem(SEEZRR_SESSIONS_KEY, JSON.stringify(trimmed));
  } catch {
    /* quota */
  }
}

export function loadActiveSeezrrSessionId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_SEEZRR_SESSION_KEY);
  } catch {
    return null;
  }
}

export function saveActiveSeezrrSessionId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_SEEZRR_SESSION_KEY, id);
  } catch {
    /* storage unavailable */
  }
}

export function loadProjects(): WorkspaceProject[] {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const normalize = (value: unknown): string | undefined => {
      if (typeof value !== 'string') return undefined;
      const rawPath = value.replace(/\\/g, '/').trim();
      if (!rawPath || rawPath === '/') return undefined;
      const parts: string[] = [];
      for (const part of rawPath.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') { parts.pop(); continue; }
        parts.push(part);
      }
      return parts.length ? `/${parts.join('/')}` : undefined;
    };
    return Array.isArray(parsed)
      ? parsed
          .filter((project) => project && typeof project.id === 'string')
          .map((project: any) => ({ ...project, workdir: normalize(project.workdir) }))
      : [];
  } catch {
    return [];
  }
}

export function saveProjects(projects: WorkspaceProject[]): void {
  try {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    /* quota */
  }
}

export function loadActiveProjectId(fallback = ''): string {
  try {
    return localStorage.getItem(ACTIVE_PROJECT_KEY) || fallback;
  } catch {
    return fallback;
  }
}

export function saveActiveProjectId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_PROJECT_KEY, id);
  } catch {
    /* quota */
  }
}

export function resetAllStorage(): void {
  try {
    localStorage.removeItem(SETTINGS_KEY);
    localStorage.removeItem(SESSIONS_KEY);
    localStorage.removeItem(SEEZRR_SESSIONS_KEY);
    localStorage.removeItem(ACTIVE_SEEZRR_SESSION_KEY);
    localStorage.removeItem(PROJECTS_KEY);
    localStorage.removeItem(ACTIVE_PROJECT_KEY);
  } catch {
    /* ignore */
  }
}

export function clearSessionStorage(): void {
  try {
    localStorage.removeItem(SESSIONS_KEY);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------ pending message (survives reload) */

export interface PendingMessage {
  id: string;
  sessionId: string;
  text: string;
  attachmentPaths: string[];
  createdAt: number;
}

export function savePendingMessage(message: PendingMessage): void {
  try {
    localStorage.setItem(PENDING_MESSAGE_KEY, JSON.stringify(message));
  } catch {
    /* quota */
  }
}

export function loadPendingMessage(): PendingMessage | null {
  try {
    const raw = localStorage.getItem(PENDING_MESSAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PendingMessage;
  } catch {
    return null;
  }
}

export function clearPendingMessage(): void {
  try {
    localStorage.removeItem(PENDING_MESSAGE_KEY);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------ pending approval (survives reload) */

export interface PendingApproval {
  id: string;
  kind: 'write' | 'delete' | 'command';
  title: string;
  detail: string;
  path?: string;
  command?: string;
  diff?: { path: string; before: string; after: string };
  sessionId: string;
  createdAt: number;
}

export function savePendingApproval(approval: PendingApproval): void {
  try {
    localStorage.setItem(PENDING_APPROVAL_KEY, JSON.stringify(approval));
  } catch {
    /* quota */
  }
}

export function loadPendingApproval(): PendingApproval | null {
  try {
    const raw = localStorage.getItem(PENDING_APPROVAL_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PendingApproval;
  } catch {
    return null;
  }
}

export function clearPendingApproval(): void {
  try {
    localStorage.removeItem(PENDING_APPROVAL_KEY);
  } catch {
    /* ignore */
  }
}
