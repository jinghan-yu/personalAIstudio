#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "==> Checking prerequisites..."
if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 22) is required. Install from https://nodejs.org or via Homebrew/nvm."
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Node.js >= 22 required (found v$(node -v))."
  exit 1
fi

echo "==> Installing & building frontend (web/)..."
cd "$ROOT_DIR/web"
npm install --no-audit --no-fund
npm run build

echo "==> Installing & building backend (server/)..."
cd "$ROOT_DIR/server"
npm install --no-audit --no-fund
npm run build

echo "==> Installing rs-assistant & rs-patrol CLI tools into ~/.local/bin..."
mkdir -p "$HOME/.local/bin"
cp "$ROOT_DIR/tools/rs-assistant" "$HOME/.local/bin/rs-assistant"
cp "$ROOT_DIR/tools/rs-patrol" "$HOME/.local/bin/rs-patrol"
chmod +x "$HOME/.local/bin/rs-assistant" "$HOME/.local/bin/rs-patrol"

echo "==> Installing shared Agent Skills into ~/.agents/skills and ~/.claude/skills..."
mkdir -p "$HOME/.agents/skills" "$HOME/.claude/skills"
for skill_dir in "$ROOT_DIR/skills"/*; do
  [ -d "$skill_dir" ] || continue
  skill_name="$(basename "$skill_dir")"
  rm -rf "$HOME/.agents/skills/$skill_name"
  cp -R "$skill_dir" "$HOME/.agents/skills/$skill_name"
  ln -sfn "$HOME/.agents/skills/$skill_name" "$HOME/.claude/skills/$skill_name"
done

if [ ! -f "$ROOT_DIR/server/.env" ]; then
  echo "==> Creating server/.env from .env.example..."
  cp "$ROOT_DIR/server/.env.example" "$ROOT_DIR/server/.env"
  chmod 600 "$ROOT_DIR/server/.env"
  echo "    IMPORTANT: Edit $ROOT_DIR/server/.env to set your username, password, and workspace path!"
fi

echo ""
echo "✅ Research Studio installed successfully!"
echo "   1. Edit $ROOT_DIR/server/.env (set ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_ROOTS, PUBLIC_BASE_URL)"
echo "   2. Start server: cd \"$ROOT_DIR/server\" && npm start"
echo "   3. Open http://localhost:8787 (or expose over HTTPS with Tailscale Serve / Cloudflare Tunnel for iOS PWA push)"
