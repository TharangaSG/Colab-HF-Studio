"use client";

import { useEffect, useId, useRef, useState } from "react";
import { KeyRound, Server, ShieldCheck, X } from "lucide-react";
import type { ColabCredentials, ConnectionMode } from "@/types/colab";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  mode: ConnectionMode;
  onModeChange: (mode: ConnectionMode) => void;
  credentials: ColabCredentials;
  onSaveCredentials: (creds: ColabCredentials) => void;
}

export function SettingsModal({
  open,
  onClose,
  mode,
  onModeChange,
  credentials,
  onSaveCredentials,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [mcpUrl, setMcpUrl] = useState(credentials.mcpUrl ?? "https://colaboratory.googleapis.com/mcp");
  const [oauthToken, setOauthToken] = useState(credentials.oauthToken ?? "");
  const [quotaProject, setQuotaProject] = useState(credentials.quotaProject ?? "");
  const [hfToken, setHfToken] = useState(credentials.hfToken ?? "");

  useEffect(() => {
    setMcpUrl(credentials.mcpUrl || "https://colaboratory.googleapis.com/mcp");
    setOauthToken(credentials.oauthToken || "");
    setQuotaProject(credentials.quotaProject || "");
    setHfToken(credentials.hfToken || "");
  }, [credentials, open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers without native closedby="any" support (e.g., Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, []);

  const handleCloseEvent = () => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = "";
    }
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveCredentials({
      mcpUrl: mcpUrl.trim() || "https://colaboratory.googleapis.com/mcp",
      oauthToken: oauthToken.trim(),
      quotaProject: quotaProject.trim(),
      hfToken: hfToken.trim(),
    });
    dialogRef.current?.close("save");
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: "any" } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={handleCloseEvent}
      className="m-auto w-full max-w-xl rounded-2xl border border-slate-700/80 bg-[#121722] p-0 text-slate-100 shadow-2xl"
    >
      <form onSubmit={handleSubmit} className="flex flex-col">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h1 id={titleId} className="text-base font-semibold text-white">
                Google Colab MCP &amp; Hugging Face Settings
              </h1>
              <p className="text-xs text-slate-400">
                Configure connection credentials or switch between Live MCP and Demo Mode
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close("cancel")}
            aria-label="Close settings"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-6 py-5">
          <div>
            <span className="mb-2 block text-xs font-medium uppercase tracking-wider text-slate-400">
              Connection Mode
            </span>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onModeChange("cli")}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  mode === "cli"
                    ? "border-emerald-500/70 bg-emerald-500/10 text-emerald-200"
                    : "border-slate-700/80 bg-slate-900/50 text-slate-300 hover:border-slate-600"
                }`}
              >
                <div className="text-xs font-semibold">Colab Direct (CLI)</div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  Native Colab backend (L4/A100/T4, zero GCP)
                </div>
              </button>
              <button
                type="button"
                onClick={() => onModeChange("mcp")}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  mode === "mcp"
                    ? "border-amber-500/70 bg-amber-500/10 text-amber-200"
                    : "border-slate-700/80 bg-slate-900/50 text-slate-300 hover:border-slate-600"
                }`}
              >
                <div className="text-xs font-semibold">Hosted MCP</div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  Google Cloud Colab MCP API endpoint
                </div>
              </button>
              <button
                type="button"
                onClick={() => onModeChange("demo")}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${
                  mode === "demo"
                    ? "border-sky-500/70 bg-sky-500/10 text-sky-200"
                    : "border-slate-700/80 bg-slate-900/50 text-slate-300 hover:border-slate-600"
                }`}
              >
                <div className="text-xs font-semibold">Demo Simulator</div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  Local preview without Colab compute
                </div>
              </button>
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-amber-300">
              <ShieldCheck className="h-4 w-4" />
              Leave blank to automatically use values from your server&apos;s <code>.env.local</code>
            </div>

            <div>
              <label htmlFor="colab-mcp-url" className="mb-1 block text-xs font-medium text-slate-300">
                Colab MCP Endpoint URL
              </label>
              <input
                id="colab-mcp-url"
                type="url"
                autoFocus
                value={mcpUrl}
                onChange={(e) => setMcpUrl(e.target.value)}
                placeholder="https://colaboratory.googleapis.com/mcp"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="colab-oauth-token" className="mb-1 block text-xs font-medium text-slate-300">
                Google Colab OAuth Token (<code>COLAB_OAUTH_TOKEN</code>)
              </label>
              <input
                id="colab-oauth-token"
                type="password"
                value={oauthToken}
                onChange={(e) => setOauthToken(e.target.value)}
                placeholder="ya29.a0... (scope: https://www.googleapis.com/auth/colaboratory)"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="colab-quota-project" className="mb-1 block text-xs font-medium text-slate-300">
                GCP Quota Project ID (<code>x-goog-user-project</code>)
              </label>
              <input
                id="colab-quota-project"
                type="text"
                value={quotaProject}
                onChange={(e) => setQuotaProject(e.target.value)}
                placeholder="my-gcp-project-id"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="hf-token" className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-300">
                <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                Hugging Face Access Token (<code>HF_TOKEN</code> — optional, for gated models)
              </label>
              <input
                id="hf-token"
                type="password"
                value={hfToken}
                onChange={(e) => setHfToken(e.target.value)}
                placeholder="hf_..."
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-800 px-6 py-4">
          <button
            type="button"
            onClick={() => dialogRef.current?.close("cancel")}
            className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 transition hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400"
          >
            Save &amp; Apply
          </button>
        </div>
      </form>
    </dialog>
  );
}
