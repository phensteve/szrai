import { useEffect, useMemo, useState } from 'react';
import type { AppSettings } from '../types';
import { Icon } from './Icon';
import { Modal } from './ui';

type Provider = 'github-pages' | 'cloudflare-pages';

export function DeployModal({
  open,
  onClose,
  settings,
  onPatchSettings,
  onDeploy,
  workspaceLabel,
  initialProvider,
  hasBridge,
}: {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onPatchSettings: (patch: Partial<AppSettings>) => void;
  onDeploy: (provider: Provider, prompt: string) => void;
  workspaceLabel?: string;
  initialProvider?: Provider;
  hasBridge?: boolean;
}) {
  const [provider, setProvider] = useState<Provider>(initialProvider ?? 'cloudflare-pages');
  const [ghToken, setGhToken] = useState('');
  const [cfToken, setCfToken] = useState('');
  const [cfAccount, setCfAccount] = useState('');
  const [projectName, setProjectName] = useState('');
  const [outputDir, setOutputDir] = useState('dist');
  const [buildCmd, setBuildCmd] = useState('npm run build');

  useEffect(() => {
    if (!open) return;
    if (initialProvider) setProvider(initialProvider);
    const env = settings.envVars ?? {};
    setGhToken(env.GITHUB_TOKEN || env.GH_TOKEN || '');
    setCfToken(env.CLOUDFLARE_API_TOKEN || '');
    setCfAccount(env.CLOUDFLARE_ACCOUNT_ID || '');
  }, [open, settings.envVars]);

  const saveEnv = () => {
    const next = { ...(settings.envVars ?? {}) };
    if (ghToken.trim()) next.GITHUB_TOKEN = ghToken.trim(); else { delete next.GITHUB_TOKEN; delete next.GH_TOKEN; }
    if (cfToken.trim()) next.CLOUDFLARE_API_TOKEN = cfToken.trim(); else delete next.CLOUDFLARE_API_TOKEN;
    if (cfAccount.trim()) next.CLOUDFLARE_ACCOUNT_ID = cfAccount.trim(); else delete next.CLOUDFLARE_ACCOUNT_ID;
    onPatchSettings({ envVars: next });
  };

  const ready = useMemo(() => {
    if (provider === 'github-pages') return true;
    return !!cfToken.trim() && !!cfAccount.trim();
  }, [provider, cfToken, cfAccount]);

  const start = () => {
    saveEnv();
    const common = `Project workspace: ${workspaceLabel || 'current workspace'}.
Use deploy_project for preflight, then run the actual deploy through run_command with normal approvals.
Build command: ${buildCmd || '(detect)'}
Output directory: ${outputDir || '(detect)'}
Never print secrets. If a tool/auth is missing, tell me exactly what to install or connect.`;
    const prompt = provider === 'github-pages'
      ? `Deploy this project to GitHub Pages. ${common}
Requirements: git repo initialized, remote configured, GITHUB_TOKEN/GH_TOKEN available if needed. Build the project if needed, confirm output contains index.html, deploy to GitHub Pages (gh-pages or GitHub Actions), and report the live URL / next steps.`
      : `Deploy this project to Cloudflare Pages. ${common}
Cloudflare project name: ${projectName || '(infer from package.json or folder name)'}
Requirements: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set. Build the project if needed, confirm output contains index.html, run wrangler pages deploy, and report the live URL.`;
    onDeploy(provider, prompt);
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title="Deploy project" subtitle="Ship your current workspace to GitHub Pages or Cloudflare Pages through the bridge." wide>
      <div style={{ display: 'grid', gap: 16 }}>
        <div className="choice-grid">
          <button className={`choice ${provider === 'github-pages' ? 'on' : ''}`} onClick={() => setProvider('github-pages')}>
            <Icon name="github" size={16} />
            <strong>GitHub Pages</strong>
            <em>Deploy static output to a GitHub repo/Pages. Needs git and repo access.</em>
          </button>
          <button className={`choice ${provider === 'cloudflare-pages' ? 'on' : ''}`} onClick={() => setProvider('cloudflare-pages')}>
            <Icon name="cloud" size={16} />
            <strong>Cloudflare Pages</strong>
            <em>Deploy with Wrangler. Needs Cloudflare API token and account ID.</em>
          </button>
        </div>

        <div className="setting-card">
          <div className="card-head"><strong>Build settings</strong></div>
          <div className="field"><label>Build command</label><input value={buildCmd} onChange={(e) => setBuildCmd(e.target.value)} placeholder="npm run build" /></div>
          <div className="field"><label>Output directory</label><input value={outputDir} onChange={(e) => setOutputDir(e.target.value)} placeholder="dist" /></div>
          {provider === 'cloudflare-pages' && (
            <div className="field"><label>Cloudflare project name (optional)</label><input value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="my-app" /></div>
          )}
        </div>

        <div className="setting-card">
          <div className="card-head"><strong>Account connection</strong></div>
          {provider === 'github-pages' ? (
            <>
              <p className="micro">Use a GitHub token with repo/Pages access, or authenticate `gh` on the bridge machine. Token is saved locally as an env var.</p>
              <div className="row-gap" style={{ marginBottom: 8 }}>
                <a className="btn tiny" href="https://github.com/settings/tokens/new" target="_blank" rel="noreferrer"><Icon name="external-link" size={12} /> Create GitHub token</a>
              </div>
              <div className="field"><label>GITHUB_TOKEN / GH_TOKEN</label><input type="password" value={ghToken} onChange={(e) => setGhToken(e.target.value)} placeholder="ghp_..." /></div>
            </>
          ) : (
            <>
              <p className="micro">Create a Cloudflare API token with Pages permissions. Tokens are saved locally as env vars and passed to bridge commands.</p>
              <div className="row-gap" style={{ marginBottom: 8 }}>
                <a className="btn tiny" href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer"><Icon name="external-link" size={12} /> Create Cloudflare token</a>
                <a className="btn tiny" href="https://dash.cloudflare.com/" target="_blank" rel="noreferrer"><Icon name="external-link" size={12} /> Find account ID</a>
              </div>
              <div className="field"><label>CLOUDFLARE_API_TOKEN</label><input type="password" value={cfToken} onChange={(e) => setCfToken(e.target.value)} placeholder="token" /></div>
              <div className="field"><label>CLOUDFLARE_ACCOUNT_ID</label><input value={cfAccount} onChange={(e) => setCfAccount(e.target.value)} placeholder="account id" /></div>
            </>
          )}
          <div className="row-gap" style={{ marginTop: 8 }}>
            <button className="btn tiny" onClick={saveEnv}><Icon name="save" size={12} /> Save credentials locally</button>
          </div>
        </div>

        <div className="warn-block">
          <Icon name="alert" size={14} />
          <div>
            <strong>{hasBridge ? 'Bridge connected.' : 'Bridge required for deploy commands.'}</strong>
            <p>{hasBridge
              ? 'SZRAI will save env vars locally, preflight the project, and run deploy commands through the bridge after you approve them. Secrets are never printed.'
              : 'Connect the local bridge first (Settings > Workspace, or run `npm run bridge`), then come back to deploy. You can still save credentials now.'}</p>
          </div>
        </div>

        <div className="row-end">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn"
            onClick={() => {
              saveEnv();
              const prompt = `Check and install deploy prerequisites for ${provider === 'github-pages' ? 'GitHub Pages' : 'Cloudflare Pages'} on this machine through the bridge. Use setup_deploy first, then report what is installed/missing. For missing tools, propose safe install commands for the detected OS and run them only after I approve. Do not install anything destructive. After setup, summarize what is ready.`;
              onDeploy(provider, prompt);
              onClose();
            }}
          >
            <Icon name="wrench" size={13} /> Check / install tools
          </button>
          <button className="btn primary" onClick={start} disabled={!ready}>
            <Icon name="play" size={13} /> Deploy with agent
          </button>
        </div>
      </div>
    </Modal>
  );
}