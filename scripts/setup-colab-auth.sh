#!/usr/bin/env bash
set -euo pipefail

# Helper script to prepare Google Colab MCP authentication & GCP quota project
# Usage: bash scripts/setup-colab-auth.sh <YOUR_GCP_PROJECT_ID>

GCP_PROJECT="${1:-}"

if [[ -z "$GCP_PROJECT" ]]; then
  echo "Usage: bash scripts/setup-colab-auth.sh <YOUR_GCP_PROJECT_ID>"
  echo "Example: bash scripts/setup-colab-auth.sh my-colab-mcp-project"
  exit 1
fi

echo "==> 1. Enabling Google Colaboratory API on GCP project: $GCP_PROJECT"
if command -v gcloud >/dev/null 2>&1; then
  gcloud services enable colaboratory.googleapis.com --project "$GCP_PROJECT"
else
  echo "WARNING: 'gcloud' CLI not found. Enable 'colaboratory.googleapis.com' manually in Google Cloud Console:"
  echo "  https://console.cloud.google.com/apis/library/colaboratory.googleapis.com?project=$GCP_PROJECT"
fi

echo "==> 2. Installing google-colab-cli (via uv or pip)"
if command -v uv >/dev/null 2>&1; then
  uv tool install google-colab-cli || uv tool upgrade google-colab-cli
else
  python3 -m pip install --user -U google-colab-cli
fi

echo "==> 3. Signing in to Google Colab with OAuth2 (scope: https://www.googleapis.com/auth/colaboratory)"
colab --auth oauth2 sessions

echo ""
echo "==> Next Steps:"
echo "  1. Copy .env.example to .env.local:"
echo "       cp .env.example .env.local"
echo "  2. Set COLAB_QUOTA_PROJECT=$GCP_PROJECT in .env.local"
echo "  3. Set COLAB_OAUTH_TOKEN=<your OAuth2 access token with colaboratory scope>"
echo "  4. (Optional) Set HF_TOKEN=hf_... for gated Hugging Face models (Llama / Gemma)"
echo "  5. Start Next.js UI: npm run dev"
