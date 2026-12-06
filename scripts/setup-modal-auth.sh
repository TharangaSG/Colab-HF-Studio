#!/usr/bin/env bash
set -euo pipefail

# Helper script to install and authenticate Modal CLI (https://modal.com)
# Usage: bash scripts/setup-modal-auth.sh

echo "==> 1. Installing Modal CLI (via uv or pip)"
if command -v uv >/dev/null 2>&1; then
  uv tool install modal || uv tool upgrade modal
else
  python3 -m pip install --user -U modal
fi

echo "==> 2. Authenticating with Modal (opens browser to save ~/.modal.toml)"
modal setup

echo ""
echo "==> Done! Your Modal credentials are saved in ~/.modal.toml."
echo "    (Alternatively, you can paste MODAL_TOKEN_ID and MODAL_TOKEN_SECRET in .env.local or the UI Settings modal.)"
echo "    Start the app with: npm run dev"
echo "    Then switch the top-bar Platform toggle to 'Modal'!"
