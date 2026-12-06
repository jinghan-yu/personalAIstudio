# Personal AI Studio（个人 AI 科研与事务工作台）

**自托管、手机端体验接近原生 App 的三引擎 AI 科研与开发工作台**——统一接入 **Antigravity (`agy`)**、**OpenAI Codex (`codex`)** 与 **Claude Code (`claude`)**，内置 **免装第三方 App 的 iOS 16.4+ 原生 PWA 锁屏推送**、**后台定时巡检**、以及 **跨引擎共享的个人事务助理**。

🌐 **[English README](./README.md)** · **简体中文**

---

## 核心亮点

- **三引擎统一工作台（AGY · Codex · Claude）**：直接复用本机已登录的 CLI 订阅账号，自动探测已安装的引擎（只装了其中任意 1 个也能直接跑），无需额外购买 API。
- **清晰的「模型 + 思考强度」拆分**：自动将 Gemini / Antigravity 模型拆分为清爽的模型选择 + 独立强度档位（`Low / Medium / High / XHigh`），同时兼容 Codex 推理强度选择。
- **原生级手机 PWA 与桌面端体验**：
  - 手机端右侧面板全屏丝滑推入（支持右滑手势返回），左侧边栏丝滑滑出；
  - 极简新对话首页（默认根目录，点击底部选单快速切换或新建项目）；
  - 工具调用步骤自动折叠为 1 行紧凑摘要，点击再展开命令与输出；
  - 支持 KaTeX 数学公式、语音输入、图片/论文 PDF 上传、远程文件浏览、Git Diff、Git Worktree 并行分支与快捷终端。
- **免装第三方 App 的 iPhone 原生锁屏推送（Web Push / VAPID）**：添加到 iPhone 主屏幕后一键授权，锁屏或杀掉后台都能直接收到系统弹窗提醒，点击直达对应对话（同时兼容可选的 Bark 备用通道）。
- **双模式持久化定时巡检（重启自启）**：
  - **0 额度 Shell 巡检**：定时跑 `squeue` / `nvidia-smi` / 磁盘检查，智能忽略时间列波动，仅在状态变化或报错时推送；
  - **对话绑定 AI 巡检**：通过 `rs-patrol` 或原生接管 AGY `schedule` 工具，定时自动唤醒当前对话汇报实验进展，绝不卡死当前回合。
- **个人事务助理（共享事务表 + 共享 Skill + AI 内核任选）**：
  - 直接说 *“15 天后需要注册 ACL，提前一天提醒我”* 或 *“把每天提醒改到早上 8:30”*；
  - 支持精确提前提醒、每日早间简报、以及**晚间智能追问**（仅当今天还有未标完成的事务时才会提醒）；
  - AGY / Codex / Claude 随时切换，全部共享同一张事务表与同一套 Skill。
- **实验室多人安全隔离**：一台宿主机可轻松分给同门/好友共用——每个账号拥有独立隔离目录、独立对话记录、独立个人助理表单（按用户 HMAC 隔离）以及各自的手机推送。

---

## 3 分钟快速上手（不需要买服务器，也不需要 VPS！）

### 环境要求
- macOS 或 Linux（个人 MacBook、闲置 Mac mini 或实验室 Linux 服务器均可）
- **Node.js >= 22**
- 至少安装并登录 `agy`、`codex`、`claude` 中的任意一个 CLI

### 一键安装
```bash
git clone https://github.com/jinghan-yu/personalAIstudio.git
cd personalAIstudio
bash install.sh
```
修改 `server/.env` 里的用户名、密码和工作目录后即可启动：
```bash
cd server && npm start
```
浏览器访问 `http://localhost:8787` 即可使用。

---

## 无需手写代码：内置 4 套 Agent Skills

仓库在 `skills/` 目录内置了 4 套通用 Skill，直接让你的 AI Agent（Antigravity / Claude Code / Codex）按 Skill 帮你完成部署和个性化定制：

| Skill | 适用场景（一句话交给 AI 办） |
|---|---|
| [`skills/setup-and-deploy`](./skills/setup-and-deploy/SKILL.md) | 一键配置 `.env`、macOS `launchd` / Linux `systemd` 后台常驻、配 HTTPS（Tailscale / Cloudflare Tunnel / Caddy 反代）、新增同门隔离账号。 |
| [`skills/customize-shortcuts`](./skills/customize-shortcuts/SKILL.md) | 零代码自定义终端快捷按钮（写入 `server/data/shortcuts.json` 即时生效）与 Slurm/GPU 0 额度巡检脚本。 |
| [`skills/personal-assistant`](./skills/personal-assistant/SKILL.md) | 跨 AGY / Codex / Claude 共享的个人事务与截稿日期管家协议（基于 `rs-assistant`）。 |
| [`skills/scheduled-patrol`](./skills/scheduled-patrol/SKILL.md) | 绑定对话上下文的定时实验巡检协议（基于 `rs-patrol`）。 |

---

## 三档部署方案（按需选择）

1. **零成本个人版（推荐新手）**：本机或实验室服务器启动后运行 `tailscale serve --bg http://127.0.0.1:8787`，直接获得免费 HTTPS 域名，手机配 Tailscale 即可用原生推送。
2. **零成本免 VPN 公网版**：使用免费的 **Cloudflare Tunnel** 绑定自定义域名，手机无需任何 VPN 客户端即可随时访问。
3. **住宅机 + 反代 VPS 高配版**：参考 `deploy/Caddyfile.example`，用 Tailscale 组网 + Caddy 自动 HTTPS 反代，兼顾住宅 IP 稳定性与移动网络直连速度。

---

## iPhone 开启原生锁屏推送（无需装其他 App）

1. 用 iPhone Safari 打开你的 HTTPS 地址（iOS 16.4+）；
2. 点底部 **分享 → 添加到主屏幕**，再从桌面图标打开 **Research**；
3. 点左下角 **🔔 铃铛**（或「个人助理」右上角 🔔）→ **「一键开启本机推送」** → 点「允许」→ 点 **「发测试通知到本机」** 即可体验锁屏弹窗。

---

## 安全说明
- `.gitignore` 已默认排除 `server/.env` 与 `server/data/`（所有对话记录、事务表、VAPID 私钥与会话密钥均保存在本地 `0600` 权限文件中）。
- 同门/访客账号（`friend` 角色）严格隔离在各自的工作目录内，不可使用管理员终端与 Shell 巡检，且 `rs-assistant` / `rs-patrol` 采用每用户独立 HMAC 令牌防越权。

## License
MIT
