# Colab HF Studio

A **Next.js (TypeScript)** control plane and inference UI that downloads **Hugging Face models** and runs them on **Google Colab GPUs** as your remote compute unit via the **Google Colab Model Context Protocol (MCP)** server (`https://colaboratory.googleapis.com/mcp`).

---

## What You Can Do

- **Switch GPUs on demand via Colab MCP**: Discover eligible hardware (`list_runtime_specs`), provision or switch between **T4 (15 GB)**, **L4 (22.5 GB)**, **A100 (40 GB)**, **H100 (80 GB)**, and **CPU** (`create_runtime` / `delete_runtime`), and terminate runtimes to save Colab Compute Units.
- **Download & switch any Hugging Face model**: Choose from curated presets (`Qwen2.5`, `DeepSeek-R1-Distill`, `Mistral`, `Llama 3.2`, `Gemma 2`, `TinyLlama`), search **Hugging Face Hub live**, or paste any `org/model-name` repo ID.
- **Quantization & VRAM control**: Load models in **4-bit NF4** (fits 7B models comfortably on a Free 15 GB T4), **8-bit**, **FP16**, **BF16**, or **Auto**, monitor live `nvidia-smi` / CUDA VRAM telemetry, and unload models cleanly (`gc.collect()` + `torch.cuda.empty_cache()`).
- **Interactive Inference Playground**: Tune System Prompt, Temperature, Top-P, Max New Tokens, and Greedy/Sampling mode.
- **Live Colab MCP Console**: Inspect raw MCP JSON-RPC calls, discover server tools (`tools/list`), and execute Python diagnostic snippets directly in the Colab kernel (`execute_code`).
- **Demo Simulator Mode**: Preview the full GPU + Model + Chat workflow immediately before setting up Google Cloud OAuth.

---

## Architecture

```text
Next.js TypeScript UI (Browser)
        │  /api/colab/{status,runtime,model,chat,exec}  &  /api/hf/search
        ▼
Next.js App Router Backend (src/lib/colab-mcp.ts)
        │  MCP Streamable HTTP (JSON-RPC 2.0 + SSE)
        │  Headers: Authorization: Bearer <COLAB_OAUTH_TOKEN>
        │           x-goog-user-project: <COLAB_QUOTA_PROJECT>
        ▼
Google Colab Hosted MCP Server (https://colaboratory.googleapis.com/mcp)
        │  Tools: get_subscription, list_runtime_specs, list_runtimes,
        │         create_runtime, delete_runtime, create_session, execute_code
        ▼
Google Colab GPU VM (T4 / L4 / A100 / H100)
        └── PyTorch + Transformers + Accelerate + BitsAndBytes
            └── Downloads & runs Hugging Face weights directly on Colab GPU
```

---

## Step-by-Step Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Run immediately in Demo Preview mode

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). By default, the app starts in **Demo Preview** so you can explore GPU switching, Hugging Face Hub search, model loading, and the MCP console right away.

### 3. Enable Google Colab MCP (Live GPU Compute)

1. **Enable the Colab API in a Google Cloud project**:
   ```bash
   gcloud services enable colaboratory.googleapis.com --project <YOUR_GCP_PROJECT_ID>
   ```
2. **Authenticate with the `colaboratory` OAuth2 scope** (`https://www.googleapis.com/auth/colaboratory`):
   ```bash
   # Option A: Using the helper script (installs google-colab-cli & triggers OAuth2 sign-in)
   bash scripts/setup-colab-auth.sh <YOUR_GCP_PROJECT_ID>

   # Option B: Using gcloud ADC with explicit colaboratory scope
   gcloud auth application-default login \
     --scopes="openid,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/colaboratory"
   gcloud auth application-default print-access-token
   ```
3. **Create `.env.local`** from `.env.example`:
   ```bash
   cp .env.example .env.local
   ```
   Fill in:
   ```env
   COLAB_MCP_URL=https://colaboratory.googleapis.com/mcp
   COLAB_OAUTH_TOKEN=ya29.a0...
   COLAB_QUOTA_PROJECT=your-gcp-project-id
   HF_TOKEN=hf_... # Optional, needed for gated models (Llama, Gemma)
   NEXT_PUBLIC_DEFAULT_MODE=mcp
   ```
   *(You can also paste these directly inside the **MCP Settings** dialog in the top-right corner of the UI without restarting the server.)*

4. **Start & connect**:
   ```bash
   npm run dev
   ```
   Switch the top-bar toggle to **Live Colab MCP**, pick your GPU (e.g., **T4** or **L4**), click **Provision / Switch GPU**, pick a Hugging Face model (e.g., `Qwen/Qwen2.5-3B-Instruct` or `Qwen/Qwen2.5-7B-Instruct` in `4bit`), and click **Download & Load Model**.

---

## Optional: Run on Modal Cloud (`modal.com`)

You can switch between **Google Colab** and **Modal** right in the top bar (or **Settings**). Modal gives you on-demand **T4, L4, A10G, L40S (48 GB), A100 (40/80 GB), H100 (80 GB), and H200 (141 GB)** GPUs with a persistent Hugging Face cache Volume (`colab-hf-studio-cache`) so model weights survive GPU switches, plus a 15-minute idle auto-stop to protect your credits.

1. **Authenticate Modal** (choose either method):
   - **Option A (one-command browser login — saves `~/.modal.toml`)**:
     ```bash
     bash scripts/setup-modal-auth.sh
     ```
   - **Option B (API tokens in `.env.local` or the UI Settings modal)**:
     Create a token at [https://modal.com/settings/tokens](https://modal.com/settings/tokens) and set:
     ```env
     MODAL_TOKEN_ID=ak-...
     MODAL_TOKEN_SECRET=as-...
     ```
2. Switch the top-bar toggle to **Modal**, pick any Modal GPU (e.g. **Modal NVIDIA L4** or **Modal NVIDIA L40S**), and click **Provision GPU**.
   *(The first launch builds and permanently caches the CUDA + PyTorch + Diffusers + Transformers image on Modal (~1–2 min once); subsequent launches start in ~5–15 seconds.)*
3. Use the exact same **Text LLMs (Chat)**, **Image Studio (Generate & Edit)**, and **Console** tabs.

---

## Optional: Local Browser-Bridged Colab MCP (`colab-mcp`)

A ready-to-use `.mcp.json` is included at the project root for connecting IDE AI agents (Claude Code, Gemini CLI, etc.) to either:
- **Hosted Colab MCP** (`https://colaboratory.googleapis.com/mcp`)
- **Official Browser-Bridged `colab-mcp`** (`uvx git+https://github.com/googlecolab/colab-mcp`)
