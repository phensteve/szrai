import { looksBinary, type Workspace } from './workspace';

const PREFIX = '/__preview__/';
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.next',
  'coverage',
  'takes',
  'milestones',
  '.turbo',
  '.cache',
  '.parcel-cache',
  '.svelte-kit',
  '.nuxt',
  '.output',
  'storybook-static',
  '.vercel',
  '.idea',
  '.vscode',
  '__pycache__',
  '.pytest_cache',
  'target',
  'vendor',
  '.venv',
  'venv',
]);

const SKIP_DIRS_DEEP = new Set(['dist', 'build', 'out']);

const TEXT_EXTENSIONS = new Set([
  'html',
  'htm',
  'css',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'mts',
  'cts',
  'json',
  'svg',
  'txt',
  'md',
  'mdx',
  'xml',
  'xhtml',
  'webmanifest',
  'map',
  'csv',
  'tsv',
  'yml',
  'yaml',
  'toml',
  'ini',
  'env',
  'graphql',
  'gql',
  'vue',
  'svelte',
  'astro',
  'scss',
  'sass',
  'less',
  'styl',
  'postcss',
]);

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'ico',
  'bmp',
  'cur',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'mp3',
  'wav',
  'ogg',
  'm4a',
  'aac',
  'flac',
  'mp4',
  'webm',
  'mov',
  'm4v',
  'ogv',
  'wasm',
  'pdf',
]);

export type PreviewFile =
  | { type: 'text'; content: string }
  | { type: 'binary'; base64: string };

export interface SnapshotResult {
  files: Record<string, PreviewFile>;
  count: number;
  bytes: number;
  skipped: number;
}

export function previewText(files: Record<string, PreviewFile>, path: string): string | null {
  const file = files[path];
  return file?.type === 'text' ? file.content : null;
}

export function previewSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

function waitForActiveWorker(registration: ServiceWorkerRegistration, timeoutMs: number): Promise<boolean> {
  if (registration.active) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const onUpdateFound = () => {
      registration.installing?.addEventListener('statechange', check);
      check();
    };
    const finish = (active: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      registration.removeEventListener('updatefound', onUpdateFound);
      navigator.serviceWorker.removeEventListener('controllerchange', check);
      registration.installing?.removeEventListener('statechange', check);
      registration.waiting?.removeEventListener('statechange', check);
      resolve(active);
    };
    const check = () => {
      if (registration.active) finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    registration.addEventListener('updatefound', onUpdateFound);
    navigator.serviceWorker.addEventListener('controllerchange', check);
    registration.installing?.addEventListener('statechange', check);
    registration.waiting?.addEventListener('statechange', check);
    check();
  });
}

export async function registerPreviewWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!previewSupported()) return null;
  if (registrationPromise) return registrationPromise;
  registrationPromise = (async () => {
    try {
      const registration =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.register('/preview-sw.js', { scope: '/' }));
      if (!(await waitForActiveWorker(registration, 5000))) return null;
      return registration;
    } catch {
      return null;
    }
  })();
  const registration = await registrationPromise;
  if (!registration) registrationPromise = null;
  return registration;
}

export async function pushPreviewFiles(
  projectId: string,
  files: Record<string, PreviewFile>,
): Promise<boolean> {
  if (!previewSupported()) return false;
  const reg = await registerPreviewWorker();
  const target = reg?.active ?? navigator.serviceWorker.controller;
  if (!target) return false;

  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      channel.port1.close();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 5000);
    channel.port1.onmessage = (event: MessageEvent<{ ok?: boolean }>) => finish(event.data?.ok === true);
    channel.port1.onmessageerror = () => finish(false);
    try {
      target.postMessage({ type: 'szr:files', projectId, files }, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}

export function previewUrl(projectId: string, nonce = Date.now()): string {
  return `${PREFIX}${encodeURIComponent(projectId)}/index.html?t=${nonce}`;
}

/** Builds the static preview snapshot, including common binary web assets. */
export async function collectPreviewFiles(
  workspace: Workspace,
  overrides: Partial<{ maxFiles: number; maxBytesPerFile: number; maxTotalBytes: number; maxDepth: number }> = {},
): Promise<SnapshotResult> {
  const deviceMemory = typeof navigator === 'undefined'
    ? undefined
    : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const isSmallDevice = typeof navigator !== 'undefined' &&
    (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth <= 768);
  const lowMemory = deviceMemory !== undefined ? deviceMemory <= 4 : isSmallDevice;
  const limits = {
    maxFiles: lowMemory ? 220 : 400,
    maxBytesPerFile: lowMemory ? 1_000_000 : 2_000_000,
    maxTotalBytes: lowMemory ? 8_000_000 : 16_000_000,
    maxDepth: lowMemory ? 5 : 6,
    ...overrides,
  };
  const files: Record<string, PreviewFile> = {};
  let count = 0;
  let bytes = 0;
  let skipped = 0;
  const queuedFiles: Array<{ path: string; name: string; size?: number }> = [];
  const maxDirectories = lowMemory ? 200 : 600;
  const maxQueuedFiles = limits.maxFiles * 4;
  let frontier = [{ path: '/', depth: 0 }];
  let directoriesVisited = 0;

  while (frontier.length && directoriesVisited < maxDirectories && queuedFiles.length < maxQueuedFiles) {
    const batch = frontier.splice(0, 4);
    directoriesVisited += batch.length;
    const listings = await Promise.all(batch.map(async (directory) => {
      try {
        return { directory, entries: await workspace.list(directory.path) };
      } catch {
        return { directory, entries: [] };
      }
    }));
    const next: typeof frontier = [];
    for (const { directory, entries } of listings) {
      for (const entry of entries) {
        if (entry.type === 'dir') {
          if (directory.depth < limits.maxDepth && !SKIP_DIRS.has(entry.name) &&
            !(SKIP_DIRS_DEEP.has(entry.name) && directory.depth > 1)) {
            next.push({ path: entry.path, depth: directory.depth + 1 });
          }
          continue;
        }
        const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
        if (queuedFiles.length >= maxQueuedFiles) {
          skipped++;
        } else if (TEXT_EXTENSIONS.has(ext) || BINARY_EXTENSIONS.has(ext)) {
          queuedFiles.push({ path: entry.path, name: entry.name, size: entry.size });
        } else {
          skipped += 1;
        }
      }
    }
    frontier = next;
  }

  const priority = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'html' || ext === 'htm') return 0;
    if (['css', 'scss', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'].includes(ext)) return 1;
    if (ext === 'json') return 2;
    if (TEXT_EXTENSIONS.has(ext)) return 3;
    return 4;
  };
  queuedFiles.sort((a, b) => priority(a.name) - priority(b.name) || a.path.localeCompare(b.path));

  // Read only a few assets at once; this bounds peak memory on low-RAM devices.
  let nextFile = 0;
  const readWorker = async () => {
    while (nextFile < queuedFiles.length && count < limits.maxFiles && bytes < limits.maxTotalBytes) {
      const file = queuedFiles[nextFile++];
      if (file.size && file.size > limits.maxBytesPerFile) {
        skipped += 1;
        continue;
      }
      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
      const isText = TEXT_EXTENSIONS.has(ext);
      const isBinary = BINARY_EXTENSIONS.has(ext);
      try {
        if (isText) {
          const content = await workspace.read(file.path);
          const size = new TextEncoder().encode(content).byteLength;
          if (looksBinary(content) || size > limits.maxBytesPerFile || bytes + size > limits.maxTotalBytes) {
            if (looksBinary(content) && workspace.readBytes && isBinary) {
              const raw = await workspace.readBytes(file.path);
              if (raw.byteLength <= limits.maxBytesPerFile && bytes + raw.byteLength <= limits.maxTotalBytes) {
                files[file.path] = { type: 'binary', base64: bytesToBase64(raw) };
                count++;
                bytes += raw.byteLength;
              } else skipped++;
            } else skipped++;
            continue;
          }
          files[file.path] = { type: 'text', content };
          count++;
          bytes += size;
        } else if (workspace.readBytes) {
          const raw = await workspace.readBytes(file.path);
          if (raw.byteLength > limits.maxBytesPerFile || bytes + raw.byteLength > limits.maxTotalBytes) {
            skipped++;
            continue;
          }
          files[file.path] = { type: 'binary', base64: bytesToBase64(raw) };
          count++;
          bytes += raw.byteLength;
        } else skipped++;
      } catch {
        skipped++;
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, () => readWorker()));
  return { files, count, bytes, skipped };
}

export function collectPreviewFilesFromMap(source: Record<string, string>): SnapshotResult {
  const files: Record<string, PreviewFile> = {};
  let bytes = 0;
  for (const [path, content] of Object.entries(source)) {
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    files[path] = { type: 'text', content };
    bytes += content.length;
  }
  return { files, count: Object.keys(files).length, bytes, skipped: 0 };
}
