# szrai

A browser-native AI coding agent. Bring your own provider keys, point it at a real folder, and it reads, edits, previews, and runs code — no backend account, no telemetry, and your keys stay in your browser.

![stack](https://img.shields.io/badge/stack-React%2019%20%C2%B7%20Vite%20%C2%B7%20TypeScript-c7f64f)
![license](https://img.shields.io/badge/license-MIT-blue)
![status](https://img.shields.io/badge/status-active%20development-2ea043)

> **szrai** (say "caeser ai") is a local-first coding workspace: chat with an agent, let it use real tools against a real project, review every diff, and keep the workflow on your device.

## What it does

- **Multi-provider mesh.** Dahl, NVIDIA NIM, OpenRouter and Cerebras ship pre-wired. Any OpenAI-compatible gateway, Anthropic, Gemini, Stability AI image generation, Groq, DeepSeek, Mistral, xAI, Together, Fireworks, Ollama, LM Studio or a custom /v1 endpoint also works.
- **Capability-routed media.** Ask for an image or video in chat; SZRAI chooses a connected model with the matching generation capability, shows the result inline, and lets you download it or save it under /generated in the linked workspace.
- **Real key testing.** Chat providers are checked for reachability, auth, live model availability and a real one-token completion, then optionally tool-calling. Stability AI uses an account-key check and lists its supported image services without spending generation credits.
- **Automatic routing.** Equivalent provider/model connections rotate across requests; if one fails *before* streaming anything, szrai retries the next connection and reports each hop. For multi-step tasks, available models can independently analyze planned work in parallel while one lead model performs edits.
- **Resizable workspace.** Drag or keyboard-adjust the sidebar and preview widths; sizes persist locally.
- **Real device access.**
  - *Projects* — link multiple browser folders or bridge roots. Each project keeps its own chats; switch projects from the Workspace panel.
  - *Browser folder* — File System Access API. Folder handles are remembered in IndexedDB and permission is re-requested when needed.
  - *Optional local bridge* — 
pm run bridge enables shell commands and project dev-server previews through a token-authenticated loopback socket. Browser-folder file access and static previews do not require it.
- **seezrr.** A second, read-only assistant chat in the rail (brain icon) with its own history. It can list and read — never write — files across all linked projects, so you can ask it to describe, compare or explain projects while the main agent does the editing. Ask it to "write a prompt for my app" — or simply describe a change you want ("add a checkout feature to my app") — and it will mesh-review the project (read-only, in parallel from up to two other models) and pop a card with the generated prompt, ready to edit and send straight into the project's szrai chat.
- **Agent loop that actually edits.** Streaming, native tool calls, plan mode, approval gates with line diffs, checkpoints you can restore, and an optional unlimited step mode (stop runs manually).
- **Review every change.** The *Changes* tab diffs each file the agent touched (create / edit / delete), with per-file and revert-all buttons. Reverts write the pre-run bytes back, so nothing depends on git.
- **Session takes.** Completed agent runs and editor saves are automatically saved as takes in local IndexedDB. Each take captures every project open at the time, all project and seezrr chats, and the code milestones reached in each project. Named takes can be exported as a portable .take.json or restored to their tracked file versions.
- **Local learning.** Teach szrai a standing preference with /learn, the **Remember** chip on a message, or the **Learning** panel, and it applies that preference to every future request. Rules are stored on this device only, are scoped to all projects or one project, and are always visible and editable. Nothing is uploaded or trained into a model.
- **Context that keeps working.** Long threads are trimmed automatically to fit the smallest context window in the mesh (whole old turns dropped, oversized tool output clipped). /compact asks the model for a dense handoff brief and starts a fresh thread seeded with it.
- **Live preview.** Static HTML/CSS/JS is served from an in-memory snapshot through a service worker, so there is no build step. React/Vite/Next projects can use *dev server* mode through the bridge.
- **Pick & polish.** In the Preview tab, hit the crosshair tool and click any element in the rendered app. The picker captures a selector, bounding rect and computed-style snapshot plus a markup excerpt, then hands them to a small "Pick & polish" card. Write the fix you want (or accept the default) and **Send to agent** — the change is applied as a targeted, low-invasive edit instead of a full redesign. Picking works in snapshot preview; dev-server previews are not yet pickable. Esc cancels.
- **Modern design guidance.** The agent builds websites with a modern-design system in its operating rules: design tokens (custom properties, oklch/color-mix), fluid typography via clamp(), container queries for self-adapting components, intrinsic grids, @layer/:has()/subgrid/logical properties, restrained color, accessibility (AA contrast, focus, semantics), motion and performance constraints, plus anti-AI-slop bans. Projects can add their own DESIGN.md and it is auto-loaded like other project rules.
- **Editor + command palette.** CodeMirror 6 with syntax highlighting, @ file mentions, / commands, Ctrl/Cmd+K palette, Shift+Tab plan mode.

## Quick start

`ash
npm install
npm run dev            # http://localhost:5173
`

Open **Provider mesh**, add a connection, paste a key and press **Test + list**. SZRAI checks the key and loads the provider's available models; choose one to enable that connection. **Add model** creates another connection using the same key for model-specific failover. Image/video requests use dedicated generation models on connected Google, NVIDIA NIM, and OpenAI connections. Results stay in browser storage until downloaded or saved to a workspace. Open **Workspace** and link a folder (Chrome/Edge/Arc), or start the bridge:

`ash
npm run bridge                    # workspace = current folder
node bridge/server.mjs --root .   # same
node bridge/server.mjs --root C:\code\app --port 4317
node bridge/server.mjs --allow-any # full disk (be careful)
`

The bridge prints a token. Paste the URL and token into **Settings → Workspace → Bridge**.

## Providers

| Provider | Protocol | Base URL | Notes |
| --- | --- | --- | --- |
| Dahl | OpenAI | https://inference.dahl.global/v1 | Allocate token balance before testing. |
| NVIDIA NIM | OpenAI | https://integrate.api.nvidia.com/v1 | Defaults to Nemotron 3.5 Lightning. Media generation uses Cosmos 3 Nano through NVIDIA's hosted API. |
| OpenRouter | OpenAI | https://openrouter.ai/api/v1 | Sends HTTP-Referer / X-Title. |
| Cerebras | OpenAI | https://api.cerebras.ai/v1 | Very fast; great for long tool loops. |
| Anthropic | Anthropic | https://api.anthropic.com/v1 | Uses nthropic-dangerous-direct-browser-access. |
| Gemini | Google | https://generativelanguage.googleapis.com/v1beta | x-goog-api-key; Nano Banana generates images and Gemini Omni generates video. |
| Others | OpenAI-compatible | editable | Any /v1, vLLM, LiteLLM, Azure gateway… |


pm run dev proxies provider requests through Vite (/__proxy?url=) so CORS is not a problem. That relay is **dev-only**. In a production build the browser calls providers directly, and if that is blocked it falls back to the bridge relay (POST/GET /proxy?url=) when the local bridge is connected. The relay forwards only provider headers (uthorization, x-api-key, x-goog-api-key, nthropic-*) plus content-type/ccept, streams responses back untouched, and requires the bridge token.

### LAN collaboration

The local bridge can host an authenticated, real-time collaboration room for people on the same trusted Wi-Fi/LAN:

`ash
node bridge/server.mjs --root . --host 0.0.0.0
`

In SZRAI, open **Collaborate → Host a room**. Share the printed LAN bridge address, room ID, and the room invite code privately. Teammates enter those values under **Join a room**; they do **not** need the bridge token. The invite code only authorizes collaboration endpoints, not shell or general file access. Room chat, presence, proposals, votes, and merge notifications stream live. Each proposal captures file contents as a separate review branch; every currently connected collaborator must approve before merge, and merge rejects files whose shared base changed. A merge writes into the bridge host's workspace and is also applied to connected collaborators' linked workspaces only when their files still match the proposal base (already-merged copies are left alone; divergent files are preserved).

Collaborators also need the SZRAI web app open on their devices. To serve the development app on the LAN, run 
pm run dev -- --host 0.0.0.0 on the host machine and open its LAN address on each device; otherwise each person can run SZRAI locally and connect to the host bridge URL from the Collaborate panel.

Rooms and proposals are held in bridge memory and are cleared when the bridge stops. LAN access depends on the host firewall allowing the bridge port. Do not expose the bridge to the public internet or share the bridge token; use only a trusted private network. These are SZRAI review branches, not Git branches or a replacement for Git history.

## Agent tools

list_files · 
ead_file · search_files · write_file · edit_file · make_dir · delete_path · move_path · 
un_command · generate_media · set_plan · spawn_subagent

Writes and commands are gated by approval (diffs shown) unless you disable the gate in Settings. Edits that would produce no visible change — identical content, CRLF↔LF churn, or a lone trailing newline — are skipped entirely: no approval prompt, no redundant write, and no +0 / -0 entry in the Changes tab. Every real mutation captures a checkpoint first — the dock shows **undo last**, and the **Changes** tab keeps a per-file diff you can revert individually or all at once.

### Subagents

The lead agent can call spawn_subagent for isolated work such as focused research, reading a subsystem, drafting a test, or a self-contained fix. Give the child a complete task and the expected result. It runs in the same workspace and mode with a fresh conversation, a bounded step cap (2–12, default 8), and an optional 	ools allow-list. workdir scopes file tools and the shell's default cwd to a subfolder; shell commands can still reach any path the bridge itself allows. Subagents run **sequentially** inside the lead's tool call, cannot spawn their own subagents, and are capped at four per lead run. Media generation and cross-model plan review stay with the lead.

Child edits use the exact same approval gate, checkpoints, usage accounting, routing state and Changes journal as lead edits — delegation does not bypass safety. A permission rule for spawn_subagent can force an approval prompt before delegation; otherwise spawning is allowed by default. The lead remains responsible for verifying the result and writing the final answer. The child's task, compact action log and result are visible in the tool card, progress is labelled subagent in the activity strip, and delegated approval requests carry a **subagent** marker with rebased file paths.

### Headless mode (scripts / CI)


pm run dev also exposes a dev-only headless agent endpoint that runs the same agent loop without the UI:

`
POST /api/agent/run
{
  "prompt": "Fix the failing test",
  "rootDir": "/c/Users/oyin/code/app",
  "settings": { "providerId": "openai", "baseUrl": "https://api.openai.com/v1", "apiKey": "…", "model": "gpt-4o" },
  "mode": "build",
  "maxSteps": 24,
  "approve": true,
  "timeoutMs": 300000
}
`

It responds with newline-delimited JSON: status / 	ext / 
easoning / 	ool / done / error events as they happen, then a final { "type": "result", … } line. Set pprove: false to run with mutating actions denied instead of auto-approved.

### Permission rules

Settings → Agent → **Permission rules** holds an allow / deny / ask rule list. Rules are scoped per tool (or * for all) with an optional regex pattern for shell commands (
un_command); mutating paths outside the workspace root are denied unless an explicit allow rule permits them. Auto-approve toggles remain as coarse overrides; custom rules take precedence in the agent loop.

Completed agent runs and editor saves automatically update a take in local IndexedDB. A take is a snapshot of the work session: every linked project open at that moment (name, kind, preview/dev settings — never bridge tokens), all project chats plus seezrr chats, and every code milestone tagged with the project that owns it. Per-project milestones are also mirrored to /milestones/<project>.json in each linked workspace; a legacy global /milestones/milestones.json is moved into the current project on first load. In the **Takes** panel you can save a named take, download its portable .take.json, restore its tracked file versions, or delete it. A take includes chats and tool activity, so treat files as private. **Restore code** writes each project's milestones back to that project and only replaces paths recorded in the take; unrelated workspace files are left untouched.

The provider mesh supports multiple keys and model connections. SZRAI uses the active connection first and fails over to another healthy connection if the request fails before it starts streaming; it does not run competing file-edit agents in parallel, which could create conflicting changes. Model connections can share a key to allow fallback to another model. Image requests route to GPT Image, Nano Banana, or Cosmos 3 Nano; video requests route to Gemini Omni or Cosmos 3 Nano. OpenAI's Sora video API is no longer available.

## Project rules

szrai auto-loads the first existing file from: AGENTS.md, CLAUDE.md, .szrai/rules.md, .cursorrules, .github/copilot-instructions.md.

## Learning

szrai gets more suited to you the more you use it, through **explicit, local preferences** rather than silent inference or cloud training:

- Type /learn <preference> in chat to save a rule instantly (e.g. /learn Always use semicolons in TypeScript).
- Click **Remember** on any of your messages to open the Learning panel with that text ready to edit.
- Open the **Learning** rail item or run **Open learning** from the command palette to add, scope, review or delete rules. A preference can apply to **all projects** or just the **active project**.
- If you write a short standing instruction in normal chat (starting with *always*, *never*, *please*, *from now on*, *remember*, *I prefer*, etc.), szrai shows a non-blocking card offering to save it. It never saves silently.

Saved rules are injected into the agent's system prompt ahead of every request, after any project rules. They are capped at 20 rules / 4,000 characters so they cannot crowd out the actual task. Repeatedly teaching the same preference reinforces it instead of duplicating it. All learned data lives in IndexedDB, is included in **Wipe all local data**, and is never sent anywhere except as part of your normal prompts to your configured provider.

## Keybindings

| Keys | Action |
| --- | --- |
| Ctrl/Cmd+K | Command palette |
| Ctrl/Cmd+B | Toggle preview/editor stage |
| Shift+Tab | Toggle plan/build mode |
| Enter / Shift+Enter | Send / newline |
| @ / / | Attach file / slash commands |
| Ctrl/Cmd+S | Save in the editor |
| Esc | Close modal / stop the agent |

## Security model

- Keys live in localStorage on this origin. There is no server, so nobody else receives them — but any script on this origin can read them. Use scoped keys with spend limits.
- The bridge binds to 127.0.0.1 by default, requires an x-bridge-token for workspace/shell routes, blocks path escapes unless --allow-any, caps request/response sizes, and kills runaway commands. LAN collaboration uses a separate room invite code and does not expose the bridge token to guests.
- The provider relay on the bridge is token-authed, only accepts http(s) targets, and forwards provider headers — not cookies or arbitrary browser headers.
- The preview iframe is sandboxed. Snapshot mode only serves text files under the workspace root.
- Never approve a command you do not understand.

## Known limits

- Snapshot preview is for static sites. Framework projects need dev-server mode (bridge required).
- Workspace search indexes a bounded file set, and static snapshots are capped (scaled down on low-memory devices); very large trees/assets may be omitted. Framework projects should use dev-server preview. Generated media is loaded when scrolled into view, and video playback is deferred until requested.
- No LSP, so no type-aware refactors; the agent verifies by reading and by running your build/tests.
- Automatic trimming is heuristic (roughly 4 characters per token) and reserves headroom for the system prompt and tools. /compact is still the cleaner option for very long threads.
- The Changes journal is stored locally per project and capped at 120 entries; each entry records the first and latest state per chat/file, not every intermediate edit. Takes export those tracked snapshots, not a full copy of the workspace or binary assets.
- Per-tool undo checkpoints remain in memory for the current app session; named takes persist independently.
- In production without the bridge connected, providers that block browser CORS still fail; connect the bridge to use its relay.

## Development

`ash
npm run dev        # Vite dev server + provider proxy
npm run build      # production build
npm run preview    # preview the production build
npm run typecheck  # TypeScript check
npm test           # node --test
npm run bridge     # local file/shell bridge
`

## Layout

`
src/
  lib/            agent loop, router, tools, providers, workspace backends
  components/     chat, composer, mesh, stage, settings, palette
bridge/server.mjs loopback file + shell bridge
public/preview-sw.js  snapshot preview service worker
public/szrai-logo.png  downloadable SZRAI logo
`

## License

MIT. See [LICENSE](./LICENSE).
