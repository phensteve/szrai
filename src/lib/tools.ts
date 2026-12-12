import type { AppSettings, ApprovalRequest } from '../types';
import type { ToolSchema } from './api/client';
import {
  SKIP_DIRS,
  basename,
  dirname,
  extname,
  humanSize,
  looksBinary,
  normalizePath,
  truncate,
  type Workspace,
} from './workspace';
import { hasVisibleChange } from './textDiff';

export interface ToolSpec extends ToolSchema {}

export type AgentMode = 'build' | 'plan';

const PATHS_NOTE = 'Paths are rooted at the workspace root, e.g. "/src/App.tsx".';

export const TOOL_SPECS: ToolSpec[] = [
  {
    name: 'list_files',
    description: `List files and folders. ${PATHS_NOTE} Use depth 1 for an overview, 2-3 to explore a subtree.`,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory to list. Default "/".' },
        depth: { type: 'integer', description: 'How many levels to recurse (1-4). Default 1.' },
        max_entries: { type: 'integer', description: 'Maximum entries to return (default 200).' },
      },
      required: [],
    },
  },
  {
    name: 'reverse_engineer',
    description:
      'Professional reverse engineering analysis of code. Examines project structure, identifies patterns, dependencies, and provides insights into code architecture, origins, and functionality. Uses file analysis, web search, and dependency detection.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Path or description of the code to analyze.' },
        focus: {
          type: 'string',
          description: 'Analysis focus area.',
          enum: ['structure', 'dependencies', 'patterns', 'security', 'documentation', 'architecture'],
          default: 'structure',
        },
        depth: { type: 'integer', description: 'Analysis depth: 1=quick, 2=standard, 3=deep. Default 2.' },
        webSearch: { type: 'boolean', description: 'Whether to perform web search for library/docs info. Default true.' },
      },
      required: ['target'],
    },
  },
  {
    name: 'read_file',
    description: `Read a text file with line numbers. ${PATHS_NOTE} Always read before editing. Use start_line/end_line for large files.`,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path.' },
        start_line: { type: 'integer', description: 'First line (1-based).' },
        end_line: { type: 'integer', description: 'Last line (inclusive).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description:
      'Search text files for a regex (or plain text). Returns matching path:line: text. Skips node_modules, .git, dist and binaries.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex or literal text.' },
        path: { type: 'string', description: 'Directory to search. Default "/".' },
        include: { type: 'string', description: 'Only search paths containing this substring.' },
        max_results: { type: 'integer', description: 'Default 80.' },
        max_files: { type: 'integer', description: 'Stop after scanning this many files. Default 400.' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'write_file',
    description: `Create a file or replace its entire contents. ${PATHS_NOTE} Parent folders are created automatically. Prefer edit_file for small changes to existing files.`,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path.' },
        content: { type: 'string', description: 'Full file contents.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace an exact string in a file. old_string must match byte-for-byte, including indentation. Fails if it appears more than once unless replace_all is true.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path.' },
        old_string: { type: 'string', description: 'Exact text to find.' },
        new_string: { type: 'string', description: 'Replacement text.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence.' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'delete_path',
    description: 'Delete a file or a folder (recursively). Requires user approval.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path to delete.' } },
      required: ['path'],
    },
  },
  {
    name: 'move_path',
    description: 'Move or rename a file or folder.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Current path.' },
        to: { type: 'string', description: 'New path.' },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'make_dir',
    description: 'Create a folder (and any missing parents).',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Folder path.' } },
      required: ['path'],
    },
  },
  {
    name: 'run_command',
    description:
      'Run a shell command in the workspace and return stdout/stderr/exit code. Only available when the local bridge is connected. Prefer non-interactive commands. You can pass environment variables (e.g. API keys) via env; they are merged over the bridge process environment for this command only.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command line to run.' },
        cwd: { type: 'string', description: 'Working directory, default "/".' },
        timeout_ms: { type: 'integer', description: 'Kill after this many ms. Default 60000.' },
        env: {
          type: 'object',
          description: 'Optional environment variables for this command (string key/value pairs).',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'generate_media',
    description:
      'Generate image(s) or a video with connected providers that support that output. Use this whenever the user explicitly asks to create or generate visual media. For multiple images, provide `prompts` (one detailed prompt per image) and/or `count` to generate variations; different capable models/providers may be used in parallel when available. Each prompt must be detailed and self-contained.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['image', 'video'], description: 'Which media type to generate.' },
        prompt: { type: 'string', description: 'Detailed prompt for the media generator (or base prompt when using count/subjects).' },
        prompts: {
          type: 'array',
          description: 'Generate multiple media items, one per prompt (images recommended). Different models may be used in parallel.',
          items: { type: 'string' },
        },
        count: { type: 'integer', description: 'Number of images to generate (1-8). Uses prompt/prompts/subjects to create variations.' },
        subjects: {
          type: 'array',
          description: 'Optional subjects/themes to create per-image prompt variations when generating multiple images.',
          items: { type: 'string' },
        },
      },
      required: ['kind'],
    },
  },
  {
    name: 'creative_studio',
    description:
      'Operate the SZRAI creative backend: a CorelDRAW-like 2D vector studio, a Blender-like 3D scene studio, an audio studio, and a video compositor. Use this to create designs, 3D renders, procedural sounds, and videos with sound from structured instructions. The AI should generate the instructions. kind="vector" for 2D (SVG/PNG), kind="3d" for 3D scenes (PNG/SVG), kind="audio" for WAV sound/music, kind="video" for animated 3D/vector video optionally with audio. Returns generated files and data URLs. Prefer this for precise/editable designs, 3D scene renders, procedural audio, or composed video-with-sound; use generate_media for external AI image/video model generation.',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['vector', '3d', 'audio', 'video'],
          description: 'Creative engine to use.',
        },
        name: { type: 'string', description: 'Short output name.' },
        instruction: {
          type: 'object',
          description: 'Structured instruction object for the selected engine. For vector: {width,height,background,layers,elements,instructions}. For 3d: {width,height,background,camera,lights,objects,instructions}. For audio: {duration,sampleRate,tracks:[{events:[{type:"tone"|"drum"|"noise",start,duration,note/freq,wave,gain,...}]}]}. For video: {width,height,duration,fps,scene|document,audio,cameraOrbit}.',
        },
      },
      required: ['kind', 'instruction'],
    },
  },
  {
    name: 'set_plan',
    description:
      'Maintain a short task plan for longer work. Call it once up front, then again whenever a step changes status. Keep 3-8 concrete items.',
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: 'Ordered task list.',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'Short, concrete task.' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done'], description: 'Current status.' },
            },
            required: ['text', 'status'],
          },
        },
      },
      required: ['todos'],
    },
  },
  {
    name: 'spawn_subagent',
    description:
      'Delegate a self-contained task to an independent child agent. The child gets a fresh conversation, inherits the current workspace/mode and available tools, runs sequentially, and cannot spawn its own subagents. Its edits use the same approval, checkpoint and Changes journal flow. Use for focused research, isolated fixes or drafting; give a complete task and the expected result. Optional `workdir` scopes file tools and the shell default cwd to a subfolder (shell commands can still reach paths the bridge allows); `tools` restricts its toolset, and `max_steps` caps its work (2-12, default 8). Media generation stays with the lead. Keep integration and the final answer in the lead agent.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Complete, self-contained task description and expected result.' },
        workdir: { type: 'string', description: 'Optional workspace-relative folder to scope the child to.' },
        tools: {
          type: 'array',
          description: 'Optional allow-list of tool names. spawn_subagent is always excluded.',
          items: { type: 'string' },
        },
        max_steps: { type: 'integer', description: 'Step cap for the child (2-12, default 8).' },
      },
      required: ['task'],
    },
  },
  {
    name: 'fetch_url',
    description:
      'Fetch a web page over HTTP(S) and return its readable text (HTML is converted to plain text). Use to read documentation, release notes, or a specific URL from a search_web result — proactively when the task depends on it. Routes through the local relay when the browser is CORS-blocked.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http(s) URL to fetch.' },
        max_chars: { type: 'integer', description: 'Maximum characters to return (default 60000, max 200000).' },
      },
      required: ['url'],
    },
  },
  {
    name: 'search_web',
    description:
      'Search the web and return a short list of results with titles, URLs and snippets. Use proactively — without being asked — whenever the task needs current or verifiable information (versions, releases, prices, docs, error messages). Use fetch_url afterward to read the relevant page.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search query.' },
        max_results: { type: 'integer', description: 'Maximum results to return (default 8, max 20).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'project_context',
    description:
      'Get a fast, bounded overview of the workspace to orient quickly: top-level tree, key project files (README, package manifests, tsconfig, etc.), and git status/branch/recent commits when a shell is available. Use this early on unfamiliar or large tasks before deep diving.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory to inspect. Default "/".' },
        depth: { type: 'integer', description: 'Tree depth (1-3). Default 2.' },
        include_git: { type: 'boolean', description: 'Include git status/log when shell is available. Default true.' },
      },
      required: [],
    },
  },
  {
    name: 'scaffold_project',
    description:
      'Create a complete, runnable starter project from a built-in template. Use when starting a new app/site in an empty or new directory. Templates are minimal but production-minded and include run instructions.',
    parameters: {
      type: 'object',
      properties: {
        template: {
          type: 'string',
          enum: ['static-site', 'vite-react-ts'],
          description: 'Project template to create.',
        },
        path: { type: 'string', description: 'Destination directory. Default "/".' },
        name: { type: 'string', description: 'Project/app name. Default inferred from folder.' },
        force: { type: 'boolean', description: 'Overwrite existing template files. Default false.' },
      },
      required: ['template'],
    },
  },
  {
    name: 'deploy_project',
    description:
      'Preflight and plan deployment for the current project. Supports GitHub Pages and Cloudflare Pages workflows via bridge shell commands (git/gh/wrangler). It checks common project files, env vars, and returns exact next commands. It does not deploy by itself; use run_command for the actual deploy after review.',
    parameters: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['github-pages', 'cloudflare-pages', 'auto'], description: 'Deploy target. Default auto.' },
        path: { type: 'string', description: 'Project directory. Default "/".' },
        build_command: { type: 'string', description: 'Optional build command override.' },
        output_dir: { type: 'string', description: 'Optional build output directory override (e.g. dist).' },
      },
      required: [],
    },
  },
  {
    name: 'setup_deploy',
    description:
      'Check deploy prerequisites on the bridge machine (git, node, npm, npx, gh, wrangler) and return missing tools with safe install commands. Use before deploying if tools may be missing. Does not install anything itself; use run_command for installs after user approval.',
    parameters: {
      type: 'object',
      properties: {
        provider: { type: 'string', enum: ['github-pages', 'cloudflare-pages', 'auto'], description: 'Target provider. Default auto.' },
      },
      required: [],
    },
  },
];

const READ_ONLY = new Set(['list_files', 'read_file', 'search_files', 'set_plan', 'fetch_url', 'search_web', 'project_context', 'deploy_project', 'setup_deploy']);

export function isReadOnly(name: string): boolean {
  return READ_ONLY.has(name);
}

export function toolSpecsFor(workspace: Workspace, mode: AgentMode): ToolSpec[] {
  return TOOL_SPECS.filter((spec) => {
    if (spec.name === 'run_command' && !workspace.run) return false;
    if (mode === 'plan' && !isReadOnly(spec.name)) return false;
    return true;
  });
}

export function mutatingPaths(name: string, args: Record<string, any>): string[] {
  switch (name) {
    case 'write_file':
    case 'edit_file':
    case 'delete_path':
    case 'make_dir':
    case 'scaffold_project':
      return [String(args.path ?? '/')];
    case 'move_path':
      return [String(args.from ?? ''), String(args.to ?? '')];
    default:
      return [];
  }
}

export function approvalKind(name: string): 'write' | 'delete' | 'command' | 'subagent' | null {
  if (name === 'run_command') return 'command';
  if (name === 'spawn_subagent') return 'subagent';
  if (name === 'delete_path') return 'delete';
  if (name === 'write_file' || name === 'edit_file' || name === 'move_path' || name === 'make_dir' || name === 'scaffold_project') return 'write';
  return null;
}

/* ------------------------------------------------------ permission rules */

const MUTATING_TOOLS = new Set(['write_file', 'edit_file', 'delete_path', 'move_path', 'make_dir']);

function isInside(root: string, path: string): boolean {
  const r = normalizePath(root);
  const p = normalizePath(path);
  if (r === '/') return p.startsWith('/');
  return p === r || p.startsWith(`${r}/`);
}

function matchesPattern(pattern: string | undefined, value: string): boolean {
  if (!pattern) return false;
  try {
    const re = new RegExp(pattern, 'i');
    return re.test(value);
  } catch {
    // Invalid regex → treat as plain substring match.
    return value.toLowerCase().includes(pattern.toLowerCase());
  }
}

export type PermissionDecision = 'allow' | 'deny' | 'ask';

/**
 * Granular permission evaluation: allow / deny / ask rules with per-tool or
 * `*` scoping, shell-command regex patterns for run_command, and workspace
 * external-path scoping for mutating tools.
 */
export function evaluatePermission(
  name: string,
  args: Record<string, any>,
  workspace: Workspace,
  settings: AppSettings,
): PermissionDecision {
  const rules = Array.isArray(settings.permissions) ? settings.permissions : [];
  const toolRules = rules.filter((rule) => !rule.tool || rule.tool === '*' || rule.tool === name);

  const deny = toolRules.find((rule) => rule.action === 'deny');
  const allow = toolRules.find((rule) => rule.action === 'allow');

  if (name === 'run_command') {
    const command = String(args.command ?? '');
    const denyHit = toolRules.find((rule) => rule.action === 'deny' && matchesPattern(rule.pattern, command));
    if (denyHit) return 'deny';
    const allowHit = toolRules.find((rule) => rule.action === 'allow' && matchesPattern(rule.pattern, command));
    if (allowHit) return 'allow';
    if (settings.autoApproveCommands) return 'allow';
    return 'ask';
  }

  if (name === 'spawn_subagent') {
    // Delegation is allowed by default, but permission rules can still gate it.
    if (deny) return 'deny';
    if (toolRules.some((rule) => rule.action === 'ask')) return 'ask';
    return 'allow';
  }

  if (MUTATING_TOOLS.has(name)) {
    const target = String(args.path ?? args.from ?? args.to ?? '');
    const mutatingPath = normalizePath(target);
    const outsideRoot = !!workspace.root && !isInside(workspace.root, mutatingPath);
    if (outsideRoot) {
      // Only an explicit allow rule may send mutations outside the workspace root.
      return allow?.action === 'allow' ? 'allow' : 'deny';
    }
    if (deny) return 'deny';
    if (allow) return 'allow';
    if (settings.autoApproveWrites) return 'allow';
    return 'ask';
  }

  // Read-only tools and others: an explicit deny always wins; otherwise allow.
  return deny ? 'deny' : 'allow';
}

/* ------------------------------------------------------------- execution */

function asString(value: any, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (value == null) return fallback;
  return String(value);
}

function asNumber(value: any, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function normalizeArgs(name: string, raw: any): Record<string, any> {
  if (!raw || typeof raw !== 'object') return {};
  const args: Record<string, any> = { ...raw };
  if ('path' in args) args.path = normalizePath(asString(args.path, '/'));
  if ('from' in args) args.from = normalizePath(asString(args.from, '/'));
  if ('to' in args) args.to = normalizePath(asString(args.to, '/'));
  if (name === 'write_file') args.content = asString(args.content, '');
  if (name === 'edit_file') {
    args.old_string = asString(args.old_string, '');
    args.new_string = asString(args.new_string, '');
    args.replace_all = !!args.replace_all;
  }
  return args;
}

export function summarizeCall(name: string, args: Record<string, any>): string {
  if (name === 'run_command') return asString(args.command).slice(0, 120);
  if (name === 'generate_media') {
    const kind = asString(args.kind, 'image');
    const prompts = Array.isArray(args.prompts) ? args.prompts.filter(Boolean).length : 0;
    const count = prompts || clamp(asNumber(args.count, 1), 1, 8);
    const base = asString(args.prompt).slice(0, 80);
    return count > 1 ? `${kind} x${count}: ${base}` : `${kind}: ${base}`;
  }
  if (name === 'creative_studio') {
    const kind = asString(args.kind, 'vector');
    const nm = asString(args.name || args.instruction?.name, kind);
    return `${kind}: ${nm}`.slice(0, 120);
  }
  if (name === 'set_plan') return `${Array.isArray(args.todos) ? args.todos.length : 0} steps`;
  if (name === 'spawn_subagent') {
    const bits = [`task: ${asString(args.task).slice(0, 120)}`];
    if (args.workdir) bits.push(`in ${asString(args.workdir)}`);
    if (args.max_steps) bits.push(`max ${clamp(asNumber(args.max_steps, 8), 2, 12)} steps`);
    if (Array.isArray(args.tools) && args.tools.length) bits.push(`${args.tools.length} tool(s)`);
    return bits.join(' · ');
  }
  if (name === 'fetch_url') return asString(args.url).slice(0, 120);
  if (name === 'search_web') return `"${asString(args.query).slice(0, 80)}"`;
  if (name === 'move_path') return `${args.from} → ${args.to}`;
  if (name === 'search_files') return `"${asString(args.pattern)}" in ${args.path ?? '/'}`;
  if (name === 'scaffold_project') return `${asString(args.template)} in ${asString(args.path || '/')}`;
  if (name === 'deploy_project') return `${asString(args.provider || 'auto')} from ${asString(args.path || '/')}`;
  if (name === 'setup_deploy') return `${asString(args.provider || 'auto')} deploy prerequisites`;
  if (name === 'project_context') return String(args.path ?? '/');
  if (name === 'read_file' || name === 'write_file' || name === 'edit_file' || name === 'delete_path' || name === 'make_dir') {
    return String(args.path ?? '');
  }
  return String(args.path ?? args.pattern ?? '');
}

export interface ExecResult {
  content: string;
  changed?: string[];
}

export async function executeTool(
  workspace: Workspace,
  name: string,
  args: Record<string, any>,
  extraEnv?: Record<string, string>,
): Promise<ExecResult> {
  switch (name) {
    case 'list_files': {
      const root = normalizePath(asString(args.path, '/'));
      const depth = clamp(asNumber(args.depth, 1), 1, 4);
      const maxEntries = clamp(asNumber(args.max_entries, 200), 1, 2000);
      const lines: string[] = [];
      let count = 0;

      const walk = async (dir: string, level: number): Promise<void> => {
        if (count >= maxEntries) return;
        let entries;
        try {
          entries = await workspace.list(dir);
        } catch (err: any) {
          lines.push(`${indent(level)}! ${err?.message || 'cannot list ' + dir}`);
          return;
        }
        for (const entry of entries) {
          if (count >= maxEntries) break;
          count += 1;
          if (entry.type === 'dir') {
            lines.push(`${indent(level)}${entry.name}/`);
            if (level + 1 < depth && !SKIP_DIRS.has(entry.name)) {
              await walk(entry.path, level + 1);
            }
          } else {
            lines.push(`${indent(level)}${entry.name}${entry.size != null ? `  (${humanSize(entry.size)})` : ''}`);
          }
        }
      };

      await walk(root, 0);
      const suffix = count >= maxEntries ? `\n… capped at ${maxEntries} entries. Increase max_entries or list a subfolder.` : '';
      return { content: `${root}\n${lines.join('\n') || '(empty)'}${suffix}` };
    }

    case 'read_file': {
      const path = normalizePath(asString(args.path));
      const text = await workspace.read(path);
      if (looksBinary(text)) return { content: `"${path}" looks like a binary file (${text.length} chars).` };
      const lines = text.split('\n');
      const start = clamp(asNumber(args.start_line, 1), 1, lines.length + 1);
      const end = clamp(asNumber(args.end_line, lines.length), start, lines.length);
      const slice = lines.slice(start - 1, end);
      const body = slice.map((line, i) => `${String(start + i).padStart(5, ' ')}  ${line}`).join('\n');
      const { text: clipped, truncated: clippedOff } = truncate(body, 40000);
      const header = `${path} — ${lines.length} line${lines.length === 1 ? '' : 's'}${clippedOff ? `, showing ${start}-${end}` : ''}`;
      return {
        content: `${header}\n${clipped}${clippedOff ? '\n… output truncated. Read a specific line range.' : ''}`,
      };
    }

    case 'search_files': {
      const root = normalizePath(asString(args.path, '/'));
      const pattern = asString(args.pattern);
      if (!pattern) return { content: 'ERROR: pattern is required.' };
      let regex: RegExp;
      try {
        regex = new RegExp(pattern, 'i');
      } catch {
        regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
      const include = asString(args.include).toLowerCase();
      const maxResults = clamp(asNumber(args.max_results, 80), 1, 500);
      const maxFiles = clamp(asNumber(args.max_files, 400), 1, 2000);
      const results: string[] = [];
      let scanned = 0;

      const walk = async (dir: string, depth: number): Promise<void> => {
        if (results.length >= maxResults || scanned >= maxFiles || depth > 6) return;
        let entries;
        try {
          entries = await workspace.list(dir);
        } catch {
          return;
        }
        for (const entry of entries) {
          if (results.length >= maxResults || scanned >= maxFiles) return;
          if (entry.type === 'dir') {
            if (SKIP_DIRS.has(entry.name)) continue;
            await walk(entry.path, depth + 1);
            continue;
          }
          if (include && !entry.path.toLowerCase().includes(include)) continue;
          scanned += 1;
          try {
            const text = await workspace.read(entry.path);
            if (looksBinary(text)) continue;
            const lines = text.split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (regex.test(lines[i])) {
                results.push(`${entry.path}:${i + 1}: ${lines[i].trim().slice(0, 220)}`);
                if (results.length >= maxResults) break;
              }
            }
          } catch {
            /* unreadable */
          }
        }
      };

      await walk(root, 0);
      const note = `Scanned ${scanned} file${scanned === 1 ? '' : 's'} for /${pattern}/i.`;
      return {
        content: results.length
          ? `${note} ${results.length} match${results.length === 1 ? '' : 'es'}\n${results.join('\n')}`
          : `${note} No matches.`,
      };
    }

    case 'write_file': {
      const path = normalizePath(asString(args.path));
      if (path === '/') return { content: 'ERROR: cannot write to the workspace root.' };
      const content = asString(args.content, '');
      let current: string | null = null;
      try {
        current = await workspace.read(path);
      } catch {
        /* new file */
      }
      // Avoid rewriting a file that already has this content (including
      // line-ending-only or trailing-newline-only differences).
      if (current !== null && !hasVisibleChange(current, content)) {
        return { content: `No changes needed — ${path} already has this content.` };
      }
      await workspace.write(path, content);
      return {
        content: `Wrote ${content.length.toLocaleString()} chars (${humanSize(content.length)}) to ${path} in ${workspace.label}.`,
        changed: [path],
      };
    }

    case 'edit_file': {
      const path = normalizePath(asString(args.path));
      const oldString = asString(args.old_string);
      const newString = asString(args.new_string);
      if (!oldString) return { content: 'ERROR: old_string is required.' };
      if (oldString === newString) return { content: 'ERROR: old_string and new_string are identical.' };

      const before = await workspace.read(path);
      const occurrences = before.split(oldString).length - 1;
      if (occurrences === 0) {
        return {
          content: `ERROR: old_string was not found in ${path}. Re-read the file and copy the exact text (including indentation).`,
        };
      }
      if (occurrences > 1 && !args.replace_all) {
        return {
          content: `ERROR: old_string appears ${occurrences} times in ${path}. Add more surrounding context, or pass replace_all: true.`,
        };
      }

      const after = args.replace_all
        ? before.split(oldString).join(newString)
        : before.replace(oldString, newString);
      // A replacement that produces no visible diff (identical text, `$&`
      // patterns, CRLF/LF churn, trailing newline) is a no-op — don't write it.
      if (!hasVisibleChange(before, after)) {
        return { content: `No changes needed — ${path} already matches the requested text.` };
      }
      await workspace.write(path, after);
      const line = before.slice(0, before.indexOf(oldString)).split('\n').length;
      return {
        content: `Edited ${path}: replaced ${args.replace_all ? occurrences : 1} occurrence${(args.replace_all ? occurrences : 1) === 1 ? '' : 's'} near line ${line}.`,
        changed: [path],
      };
    }

    case 'delete_path': {
      const path = normalizePath(asString(args.path));
      if (path === '/') return { content: 'ERROR: refusing to delete the workspace root.' };
      await workspace.remove(path);
      return { content: `Deleted ${path}.`, changed: [path] };
    }

    case 'move_path': {
      const from = normalizePath(asString(args.from));
      const to = normalizePath(asString(args.to));
      if (from === '/' || to === '/') return { content: 'ERROR: cannot move the workspace root.' };
      await workspace.move(from, to);
      return { content: `Moved ${from} → ${to}.`, changed: [from, to] };
    }

    case 'make_dir': {
      const path = normalizePath(asString(args.path));
      await workspace.mkdir(path);
      return { content: `Created folder ${path}.`, changed: [path] };
    }

    case 'run_command': {
      if (!workspace.run) {
        return {
          content:
            'ERROR: no shell available. Connect the local bridge (npm run bridge) to run commands, or continue with file tools only.',
        };
      }
      const command = asString(args.command).trim();
      if (!command) return { content: 'ERROR: command is required.' };
      const cwd = args.cwd ? normalizePath(asString(args.cwd)) : '/';
      const timeout = clamp(asNumber(args.timeout_ms, 60000), 1000, 600000);
      const argEnv: Record<string, string> =
        args.env && typeof args.env === 'object' && !Array.isArray(args.env)
          ? Object.fromEntries(
              Object.entries(args.env).filter(
                (entry): entry is [string, string] => typeof entry[0] === 'string' && !!entry[0] && typeof entry[1] === 'string',
              ),
            )
          : {};
      const env: Record<string, string> = { ...(extraEnv ?? {}), ...argEnv };
      const result = await workspace.run(command, cwd, timeout, env);
      const out = truncate(result.stdout, 16000).text;
      const err = truncate(result.stderr, 8000).text;
      return {
        content: [
          `$ ${command}`,
          `exit ${result.code}${result.timedOut ? ' (timed out)' : ''} · cwd ${cwd}`,
          out ? `--- stdout ---\n${out}` : '',
          err ? `--- stderr ---\n${err}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    }

    case 'set_plan': {
      const todos = Array.isArray(args.todos) ? args.todos : [];
      const lines = todos.map((t: any) => {
        const mark = t?.status === 'done' ? '[x]' : t?.status === 'in_progress' ? '[~]' : '[ ]';
        return `${mark} ${asString(t?.text)}`;
      });
      return { content: `Plan updated:\n${lines.join('\n') || '(empty)'}` };
    }

    case 'project_context': {
      const root = normalizePath(asString(args.path, '/'));
      const depth = clamp(asNumber(args.depth, 2), 1, 3);
      const includeGit = args.include_git !== false;
      const lines: string[] = [`# Project context`, `Root: ${root}`, `Workspace: ${workspace.label} (${workspace.kind})`, ''];

      try {
        const tree = await buildTree(workspace, root, depth, 180);
        lines.push('## Tree', tree, '');
      } catch (err: any) {
        lines.push('## Tree', `(unable to list: ${err?.message || String(err)})`, '');
      }

      const known = await readKnownFiles(workspace, root);
      if (known.length) {
        lines.push('## Key files');
        for (const file of known.slice(0, 12)) {
          const name = basename(file.path);
          if (name === 'package.json') {
            lines.push(`### ${file.path}`);
            lines.push(...summarizePackageJson(file.content));
          } else {
            const excerpt = truncate(file.content, name.toLowerCase().startsWith('readme') ? 2500 : 1200).text;
            lines.push(`### ${file.path}`);
            lines.push('```');
            lines.push(excerpt);
            lines.push('```');
          }
          lines.push('');
        }
      } else {
        lines.push('## Key files', 'No common manifest/README files found at target root.', '');
      }

      if (includeGit && workspace.run) {
        lines.push('## Git');
        const cmds = [
          ['branch', 'git branch --show-current'],
          ['status', 'git status --short --branch'],
          ['log', 'git log --oneline -5 --decorate'],
        ] as const;
        for (const [label, cmd] of cmds) {
          try {
            const res = await workspace.run(cmd, root, 15000, extraEnv);
            const out = truncate((res.stdout || res.stderr || '').trim(), 2000).text || '(no output)';
            lines.push(`### ${label}`, '```', `$ ${cmd}`, out, '```', '');
          } catch (err: any) {
            lines.push(`### ${label}`, `(unavailable: ${err?.message || String(err)})`, '');
          }
        }
      } else if (includeGit) {
        lines.push('## Git', 'Shell unavailable; git status not checked.', '');
      }

      return { content: truncate(lines.join('\n'), 24000).text };
    }

    case 'scaffold_project': {
      const template = asString(args.template).trim();
      const dest = normalizePath(asString(args.path, '/'));
      const name = asString(args.name).trim() || basename(dest) || 'szrai-app';
      const force = !!args.force;
      const files = scaffoldTemplateFiles(template, name);
      if (!files) return { content: `ERROR: unknown template "${template}". Use static-site or vite-react-ts.` };
      const changed: string[] = [];
      for (const f of files) {
        const full = normalizePath(dest === '/' ? `/${f.path}` : `${dest}/${f.path}`);
        if (!force) {
          try { await workspace.read(full); return { content: `ERROR: ${full} already exists. Re-run with force: true to overwrite template files, or choose an empty directory.` }; } catch {}
        }
      }
      for (const f of files) {
        const full = normalizePath(dest === '/' ? `/${f.path}` : `${dest}/${f.path}`);
        await workspace.write(full, f.content);
        changed.push(full);
      }
      const next = template === 'vite-react-ts'
        ? `Created ${files.length} files in ${dest}. Next: npm install && npm run dev`
        : `Created ${files.length} files in ${dest}. Open index.html in preview or a static server.`;
      return { content: next + '\n\nFiles:\n' + changed.map(p => `- ${p}`).join('\n'), changed };
    }

    case 'setup_deploy': {
      const provider = asString(args.provider, 'auto');
      if (!workspace.run) {
        return { content: 'ERROR: setup_deploy requires a connected bridge shell (run_command unavailable).' };
      }
      const checks: Array<[string, string]> = [
        ['git', 'git --version'],
        ['node', 'node --version'],
        ['npm', 'npm --version'],
        ['npx', 'npx --version'],
      ];
      if (provider !== 'cloudflare-pages') checks.push(['gh', 'gh --version']);
      if (provider !== 'github-pages') checks.push(['wrangler', 'npx --yes wrangler --version']);
      const lines: string[] = ['# Deploy prerequisites', `Provider: ${provider}`, ''];
      const missing: string[] = [];
      for (const [name, cmd] of checks) {
        try {
          const res = await workspace.run(cmd, '/', 15000, extraEnv);
          const out = truncate((res.stdout || res.stderr || '').trim(), 300).text;
          if (res.code === 0) lines.push(`- ${name}: OK ${out ? `(${out.split(/\r?\n/)[0]})` : ''}`);
          else { lines.push(`- ${name}: MISSING/ERROR (exit ${res.code})`); missing.push(name); }
        } catch (err: any) {
          lines.push(`- ${name}: MISSING (${err?.message || String(err)})`);
          missing.push(name);
        }
      }
      lines.push('');
      if (missing.length === 0) {
        lines.push('All checked prerequisites are available.');
      } else {
        lines.push('## Missing tools');
        lines.push(missing.map((m) => `- ${m}`).join('\n'));
        lines.push('');
        lines.push('## Safe install commands (review before running)');
        lines.push('```sh');
        lines.push('# Windows (winget), run in PowerShell/Terminal:');
        if (missing.includes('git')) lines.push('winget install --id Git.Git -e --source winget');
        if (missing.includes('node') || missing.includes('npm') || missing.includes('npx')) lines.push('winget install --id OpenJS.NodeJS.LTS -e --source winget');
        if (missing.includes('gh')) lines.push('winget install --id GitHub.cli -e --source winget');
        if (missing.includes('wrangler')) lines.push('npm i -g wrangler  # or use npx wrangler');
        lines.push('');
        lines.push('# macOS (Homebrew):');
        if (missing.includes('git')) lines.push('brew install git');
        if (missing.includes('node') || missing.includes('npm') || missing.includes('npx')) lines.push('brew install node');
        if (missing.includes('gh')) lines.push('brew install gh');
        if (missing.includes('wrangler')) lines.push('npm i -g wrangler');
        lines.push('```');
        lines.push('Use run_command to install only after user approval. After install, restart bridge/terminal if PATH changed.');
      }
      return { content: lines.join('\n') };
    }

    case 'deploy_project': {
      const provider = asString(args.provider, 'auto');
      const root = normalizePath(asString(args.path, '/'));
      const buildCmd = asString(args.build_command).trim();
      const outDir = asString(args.output_dir).trim();
      const envNames = new Set(Object.keys(extraEnv ?? {}));
      const has = async (p: string) => { try { await workspace.read(normalizePath(`${root}/${p}`)); return true; } catch { return false; } };
      const pkgPath = normalizePath(`${root}/package.json`);
      let pkg: any = null;
      try { pkg = JSON.parse(await workspace.read(pkgPath)); } catch {}
      const hasIndex = await has('index.html');
      const hasDist = await has('dist/index.html');
      const hasBuild = await has('build/index.html');
      const detectedOut = outDir || (hasDist ? 'dist' : hasBuild ? 'build' : hasIndex ? '.' : 'dist');
      const detectedBuild = buildCmd || (pkg?.scripts?.build ? 'npm run build' : (hasIndex ? '(no build needed for static site)' : 'npm run build'));
      const ghToken = envNames.has('GITHUB_TOKEN') || envNames.has('GH_TOKEN');
      const cfToken = envNames.has('CLOUDFLARE_API_TOKEN');
      const cfAccount = envNames.has('CLOUDFLARE_ACCOUNT_ID');
      const lines: string[] = [];
      lines.push('# Deploy preflight');
      lines.push(`Project: ${root}`);
      lines.push(`Detected package.json: ${pkg ? 'yes' : 'no'}`);
      lines.push(`Detected static index.html: ${hasIndex ? 'yes' : 'no'}`);
      lines.push(`Detected output dir candidate: ${detectedOut}`);
      lines.push(`Detected build command: ${detectedBuild}`);
      lines.push(`Env: GITHUB_TOKEN/GH_TOKEN=${ghToken ? 'set' : 'missing'}, CLOUDFLARE_API_TOKEN=${cfToken ? 'set' : 'missing'}, CLOUDFLARE_ACCOUNT_ID=${cfAccount ? 'set' : 'missing'}`);
      lines.push('');
      const wantGH = provider === 'github-pages' || (provider === 'auto' && !cfToken);
      const wantCF = provider === 'cloudflare-pages' || provider === 'auto';
      if (wantGH) {
        lines.push('## GitHub Pages (via bridge shell)');
        lines.push('Prereqs: git installed, repo on GitHub, GITHUB_TOKEN/GH_TOKEN env var or gh auth, and a static output dir.');
        lines.push('Commands:');
        lines.push('```sh');
        lines.push('git init # if needed');
        lines.push('git add -A && git commit -m "Deploy" # if needed');
        lines.push('git branch -M main');
        lines.push('git remote add origin https://github.com/<owner>/<repo>.git # if needed');
        lines.push('git push -u origin main');
        if (pkg?.scripts?.build) lines.push(detectedBuild);
        lines.push('npx --yes gh-pages -d ' + detectedOut + ' # simple static deploy; requires repo access');
        lines.push('```');
        lines.push('Or use a GitHub Actions Pages workflow for build-based projects. Set Pages source to gh-pages branch or GitHub Actions in repo settings.');
        lines.push('');
      }
      if (wantCF) {
        lines.push('## Cloudflare Pages (via bridge shell)');
        lines.push('Prereqs: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID env vars, wrangler available (npx wrangler).');
        lines.push('Commands:');
        lines.push('```sh');
        if (pkg?.scripts?.build) lines.push(detectedBuild);
        lines.push('npx --yes wrangler pages deploy ' + detectedOut + ' --project-name <project-name>');
        lines.push('```');
        lines.push('For first deploy, wrangler may prompt/create project; in CI use --project-name and env vars. For non-static frameworks, use the framework-specific Cloudflare adapter/build settings.');
        lines.push('');
      }
      lines.push('## Notes');
      lines.push('- Actual deployment uses run_command and may require user approval. Never print secrets.');
      lines.push('- Confirm the build output directory contains index.html before deploying.');
      lines.push('- For custom domains/HTTPS/auth/db, configure in GitHub/Cloudflare dashboard after first deploy.');
      return { content: lines.join('\n') };
    }

    case 'reverse_engineer': {
      const target = asString(args.target).trim();
      const focus = asString(args.focus, 'structure') || 'structure';
      const depth = clamp(asNumber(args.depth, 2), 1, 3);
      const doWebSearch = args.webSearch !== false;
      if (!target) return { content: 'ERROR: target is required.' };

      const analysis = await performReverseEngineeringAnalysis(workspace, target, focus, depth, doWebSearch);
      return { content: analysis, changed: analysis.includes('Cloned repository to ') ? [] : undefined };
    }

    default:
      return { content: `ERROR: unknown tool "${name}".` };
  }
}

function indent(level: number): string {
  return '  '.repeat(level);
}

function isRepoUrl(value: string): boolean {
  if (/^(https?:\/\/|git@)/i.test(value)) return true;
  return /^(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\//i.test(value);
}

function normalizeRepoUrl(value: string): string {
  if (/^(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\//i.test(value)) {
    return `https://${value}`;
  }
  return value;
}

function repoNameFromUrl(url: string): string {
  const clean = url.replace(/[?#].*$/, '').replace(/\/+$/, '');
  const parts = clean.split(/[/:]/).filter(Boolean);
  let name = parts[parts.length - 1] || 'repo';
  if (name.endsWith('.git')) name = name.slice(0, -4);
  return name.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80) || 'repo';
}

function scaffoldTemplateFiles(template: string, name: string): { path: string; content: string }[] | null {
  const safeName = (name || 'szrai-app').toLowerCase().replace(/[^a-z0-9-_]/g, '-').replace(/^-+|-+$/g, '') || 'szrai-app';
  if (template === 'static-site') {
    return [
      { path: 'index.html', content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${name}</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <main class="shell">
      <p class="eyebrow">SZRAI scaffold</p>
      <h1>${name}</h1>
      <p class="lead">A clean static starter. Edit <code>index.html</code>, <code>styles.css</code>, and <code>script.js</code>.</p>
      <button id="action">Click me</button>
      <p id="status" aria-live="polite"></p>
    </main>
    <script src="./script.js"></script>
  </body>
</html>
` },
      { path: 'styles.css', content: `:root { --bg:#0b1020; --panel:#141b2d; --text:#eef2ff; --muted:#aab4cf; --accent:#8ae0a2; }
*{box-sizing:border-box} body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:linear-gradient(180deg,#0b1020,#111827);color:var(--text);min-height:100vh;display:grid;place-items:center;padding:24px}
.shell{width:min(720px,100%);background:rgba(20,27,45,.9);border:1px solid rgba(255,255,255,.08);border-radius:20px;padding:40px;box-shadow:0 20px 60px rgba(0,0,0,.35)}
.eyebrow{color:var(--accent);text-transform:uppercase;letter-spacing:.08em;font-size:12px;margin:0 0 8px}
h1{font-size:clamp(2rem,5vw,3.5rem);line-height:1.1;margin:0 0 12px}
.lead{color:var(--muted);line-height:1.6;margin:0 0 24px}
button{background:var(--accent);color:#06210f;border:0;padding:12px 18px;border-radius:10px;font-weight:700;cursor:pointer}
button:focus-visible{outline:3px solid #fff;outline-offset:2px}
#status{min-height:1.5em;color:var(--muted);margin-top:16px}
code{font-family:ui-monospace,SFMono-Regular,monospace}
` },
      { path: 'script.js', content: `const button = document.getElementById('action');
const status = document.getElementById('status');
button?.addEventListener('click', () => {
  status.textContent = 'Ready. Start building your app.';
});
` },
      { path: 'README.md', content: `# ${name}

Static site scaffold created by SZRAI.

## Run
Open \`index.html\` directly, or serve the folder with any static server.
` },
    ];
  }
  if (template === 'vite-react-ts') {
    return [
      { path: 'package.json', content: JSON.stringify({
        name: safeName,
        private: true,
        version: '0.0.0',
        type: 'module',
        scripts: { dev: 'vite', build: 'tsc -b && vite build', preview: 'vite preview' },
        dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
        devDependencies: { '@types/react': '^19.0.0', '@types/react-dom': '^19.0.0', '@vitejs/plugin-react': '^4.3.4', typescript: '^5.7.0', vite: '^6.0.0' },
      }, null, 2) + '\n' },
      { path: 'index.html', content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${name}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
` },
      { path: 'tsconfig.json', content: JSON.stringify({ compilerOptions: { target: 'ES2020', useDefineForClassFields: true, lib: ['ES2020', 'DOM', 'DOM.Iterable'], module: 'ESNext', skipLibCheck: true, moduleResolution: 'Bundler', allowImportingTsExtensions: true, resolveJsonModule: true, isolatedModules: true, noEmit: true, jsx: 'react-jsx', strict: true }, include: ['src'] }, null, 2) + '\n' },
      { path: 'vite.config.ts', content: `import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
})
` },
      { path: 'src/main.tsx', content: `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
` },
      { path: 'src/App.tsx', content: `import { useState } from 'react'

export default function App() {
  const [count, setCount] = useState(0)
  return (
    <main className="shell">
      <p className="eyebrow">SZRAI scaffold</p>
      <h1>${name}</h1>
      <p className="lead">A runnable Vite + React + TypeScript starter. Edit <code>src/App.tsx</code> to build your app.</p>
      <button onClick={() => setCount((c) => c + 1)}>Clicks: {count}</button>
    </main>
  )
}
` },
      { path: 'src/index.css', content: `:root{color-scheme:dark;--bg:#0b1020;--panel:#141b2d;--text:#eef2ff;--muted:#aab4cf;--accent:#8ae0a2;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
*{box-sizing:border-box} body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:linear-gradient(180deg,#0b1020,#111827);color:var(--text)}
.shell{width:min(720px,100%);background:rgba(20,27,45,.92);border:1px solid rgba(255,255,255,.08);border-radius:20px;padding:40px}
.eyebrow{color:var(--accent);text-transform:uppercase;letter-spacing:.08em;font-size:12px;margin:0 0 8px}
h1{font-size:clamp(2rem,5vw,3.5rem);line-height:1.1;margin:0 0 12px}
.lead{color:var(--muted);line-height:1.6;margin:0 0 24px}
button{background:var(--accent);color:#06210f;border:0;padding:12px 18px;border-radius:10px;font-weight:700;cursor:pointer}
button:focus-visible{outline:3px solid #fff;outline-offset:2px}
code{font-family:ui-monospace,SFMono-Regular,monospace}
` },
      { path: 'README.md', content: `# ${name}

Vite + React + TypeScript scaffold created by SZRAI.

## Run
\`\`\`sh
npm install
npm run dev
\`\`\`
` },
    ];
  }
  return null;
}

function shellQuote(value: string): string {
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

async function safeList(workspace: Workspace, path: string): Promise<ReturnType<Workspace['list']> | null> {
  try {
    return await workspace.list(path);
  } catch {
    return null;
  }
}

async function safeRead(workspace: Workspace, path: string, max = 20000): Promise<string | null> {
  try {
    const text = await workspace.read(path);
    if (looksBinary(text)) return null;
    return text.length > max ? `${text.slice(0, max)}\n… (truncated)` : text;
  } catch {
    return null;
  }
}

async function buildTree(workspace: Workspace, root: string, depth: number, maxEntries = 220): Promise<string> {
  const lines: string[] = [];
  let count = 0;
  const maxDepth = clamp(depth, 1, 4);

  const walk = async (dir: string, level: number): Promise<void> => {
    if (count >= maxEntries || level >= maxDepth) return;
    const entries = await safeList(workspace, dir);
    if (!entries) {
      if (level === 0) lines.push('(unable to list directory)');
      return;
    }
    for (const entry of entries) {
      if (count >= maxEntries) break;
      count += 1;
      const prefix = `${indent(level)}${entry.type === 'dir' ? '📁' : '📄'} ${entry.name}${entry.type === 'file' && entry.size != null ? ` (${humanSize(entry.size)})` : ''}`;
      lines.push(prefix);
      if (entry.type === 'dir' && level + 1 < maxDepth && !SKIP_DIRS.has(entry.name)) {
        await walk(entry.path, level + 1);
      }
    }
  };

  await walk(root, 0);
  if (count >= maxEntries) lines.push(`… capped at ${maxEntries} entries`);
  return lines.join('\n') || '(empty)';
}

async function readKnownFiles(workspace: Workspace, root: string): Promise<{ path: string; content: string }[]> {
  const candidates = [
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'requirements.txt',
    'pyproject.toml',
    'Pipfile',
    'Cargo.toml',
    'go.mod',
    'composer.json',
    'Gemfile',
    'pom.xml',
    'build.gradle',
    'build.gradle.kts',
    'README.md',
    'README.txt',
    'README',
    'Dockerfile',
    'docker-compose.yml',
    'tsconfig.json',
    'vite.config.ts',
    'vite.config.js',
    'next.config.js',
    'next.config.mjs',
  ];
  const out: { path: string; content: string }[] = [];
  for (const name of candidates) {
    const path = normalizePath(`${root}/${name}`);
    const content = await safeRead(workspace, path, 18000);
    if (content) out.push({ path, content });
  }
  return out;
}

async function searchInWorkspace(
  workspace: Workspace,
  root: string,
  patterns: RegExp[],
  maxResults = 30,
): Promise<string[]> {
  const results: string[] = [];
  let scanned = 0;
  const maxFiles = 250;
  const walk = async (dir: string, level: number): Promise<void> => {
    if (results.length >= maxResults || scanned >= maxFiles || level > 5) return;
    const entries = await safeList(workspace, dir);
    if (!entries) return;
    for (const entry of entries) {
      if (results.length >= maxResults || scanned >= maxFiles) break;
      if (entry.type === 'dir') {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(entry.path, level + 1);
        continue;
      }
      scanned += 1;
      const ext = extname(entry.path);
      if (!['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.cs', '.c', '.cpp', '.h', '.hpp', '.md', '.json', '.yml', '.yaml', '.toml', '.env', '.sh', '.ps1', '.sql'].includes(ext) && !entry.name.startsWith('.env')) {
        continue;
      }
      const text = await safeRead(workspace, entry.path, 40000);
      if (!text) continue;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (patterns.some((p) => p.test(line))) {
          results.push(`${entry.path}:${i + 1}: ${line.trim().slice(0, 180)}`);
          if (results.length >= maxResults) break;
        }
      }
    }
  };
  await walk(root, 0);
  return results;
}

function summarizePackageJson(text: string): string[] {
  const lines: string[] = [];
  try {
    const pkg = JSON.parse(text);
    if (pkg.name) lines.push(`- name: ${pkg.name}`);
    if (pkg.version) lines.push(`- version: ${pkg.version}`);
    if (pkg.description) lines.push(`- description: ${pkg.description}`);
    if (pkg.type) lines.push(`- type: ${pkg.type}`);
    if (pkg.scripts && typeof pkg.scripts === 'object') {
      const scripts = Object.keys(pkg.scripts).slice(0, 12);
      if (scripts.length) lines.push(`- scripts: ${scripts.join(', ')}`);
    }
    const depCount = pkg.dependencies ? Object.keys(pkg.dependencies).length : 0;
    const devDepCount = pkg.devDependencies ? Object.keys(pkg.devDependencies).length : 0;
    lines.push(`- dependencies: ${depCount}, devDependencies: ${devDepCount}`);
    if (pkg.dependencies) {
      const deps = Object.entries(pkg.dependencies).slice(0, 15).map(([k, v]) => `${k}@${v}`);
      if (deps.length) lines.push(`- key dependencies: ${deps.join(', ')}`);
    }
    if (pkg.devDependencies) {
      const deps = Object.entries(pkg.devDependencies).slice(0, 12).map(([k, v]) => `${k}@${v}`);
      if (deps.length) lines.push(`- key devDependencies: ${deps.join(', ')}`);
    }
  } catch {
    lines.push('- (could not parse package.json)');
  }
  return lines;
}

async function performReverseEngineeringAnalysis(
  workspace: Workspace,
  target: string,
  focus: string,
  depth: number,
  doWebSearch: boolean,
): Promise<string> {
  const results: string[] = [];
  let analysisTarget = target;
  let clonedFrom: string | null = null;

  if (isRepoUrl(target)) {
    const repoUrl = normalizeRepoUrl(target);
    if (!workspace.run) {
      return [
        '# Reverse Engineering Analysis',
        `**Target:** ${target}`,
        '',
        'ERROR: Cloning a full external app requires shell access (local bridge or headless fs workspace).',
        'Connect the local bridge, then run this again to clone and analyze the repository automatically.',
        '',
        'You can also manually clone the repo into the workspace and run reverse_engineer on its local path.',
      ].join('\n');
    }
    const cloneRoot = '/__reverse_clones';
    const repoName = repoNameFromUrl(repoUrl);
    const dest = normalizePath(`${cloneRoot}/${repoName}-${Date.now().toString(36)}`);
    await workspace.mkdir(cloneRoot);
    const cloneCmd = `git clone --depth 1 ${shellQuote(repoUrl)} ${shellQuote(dest)}`;
    const clone = await workspace.run(cloneCmd, '/', 300000);
    const combined = `${clone.stdout}\n${clone.stderr}`.trim();
    if (clone.code !== 0) {
      return [
        '# Reverse Engineering Analysis',
        `**Target:** ${repoUrl}`,
        '',
        'ERROR: Failed to clone repository.',
        `Command: \`${cloneCmd}\``,
        `Exit: ${clone.code}${clone.timedOut ? ' (timed out)' : ''}`,
        combined ? `\n--- output ---\n${truncate(combined, 8000).text}` : '',
        '',
        'Ensure `git` is installed, the URL is accessible, and you have permission to clone it.',
      ].join('\n');
    }
    analysisTarget = dest;
    clonedFrom = repoUrl;
  }

  const normalizedTarget = normalizePath(analysisTarget);
  const knownFiles = await readKnownFiles(workspace, normalizedTarget);

  results.push('# Reverse Engineering Analysis');
  results.push(`**Target:** ${target}`);
  if (clonedFrom) {
    results.push(`**Cloned repository to:** ${normalizedTarget}`);
    results.push(`**Source:** ${clonedFrom}`);
  } else {
    results.push(`**Analyzed path:** ${normalizedTarget}`);
  }
  results.push(`**Focus:** ${focus}`);
  results.push(`**Depth:** ${depth}`);
  results.push('');

  const addSection = (title: string, content: string) => {
    results.push(`## ${title}`);
    results.push(content || '(no findings)');
    results.push('');
  };

  // Structure / architecture
  if (focus === 'structure' || focus === 'architecture' || focus === 'documentation' || focus === 'dependencies' || focus === 'patterns' || focus === 'security') {
    const tree = await buildTree(workspace, normalizedTarget, depth + 1, depth >= 3 ? 350 : 220);
    addSection('Project Structure', tree);
  }

  // Dependencies
  if (focus === 'dependencies' || focus === 'architecture' || focus === 'documentation') {
    const depLines: string[] = [];
    const pkg = knownFiles.find((f) => basename(f.path) === 'package.json');
    if (pkg) {
      depLines.push('### package.json');
      depLines.push(...summarizePackageJson(pkg.content));
    }
    for (const f of knownFiles) {
      const name = basename(f.path);
      if (name === 'package.json') continue;
      if (['requirements.txt', 'pyproject.toml', 'Pipfile', 'Cargo.toml', 'go.mod', 'composer.json', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts'].includes(name)) {
        depLines.push(`### ${name}`);
        depLines.push('```');
        depLines.push(truncate(f.content, 6000).text);
        depLines.push('```');
      }
    }
    if (!depLines.length) depLines.push('No common dependency manifests found at the target root.');
    if (doWebSearch) {
      depLines.push('');
      depLines.push('**Web lookup suggestions:** use `search_web`/`fetch_url` for changelogs, CVEs, latest versions, and migration guides for the dependencies above.');
    }
    addSection('Dependencies', depLines.join('\n'));
  }

  // Patterns / architecture signals
  if (focus === 'patterns' || focus === 'architecture') {
    const patternHits = await searchInWorkspace(workspace, normalizedTarget, [
      /\b(TODO|FIXME|HACK|XXX)\b/i,
      /\b(class|interface|extends|implements)\b/,
      /\b(useEffect|useState|createContext|Redux|zustand|mobx)\b/,
      /\b(express|fastify|koa|nestjs|django|flask|rails|spring)\b/i,
      /\b(controller|service|repository|factory|singleton|observer)\b/i,
    ], 25);
    const lines: string[] = [];
    if (patternHits.length) {
      lines.push('Notable code/pattern markers:');
      for (const hit of patternHits) lines.push(`- ${hit}`);
    } else {
      lines.push('No strong pattern markers found in sampled files (or target is small/binary-heavy).');
    }
    addSection('Code Patterns', lines.join('\n'));
  }

  // Security
  if (focus === 'security' || focus === 'architecture') {
    const secHits = await searchInWorkspace(workspace, normalizedTarget, [
      /\b(api[_-]?key|secret|password|passwd|private[_-]?key|token)\b\s*[:=]/i,
      /\beval\s*\(|\bexec\s*\(|child_process|subprocess|os\.system|pickle\.loads/i,
      /\b(innerHTML|dangerouslySetInnerHTML)\b/,
      /\bSELECT\b.+\bFROM\b/i,
    ], 30);
    const lines: string[] = [];
    if (secHits.length) {
      lines.push('Potential security-sensitive findings (review manually, may include false positives):');
      for (const hit of secHits) lines.push(`- ${hit}`);
    } else {
      lines.push('No obvious secrets/dangerous-pattern markers found in sampled files.');
    }
    addSection('Security Analysis', lines.join('\n'));
  }

  // Documentation
  if (focus === 'documentation' || focus === 'architecture') {
    const docLines: string[] = [];
    const readmes = knownFiles.filter((f) => /^readme/i.test(basename(f.path)));
    for (const r of readmes.slice(0, 2)) {
      docLines.push(`### ${basename(r.path)}`);
      docLines.push('```');
      docLines.push(truncate(r.content, 8000).text);
      docLines.push('```');
    }
    if (!readmes.length) docLines.push('No README found at target root.');
    const docker = knownFiles.find((f) => /^dockerfile$/i.test(basename(f.path)) || /^docker-compose/i.test(basename(f.path)));
    if (docker) docLines.push(`- Container/config present: ${basename(docker.path)}`);
    const tsconfig = knownFiles.find((f) => basename(f.path) === 'tsconfig.json');
    if (tsconfig) docLines.push('- TypeScript config present: tsconfig.json');
    if (doWebSearch) {
      docLines.push('');
      docLines.push('**Web lookup suggestions:** use `search_web`/`fetch_url` for official docs, API references, release notes, and migration guides for detected frameworks/libraries.');
    }
    addSection('Documentation', docLines.join('\n'));
  }

  if (clonedFrom) {
    results.push('## Clone Orchestration');
    results.push(`- Repository cloned with \`git clone --depth 1\` into \`${normalizedTarget}\`.`);
    results.push('- You can continue exploring this path with `list_files`, `read_file`, `search_files`, or run further `reverse_engineer` passes with a different `focus`.');
  }

  return results.join('\n');
}

/* -------------------------------------------------------------- approvals */

export async function buildApproval(
  name: string,
  args: Record<string, any>,
  workspace: Workspace,
  settings: AppSettings,
): Promise<ApprovalRequest | null> {
  const kind = approvalKind(name);
  if (!kind) return null;
  if (kind === 'command' && settings.autoApproveCommands) return null;
  if (kind === 'write' && settings.autoApproveWrites) return null;

  if (kind === 'command') {
    return {
      kind,
      title: 'Run a shell command',
      detail: 'This executes on your device through the local bridge.',
      command: asString(args.command),
    };
  }

  if (kind === 'subagent') {
    const task = asString(args.task).replace(/\s+/g, ' ').trim();
    return {
      kind,
      title: 'Run a subagent',
      detail: task ? `${task.slice(0, 180)}${task.length > 180 ? '…' : ''}` : 'Delegate a task to a child agent.',
    };
  }

  if (name === 'delete_path') {
    const path = normalizePath(asString(args.path));
    let size = '';
    try {
      const info = await workspace.list(dirname(path));
      const entry = info.find((e) => e.name === basename(path));
      size = entry?.size ? ` (${humanSize(entry.size)})` : '';
    } catch {
      /* ignore */
    }
    return {
      kind,
      title: 'Delete',
      detail: `${path}${size} will be removed. This cannot be undone from the UI.`,
      path,
    };
  }

  if (name === 'write_file' || name === 'edit_file') {
    const path = normalizePath(asString(args.path));
    let before = '';
    let existed = true;
    try {
      before = await workspace.read(path);
    } catch {
      existed = false;
    }
    let after = asString(args.content, '');
    if (name === 'edit_file') {
      const oldString = asString(args.old_string);
      const newString = asString(args.new_string);
      after = args.replace_all ? before.split(oldString).join(newString) : before.replace(oldString, newString);
    }
    // Never ask for approval when the write would not change anything visible
    // (identical content, line-ending-only or trailing-newline-only edits).
    // `edit_file` cannot create a file, so a missing file is also a no-op;
    // `write_file` keeps its prompt so creating an empty file is still gated.
    if (!hasVisibleChange(before, after) && (name === 'edit_file' || existed)) return null;
    return {
      kind,
      title: existed ? `Edit ${basename(path)}` : `Create ${basename(path)}`,
      detail: existed
        ? `${path} · ${before.split('\n').length} → ${after.split('\n').length} lines`
        : `${path} · new file in ${workspace.label}`,
      path,
      diff: { path, before, after },
    };
  }

  if (name === 'move_path') {
    return {
      kind,
      title: 'Move',
      detail: `${args.from} → ${args.to}`,
      path: String(args.to ?? ''),
      fromPath: String(args.from ?? ''),
    };
  }

  if (name === 'scaffold_project') {
    const template = asString(args.template);
    const path = normalizePath(asString(args.path, '/'));
    return {
      kind,
      title: `Scaffold ${template || 'project'}`,
      detail: `Create ${template} template in ${path}${args.force ? ' (overwrite template files)' : ''}.`,
      path,
    };
  }

  return {
    kind,
    title: 'Create folder',
    detail: String(args.path ?? ''),
    path: String(args.path ?? ''),
  };
}