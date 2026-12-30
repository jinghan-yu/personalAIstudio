# Personal AI Studio

**A self-hosted, mobile-first AI Research & Coding Workbench for Antigravity (`agy`), OpenAI Codex (`codex`), and Claude Code (`claude`) — with native iOS/Desktop PWA push notifications, scheduled patrols, and a cross-engine Personal Assistant.**

> **简体中文简介**：自托管、手机端体验接近原生 App 的三引擎 AI 科研与开发工作台——统一接入 `agy` / `codex` / `claude` CLI 订阅，支持**免装第三方 App 的 iPhone 锁屏原生推送**、**后台定时巡检**、**跨引擎共享个人事务助理**、**实验室多人隔离**，内置 4 套 Agent Skills，**无需服务器/VPS，3 分钟一键部署**。
>
> 📖 **[点击阅读完整中文文档 (README.zh-CN.md)](./README.zh-CN.md)** · English below

---

## Why Research Studio?

Most CLI agents (`agy`, `codex`, `claude`) are amazing in a desktop terminal, yet painful to monitor or steer from your phone while experiments are running. Research Studio wraps whichever CLIs you already have installed on your laptop, lab workstation, or Mac mini into a **fast, native-feeling PWA**:

- **Unified 3-Engine Workbench (`agy` · `codex` · `claude`)**: Auto-detects installed CLIs (works even if you only have 1 engine). Reuses your existing subscriptions — no extra API keys required.
- **Native Mid-Run Steering (Follow-Up Without Aborting)**: Send course-corrections or follow-up instructions *while* a task is actively running — powered by each CLI's native interactive protocol (`codex app-server` `turn/steer`, `agy acp` concurrent `session/prompt`, and `claude --input-format stream-json` streaming stdin) without interrupting in-flight commands.
- **Workspace & Conversation Management**: Rename workspaces (display alias only or rename the actual disk folder with automatic thread/schedule path migration), delete workspaces safely (keep disk folder with 1-click restore, or permanently remove with name confirmation), and rename conversations inline from the Sidebar or TopBar.
- **Clean Model + Reasoning Intensity Split**: Automatically splits Antigravity/Gemini models (e.g., `Gemini 4 Neon` + `Low / Medium / High / XHigh`) and Codex reasoning efforts while preserving exact CLI flags underneath.
- **Native Mobile & Desktop UX**: Silky iOS push-sheet full-screen drawers with swipe gestures, collapsed 1-line tool execution summaries (tap to expand details), Markdown + KaTeX LaTeX rendering, voice dictation, **streaming large-file uploads (up to 10 GB with live progress bar, speed, ETA, cancel & 1-click download for model weights/datasets)**, Git Diff viewer, Git Worktree parallel branching, and customizable Admin Terminal shortcuts.
- **Zero-App iOS 16.4+ & Desktop Native Push (Web Push / VAPID)**: Add Research Studio to your iPhone Home Screen and get lock-screen notifications when long tasks finish, GPU queues change, or personal deadlines approach — **no third-party app required** (optional Bark fallback also included).
- **Persistent Scheduled Patrols & Native `schedule` Handoff**:
  - **Zero-token Shell patrols** (e.g. Slurm `squeue`, `nvidia-smi`, disk quota) with smart change detection so you only get alerted on real state changes.
  - **Thread-bound AI patrols** (`rs-patrol` + native AGY `schedule` interception so `agy -p` never hangs waiting on timers).
- **Personal Assistant (Shared Table + Shared Skill + Any AI Kernel)**:
  - Tell it *"I need to register for ACL in 15 days, remind me 1 day before"* or *"Change my daily briefing to 08:30"*.
  - Maintains a structured per-user task/deadline table with advance reminders, daily morning briefings, and smart evening follow-ups (only pings if today's tasks are still unfinished).
  - Switch freely between AGY, Codex, and Claude — all kernels share the exact same table and skill!
- **Multi-User Workspace Isolation**: Share one host safely with lab teammates — each account gets a strictly isolated filesystem root, private chat history, private Personal Assistant table (HMAC-isolated), and independent push subscriptions.

---

## Quick Start (No VPS Required!)

> **You do NOT need a dedicated server or VPS to use Research Studio.** Run it on your own Mac/Linux machine or lab server, and use **Tailscale Serve (free)** or **Cloudflare Tunnel (free)** for instant HTTPS.

### Prerequisites
- macOS or Linux
- **Node.js >= 22**
- At least one authenticated CLI: `agy`, `codex`, or `claude`

### Option 1: One-Command Install
```bash
git clone https://github.com/jinghan-yu/personalAIstudio.git
cd personalAIstudio
bash install.sh
```
Edit `server/.env` to set your admin credentials and workspace root, then start:
```bash
cd server && npm start
```
Open `http://localhost:8787`!

### Option 2: Let Your AI Agent Set Everything Up (Built-in Skills!)
Research Studio ships with modular **Agent Skills** in `skills/` so you don't have to hand-edit configs or code:

| Skill | What Your AI Agent Can Do For You |
|---|---|
| [`skills/setup-and-deploy`](./skills/setup-and-deploy/SKILL.md) | Install, configure `.env`, set up macOS `launchd` / Linux `systemd`, expose HTTPS (Tailscale Serve / Cloudflare Tunnel / Caddy+VPS), and onboard isolated lab teammates. |
| [`skills/customize-shortcuts`](./skills/customize-shortcuts/SKILL.md) | Customize Admin Terminal shortcut buttons (`server/data/shortcuts.json`) and zero-token shell patrols for any Slurm/PBS/K8s/GPU cluster — **zero code edits**. |
| [`skills/personal-assistant`](./skills/personal-assistant/SKILL.md) | Shared natural-language daily task, conference deadline, and reminder protocol via `rs-assistant` across AGY / Codex / Claude. |
| [`skills/scheduled-patrol`](./skills/scheduled-patrol/SKILL.md) | Thread-bound recurring AI monitoring protocol via `rs-patrol`. |

Example prompt in Antigravity / Claude Code / Codex:
> *"Read `skills/setup-and-deploy/SKILL.md` and deploy Research Studio on this machine with Tailscale Serve HTTPS, plus create isolated accounts for two teammates."*

---

## 3 Deployment Tiers (Pick What Fits Your Need)

| Tier | Core Purpose | Setup | Cost |
|---|---|---|---|
| **1. Local / Lab Host + Tailscale Serve** | **Zero-cost personal mobile remote** — control your own laptop or lab workstation from your phone in 3 minutes with automatic private HTTPS (supports iOS PWA push). | `tailscale serve --bg http://127.0.0.1:8787` | Free |
| **2. Local / Lab Host + Cloudflare Tunnel** | **VPN-free public HTTPS & team sharing** — open directly on iPhone without any VPN client, ideal for sharing isolated workspaces with lab teammates. | `cloudflared tunnel` → custom domain | Free |
| **3. Overseas Residential Host + Tailscale + Reverse Proxy VPS** | **Stable native residential AI environment (anti-ban / low risk for Claude, Codex & Antigravity) + fast direct mobile access** — all AI CLI traffic strictly originates from your residential host IP (never a datacenter VPS IP), while the lightweight VPS only proxies HTTPS traffic for low-latency, VPN-free 24/7 access. | Residential Mac mini / Linux + Tailscale mesh + `deploy/Caddyfile.example` | ~$3–5/mo |

---

## Enabling Native iPhone Lock-Screen Push (Zero Extra Apps)
1. Open your HTTPS Research Studio URL in **iPhone Safari** (iOS 16.4+).
2. Tap **Share → Add to Home Screen**, then launch **Research** from your Home Screen.
3. Open **🔔 Notifications** (Sidebar bottom-left or Assistant panel top-right) → tap **Enable Native Push** → **Allow** → **Send Test Notification**.

---

## Project Layout
```text
research-studio/
├── server/          # Express + TypeScript backend (runners, scheduler, assistant, VAPID Web Push)
├── web/             # React + Vite + Tailwind v4 mobile-first PWA
├── tools/           # rs-assistant & rs-patrol CLIs shared by all AI engines
├── skills/          # Reusable Agent Skills (setup, shortcuts, assistant, patrol)
├── deploy/          # launchd, systemd, and Caddy reverse-proxy templates
└── install.sh       # macOS & Linux one-command installer
```

## Security Notes
- Never commit `server/.env` or `server/data/` (both are ignored in `.gitignore`).
- Teammate (`friend`) accounts are sandboxed to their configured root directories, cannot access Admin Terminal or Shell patrols, and receive per-user HMAC-bound internal tokens for `rs-assistant` and `rs-patrol`.

## License
MIT
