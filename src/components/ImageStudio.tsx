"use client";

import { useRef, useState } from "react";
import {
  Download,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import type { GeneratedImageItem, ImageGenConfig } from "@/types/colab";

interface ImageStudioProps {
  loadedImageModel: string | null;
  loadedGpuName?: string | null;
  config: ImageGenConfig;
  onConfigChange: (next: ImageGenConfig) => void;
  initImageDataUrl: string | null;
  onInitImageChange: (dataUrl: string | null) => void;
  gallery: GeneratedImageItem[];
  onClearGallery: () => void;
  busyAction: string | null;
  onGenerate: () => void;
}

const RESOLUTION_PRESETS: Array<{ label: string; w: number; h: number }> = [
  { label: "512×512", w: 512, h: 512 },
  { label: "768×768", w: 768, h: 768 },
  { label: "1024×1024", w: 1024, h: 1024 },
  { label: "832×1216 (Portrait)", w: 832, h: 1216 },
  { label: "1216×832 (Landscape)", w: 1216, h: 832 },
];

async function fileToResizedDataUrl(file: File, maxDim = 1280): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error("Unsupported image format."));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(64, Math.round(img.width * scale));
        const h = Math.max(64, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.92));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function ImageStudio({
  loadedImageModel,
  loadedGpuName,
  config,
  onConfigChange,
  initImageDataUrl,
  onInitImageChange,
  gallery,
  onClearGallery,
  busyAction,
  onGenerate,
}: ImageStudioProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const isEditMode = Boolean(initImageDataUrl);

  const handleFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setUploadError("Please select a PNG, JPG, or WebP image file.");
      return;
    }
    setUploadError(null);
    try {
      const dataUrl = await fileToResizedDataUrl(file);
      onInitImageChange(dataUrl);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Failed to read image.");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!config.prompt.trim() || busyAction) return;
    onGenerate();
  };

  // IME-safe Cmd/Ctrl+Enter submission
  const handlePromptKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      formRef.current?.requestSubmit();
    }
  };

  const handleDownloadImage = (item: GeneratedImageItem) => {
    const a = document.createElement("a");
    a.href = item.imageDataUrl;
    const slug = item.modelId.split("/").pop()?.replace(/[^a-zA-Z0-9_-]/g, "_") || "image";
    const ext = item.imageDataUrl.includes("svg+xml") ? "svg" : "webp";
    a.download = `${slug}_${item.seed}.${ext}`;
    a.click();
  };

  return (
    <div className="studio-scroll flex-1 overflow-y-auto p-5">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* Prompt & Image Edit Composer Card */}
        <form
          ref={formRef}
          onSubmit={handleSubmit}
          className="rounded-2xl border border-slate-800 bg-[#121826] p-4 sm:p-5"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-fuchsia-500/15 text-fuchsia-400">
                {isEditMode ? <Wand2 className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
              </div>
              <div>
                <h2 className="text-sm font-semibold text-white">
                  {isEditMode ? "Image Editing (Image → Image)" : "Image Generation (Text → Image)"}
                </h2>
                <p className="text-[11px] text-slate-400">
                  {loadedImageModel
                    ? `Active: ${loadedImageModel}${loadedGpuName ? ` on ${loadedGpuName}` : ""}`
                    : "Select an Image Model on the left and click Download & Load Model first"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  isEditMode
                    ? "border border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300"
                    : "border border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}
              >
                {isEditMode ? "Edit Mode Active" : "Text-to-Image"}
              </span>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
            {/* Left: Prompts + Controls */}
            <div className="space-y-3">
              <div>
                <label htmlFor="img-prompt" className="mb-1 block text-xs font-medium text-slate-300">
                  {isEditMode ? "Edit Instructions / Prompt" : "Image Prompt"}
                </label>
                <textarea
                  id="img-prompt"
                  rows={3}
                  value={config.prompt}
                  onChange={(e) => onConfigChange({ ...config, prompt: e.target.value })}
                  onKeyDown={handlePromptKeyDown}
                  placeholder={
                    isEditMode
                      ? "Describe how to edit the uploaded image (e.g. 'change lighting to golden hour sunset, cyberpunk neon reflections, ultra detailed')..."
                      : "Describe the image to generate (Ctrl+Enter to generate)..."
                  }
                  className="w-full resize-y rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-fuchsia-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="img-neg-prompt" className="mb-1 block text-xs font-medium text-slate-400">
                  Negative Prompt (optional — used by SD1.5 / SDXL / Chroma / Qwen-Image)
                </label>
                <input
                  id="img-neg-prompt"
                  type="text"
                  value={config.negativePrompt}
                  onChange={(e) => onConfigChange({ ...config, negativePrompt: e.target.value })}
                  placeholder="blurry, low quality, deformed, watermark, text artifacts"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-fuchsia-500 focus:outline-none"
                />
              </div>

              {/* Resolution presets */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11px] font-medium text-slate-400">Size:</span>
                {RESOLUTION_PRESETS.map((p) => {
                  const active = config.width === p.w && config.height === p.h;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => onConfigChange({ ...config, width: p.w, height: p.h })}
                      className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                        active
                          ? "border-fuchsia-500/80 bg-fuchsia-500/15 text-fuchsia-200"
                          : "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>

              {/* Numeric Sliders */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <label htmlFor="img-steps" className="text-slate-400">
                      Steps
                    </label>
                    <span className="font-mono text-amber-300">{config.steps}</span>
                  </div>
                  <input
                    id="img-steps"
                    type="range"
                    min={4}
                    max={50}
                    step={1}
                    value={config.steps}
                    onChange={(e) => onConfigChange({ ...config, steps: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <label htmlFor="img-cfg" className="text-slate-400">
                      CFG / Guidance
                    </label>
                    <span className="font-mono text-amber-300">{config.guidanceScale.toFixed(1)}</span>
                  </div>
                  <input
                    id="img-cfg"
                    type="range"
                    min={0}
                    max={15}
                    step={0.5}
                    value={config.guidanceScale}
                    onChange={(e) => onConfigChange({ ...config, guidanceScale: Number(e.target.value) })}
                    className="w-full"
                  />
                </div>

                <div>
                  <div className="mb-1 flex justify-between text-[11px]">
                    <label htmlFor="img-strength" className="text-slate-400">
                      Edit Strength
                    </label>
                    <span className="font-mono text-fuchsia-300">{config.strength.toFixed(2)}</span>
                  </div>
                  <input
                    id="img-strength"
                    type="range"
                    min={0.1}
                    max={0.95}
                    step={0.05}
                    disabled={!isEditMode}
                    value={config.strength}
                    onChange={(e) => onConfigChange({ ...config, strength: Number(e.target.value) })}
                    className="w-full disabled:opacity-40"
                  />
                </div>

                <div>
                  <label htmlFor="img-seed" className="mb-1 block text-[11px] text-slate-400">
                    Seed (blank = random)
                  </label>
                  <div className="flex gap-1">
                    <input
                      id="img-seed"
                      type="number"
                      value={config.seed ?? ""}
                      onChange={(e) =>
                        onConfigChange({
                          ...config,
                          seed: e.target.value === "" ? null : Number.parseInt(e.target.value, 10),
                        })
                      }
                      placeholder="Random"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-white placeholder-slate-500 focus:border-fuchsia-500 focus:outline-none"
                    />
                    {config.seed !== null && (
                      <button
                        type="button"
                        onClick={() => onConfigChange({ ...config, seed: null })}
                        title="Reset to random seed"
                        className="rounded-lg border border-slate-700 bg-slate-900 px-1.5 text-slate-400 hover:text-white"
                      >
                        <RefreshCw className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Right: Upload / Reference Image Dropzone for Editing */}
            <div className="flex flex-col">
              <div className="mb-1 flex items-center justify-between text-xs font-medium text-slate-300">
                <span>Input Image (Optional Edit)</span>
                {initImageDataUrl && (
                  <button
                    type="button"
                    onClick={() => onInitImageChange(null)}
                    className="inline-flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300"
                  >
                    <X className="h-3 w-3" />
                    Remove
                  </button>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  void handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />

              {initImageDataUrl ? (
                <div className="relative flex-1 overflow-hidden rounded-xl border border-fuchsia-500/50 bg-slate-950">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={initImageDataUrl}
                    alt="Uploaded image to edit"
                    className="h-44 w-full object-contain bg-black/40"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-lg bg-slate-900/90 px-2.5 py-1 text-[11px] font-medium text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800"
                  >
                    <Upload className="h-3 w-3" />
                    Replace
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    void handleFiles(e.dataTransfer.files);
                  }}
                  className={`flex h-44 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-center transition ${
                    dragOver
                      ? "border-fuchsia-400 bg-fuchsia-500/15 text-fuchsia-200"
                      : "border-slate-700 bg-slate-950/70 text-slate-400 hover:border-fuchsia-500/60 hover:text-slate-200"
                  }`}
                >
                  <ImagePlus className="h-7 w-7 text-fuchsia-400/80" />
                  <div className="text-xs font-medium">Drop an image or click to upload</div>
                  <div className="text-[11px] text-slate-500">
                    Attach any PNG / JPG / WebP to switch into Image Editing mode
                  </div>
                </button>
              )}

              {uploadError && <p className="mt-1 text-[11px] text-rose-400">{uploadError}</p>}
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
            <span className="text-[11px] text-slate-400">
              {isEditMode
                ? "Lower Edit Strength (0.25–0.45) preserves the original image closely; higher (0.65–0.85) changes more."
                : "Tip: After generating an image, click 'Edit This Image' on any result to refine it iteratively."}
            </span>
            <button
              type="submit"
              disabled={Boolean(busyAction) || !config.prompt.trim()}
              className={`inline-flex items-center gap-2 rounded-xl px-5 py-2 text-xs font-semibold text-slate-950 transition disabled:opacity-45 ${
                isEditMode
                  ? "bg-fuchsia-400 hover:bg-fuchsia-300"
                  : "bg-amber-500 hover:bg-amber-400"
              }`}
            >
              {busyAction ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isEditMode ? (
                <Wand2 className="h-4 w-4" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {isEditMode ? "Edit Image on Colab" : "Generate Image on Colab"}
            </button>
          </div>
        </form>

        {/* Gallery */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              Generated &amp; Edited Gallery ({gallery.length})
            </h3>
            {gallery.length > 0 && (
              <button
                type="button"
                onClick={onClearGallery}
                className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Gallery
              </button>
            )}
          </div>

          {gallery.length === 0 ? (
            <div className="rounded-2xl border border-slate-800/90 bg-[#111724] p-8 text-center">
              <ImageIcon className="mx-auto h-9 w-9 text-slate-600" />
              <p className="mt-2 text-sm font-medium text-slate-300">No images generated yet</p>
              <p className="mt-1 text-xs text-slate-500">
                1. Pick an Image Model on the left (e.g. Qwen-Image 2.1 Turbo, Chroma1-HD, FLUX.1-dev, Pony V6 XL, or Realistic Vision) and load it.{" "}
                2. Enter a prompt (and optionally upload an image to edit) above.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {gallery.map((item) => (
                <article
                  key={item.id}
                  className="overflow-hidden rounded-2xl border border-slate-800 bg-[#121826] shadow-lg"
                >
                  <div className="relative bg-black/60">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.imageDataUrl}
                      alt={item.prompt}
                      className="max-h-[460px] w-full object-contain"
                    />
                    {item.inputImageDataUrl && (
                      <div className="absolute top-2.5 left-2.5 overflow-hidden rounded-lg border border-fuchsia-400/70 bg-black/80 shadow-md">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={item.inputImageDataUrl}
                          alt="Original input"
                          className="h-14 w-14 object-cover"
                        />
                        <div className="bg-fuchsia-500/80 px-1 text-center text-[9px] font-bold text-slate-950">
                          INPUT
                        </div>
                      </div>
                    )}
                    <span
                      className={`absolute top-2.5 right-2.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        item.mode === "img2img"
                          ? "bg-fuchsia-500/90 text-slate-950"
                          : "bg-amber-500/90 text-slate-950"
                      }`}
                    >
                      {item.mode === "img2img" ? "EDITED" : "GENERATED"}
                    </span>
                  </div>

                  <div className="space-y-2.5 p-3.5">
                    <p className="line-clamp-2 text-xs text-slate-200">{item.prompt}</p>
                    <div className="flex flex-wrap gap-1.5 font-mono text-[10px] text-slate-400">
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-amber-300">
                        {item.modelId}
                      </span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5">
                        {item.width}×{item.height}
                      </span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5">
                        {item.steps} steps · CFG {item.guidanceScale}
                      </span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5">seed {item.seed}</span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5">
                        {(item.latencyMs / 1000).toFixed(1)}s
                      </span>
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          onInitImageChange(item.imageDataUrl);
                          onConfigChange({ ...config, seed: null });
                        }}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-fuchsia-500/40 bg-fuchsia-500/10 px-3 py-1.5 text-xs font-medium text-fuchsia-200 transition hover:bg-fuchsia-500/20"
                      >
                        <Wand2 className="h-3.5 w-3.5" />
                        Edit This Image
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadImage(item)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
