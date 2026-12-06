"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Cpu,
  Download,
  Image as ImageIcon,
  Loader2,
  Lock,
  MessageSquare,
  Play,
  Power,
  RefreshCw,
  Search,
  Send,
  Settings,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  User,
  Wrench,
  Zap,
} from "lucide-react";
import { ImageStudio } from "@/components/ImageStudio";
import { SettingsModal } from "@/components/SettingsModal";
import {
  CURATED_HF_MODELS,
  CURATED_IMAGE_MODELS,
  DEFAULT_RUNTIME_SPECS,
  detectImageEngine,
  isValidHfRepoId,
} from "@/lib/models";
import type {
  ChatMessage,
  ColabCredentials,
  ColabRuntime,
  ColabSession,
  ConnectionMode,
  GeneratedImageItem,
  GenerationConfig,
  GpuTelemetry,
  HfModelPreset,
  ImageGenConfig,
  ImageModelPreset,
  McpLogEntry,
  ModelKind,
  QuantizationMode,
  RuntimeSpec,
  SubscriptionInfo,
} from "@/types/colab";

const QUICK_PYTHON_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "nvidia-smi",
    code: "import subprocess\nprint(subprocess.check_output(['nvidia-smi'], text=True))",
  },
  {
    label: "PyTorch + CUDA",
    code: "import torch\nprint('torch:', torch.__version__, 'cuda:', torch.cuda.is_available())\nif torch.cuda.is_available():\n    print('gpu:', torch.cuda.get_device_name(0))\n    print('allocated GB:', round(torch.cuda.memory_allocated(0)/1e9, 2))",
  },
  {
    label: "HF Disk Cache",
    code: "import subprocess\nprint(subprocess.check_output(['df', '-h', '/root/.cache'], text=True))",
  },
];

export function StudioApp() {
  const defaultMode: ConnectionMode =
    process.env.NEXT_PUBLIC_DEFAULT_MODE === "modal"
      ? "modal"
      : process.env.NEXT_PUBLIC_DEFAULT_MODE === "mcp"
        ? "mcp"
        : process.env.NEXT_PUBLIC_DEFAULT_MODE === "demo"
          ? "demo"
          : "cli";

  // Connection & settings
  const [mode, setMode] = useState<ConnectionMode>(defaultMode);
  const [credentials, setCredentials] = useState<ColabCredentials>({
    mcpUrl: "https://colaboratory.googleapis.com/mcp",
    oauthToken: "",
    quotaProject: "",
    hfToken: "",
    modalTokenId: "",
    modalTokenSecret: "",
    modalAppName: "colab-hf-studio",
  });
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Colab Runtime state
  const [subscription, setSubscription] = useState<SubscriptionInfo | null>(null);
  const [specs, setSpecs] = useState<RuntimeSpec[]>(DEFAULT_RUNTIME_SPECS);
  const [selectedSpecId, setSelectedSpecId] = useState<string>(DEFAULT_RUNTIME_SPECS[0].id);
  const [activeRuntime, setActiveRuntime] = useState<ColabRuntime | null>(null);
  const [activeSession, setActiveSession] = useState<ColabSession | null>(null);
  const [telemetry, setTelemetry] = useState<GpuTelemetry | null>(null);

  // Hugging Face Model state (LLM + Image)
  const [modelKind, setModelKind] = useState<ModelKind>("llm");
  const [selectedModelId, setSelectedModelId] = useState<string>(CURATED_HF_MODELS[0].id);
  const [selectedImageModelId, setSelectedImageModelId] = useState<string>(CURATED_IMAGE_MODELS[0].id);
  const [customModelInput, setCustomModelInput] = useState<string>("");
  const [hfSearchQuery, setHfSearchQuery] = useState<string>("");
  const [hfSearchResults, setHfSearchResults] = useState<HfModelPreset[]>([]);
  const [hfImageSearchResults, setHfImageSearchResults] = useState<ImageModelPreset[]>([]);
  const [searchingHf, setSearchingHf] = useState(false);
  const [quantization, setQuantization] = useState<QuantizationMode>("4bit");
  const [trustRemoteCode, setTrustRemoteCode] = useState(false);

  // Generation parameters (LLM)
  const [genConfig, setGenConfig] = useState<GenerationConfig>({
    systemPrompt: "You are a concise, technically accurate AI assistant running on a Google Colab GPU.",
    temperature: 0.7,
    topP: 0.9,
    maxNewTokens: 512,
    repetitionPenalty: 1.05,
    doSample: true,
  });

  // Image Studio state (Generate + Edit)
  const [imageGenConfig, setImageGenConfig] = useState<ImageGenConfig>({
    prompt: "",
    negativePrompt: "",
    width: CURATED_IMAGE_MODELS[0].defaultWidth,
    height: CURATED_IMAGE_MODELS[0].defaultHeight,
    steps: CURATED_IMAGE_MODELS[0].defaultSteps,
    guidanceScale: CURATED_IMAGE_MODELS[0].defaultGuidance,
    strength: 0.65,
    seed: null,
  });
  const [initImageDataUrl, setInitImageDataUrl] = useState<string | null>(null);
  const [imageGallery, setImageGallery] = useState<GeneratedImageItem[]>([]);

  // Chat & Workspace tabs
  const [activeTab, setActiveTab] = useState<"chat" | "image" | "console">("chat");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [mcpLogs, setMcpLogs] = useState<McpLogEntry[]>([]);

  // Console runner
  const [consoleCode, setConsoleCode] = useState(QUICK_PYTHON_SNIPPETS[0].code);
  const [consoleOutput, setConsoleOutput] = useState("");
  const [discoveredTools, setDiscoveredTools] = useState<Array<{ name: string; description?: string }>>([]);

  // Busy & notification flags
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: "info" | "success" | "error"; text: string } | null>(null);

  const chatFormRef = useRef<HTMLFormElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const appendLogs = useCallback((newLogs?: McpLogEntry[]) => {
    if (!newLogs || newLogs.length === 0) return;
    setMcpLogs((prev) => [...newLogs, ...prev].slice(0, 60));
  }, []);

  const fetchStatus = useCallback(
    async (overrideMode?: ConnectionMode, overrideCreds?: ColabCredentials, sessionOverride?: string) => {
      const targetMode = overrideMode ?? mode;
      const targetCreds = overrideCreds ?? credentials;
      setBusyAction(
        targetMode === "modal"
          ? "Syncing Modal Cloud status..."
          : targetMode === "demo"
            ? "Loading Demo preview..."
            : "Syncing Google Colab status..."
      );
      setBanner(null);
      try {
        const res = await fetch("/api/colab/status", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: targetMode,
            sessionName: sessionOverride ?? activeSession?.name,
            credentials: targetCreds,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to connect to Colab MCP.");

        setSubscription(data.subscription ?? null);
        if (Array.isArray(data.specs) && data.specs.length > 0) {
          setSpecs(data.specs);
          if (!data.activeRuntime?.runtimeSpec) {
            const firstEligible =
              (data.specs as RuntimeSpec[]).find((s) => s.eligible) ?? (data.specs as RuntimeSpec[])[0];
            if (firstEligible) setSelectedSpecId(firstEligible.id);
          }
        }
        setActiveRuntime(data.activeRuntime ?? null);
        if (data.activeSession) setActiveSession(data.activeSession);
        else if (!data.activeRuntime) setActiveSession(null);
        if (data.activeRuntime?.runtimeSpec) {
          setSelectedSpecId(data.activeRuntime.runtimeSpec);
        }
        setTelemetry(data.telemetry ?? null);
        appendLogs(data.logs);
      } catch (err) {
        setBanner({
          type: "error",
          text: err instanceof Error ? err.message : "Unable to sync Colab status.",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [mode, credentials, activeSession?.name, appendLogs]
  );

  const switchMode = useCallback(
    (nextMode: ConnectionMode, nextCreds?: ColabCredentials) => {
      setMode(nextMode);
      setActiveRuntime(null);
      setActiveSession(null);
      setTelemetry(null);
      void fetchStatus(nextMode, nextCreds ?? credentials, "");
    },
    [credentials, fetchStatus]
  );

  useEffect(() => {
    void fetchStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busyAction]);

  const handleProvisionOrSwitchGpu = async () => {
    const isSwitch = Boolean(activeRuntime);
    const chosenSpec = specs.find((s) => s.id === selectedSpecId);
    if (chosenSpec && !chosenSpec.eligible) {
      setBanner({ type: "error", text: `${chosenSpec.displayName} is not available on your Colab plan. Pick another GPU.` });
      return;
    }
    const label = chosenSpec?.displayName || selectedSpecId;
    setBusyAction(
      mode === "modal"
        ? `${isSwitch ? "Switching to" : "Starting"} ${label} Sandbox on Modal (first launch builds & caches CUDA image)...`
        : isSwitch
          ? `Switching GPU to ${label}...`
          : `Provisioning ${label}...`
    );
    setBanner(null);
    try {
      const res = await fetch("/api/colab/runtime", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: isSwitch ? "switch" : "create",
          runtimeSpec: selectedSpecId,
          specKey: chosenSpec?.specKey,
          currentRuntimeName: activeRuntime?.name,
          credentials,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to switch GPU runtime.");

      setActiveRuntime(data.runtime ?? null);
      setActiveSession(data.session ?? null);
      setTelemetry(data.telemetry ?? null);
      appendLogs(data.logs);
      setBanner({
        type: "success",
        text: `Runtime active on ${data.telemetry?.gpuName || selectedSpecId} (${data.runtime?.name}).`,
      });
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "GPU switch failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleTerminateRuntime = async () => {
    if (!activeRuntime) return;
    setBusyAction("Terminating Colab runtime...");
    setBanner(null);
    try {
      const res = await fetch("/api/colab/runtime", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: "delete",
          currentRuntimeName: activeRuntime.name,
          credentials,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to terminate runtime.");

      setActiveRuntime(null);
      setActiveSession(null);
      setTelemetry(null);
      appendLogs(data.logs);
      setBanner({
        type: "info",
        text:
          mode === "modal"
            ? "Modal Sandbox terminated. Per-second GPU billing stopped (HF cache Volume preserved)."
            : "Colab runtime terminated. Compute unit billing stopped.",
      });
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "Failed to terminate runtime." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearchHf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hfSearchQuery.trim()) {
      setHfSearchResults([]);
      setHfImageSearchResults([]);
      return;
    }
    setSearchingHf(true);
    try {
      const res = await fetch(
        `/api/hf/search?q=${encodeURIComponent(hfSearchQuery.trim())}&kind=${modelKind}`
      );
      const data = await res.json();
      if (modelKind === "image") {
        setHfImageSearchResults(data.models ?? []);
      } else {
        setHfSearchResults(data.models ?? []);
      }
    } catch {
      setBanner({ type: "error", text: "Could not reach Hugging Face Hub API." });
    } finally {
      setSearchingHf(false);
    }
  };

  const effectiveModelId =
    customModelInput.trim() || (modelKind === "image" ? selectedImageModelId : selectedModelId);

  const handleLoadModel = async () => {
    if (!isValidHfRepoId(effectiveModelId)) {
      setBanner({
        type: "error",
        text:
          modelKind === "image"
            ? "Enter a valid Hugging Face image model repo ID like lodestones/Chroma1-HD."
            : "Enter a valid Hugging Face model repo ID like nicoboss/Qwen3-14B-Uncensored.",
      });
      return;
    }

    const chosenSpec = specs.find((s) => s.id === selectedSpecId);
    const isImage = modelKind === "image";
    const endpoint = isImage ? "/api/colab/image" : "/api/colab/model";
    const imageEngine = isImage ? detectImageEngine(effectiveModelId) : undefined;
    let currentSessionName = activeSession?.name;
    let currentRuntimeName = activeRuntime?.name;

    setBanner(null);
    try {
      // Step 1: Verify / install dependencies
      setBusyAction(
        isImage
          ? imageEngine === "sdcpp-qwen-image"
            ? "Installing/verifying stable-diffusion.cpp (sd-cli CUDA) on Colab..."
            : "Checking Colab image packages (diffusers, transformers, bitsandbytes, hf_transfer)..."
          : currentSessionName
            ? "Checking Colab packages (transformers, bitsandbytes, hf_transfer)..."
            : `Provisioning ${chosenSpec?.displayName || selectedSpecId} & checking packages...`
      );
      const depRes = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: "setup_deps",
          sessionName: currentSessionName,
          runtimeName: currentRuntimeName,
          runtimeSpec: selectedSpecId,
          specKey: chosenSpec?.specKey,
          modelId: effectiveModelId,
          engine: imageEngine,
          credentials,
        }),
      });
      const depData = await depRes.json();
      appendLogs(depData.logs);
      if (!depRes.ok) throw new Error(depData.error || "Failed to prepare Colab dependencies.");
      if (depData.runtime) {
        setActiveRuntime(depData.runtime);
        currentRuntimeName = depData.runtime.name;
      }
      if (depData.session) {
        setActiveSession(depData.session);
        currentSessionName = depData.session.name;
      }

      // Step 2: Launch non-blocking background download & load job inside Colab kernel
      setBusyAction(`Starting download of ${effectiveModelId} (${quantization}) on Colab...`);
      const startRes = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: "start_load",
          sessionName: currentSessionName,
          runtimeName: currentRuntimeName,
          runtimeSpec: selectedSpecId,
          specKey: chosenSpec?.specKey,
          modelId: effectiveModelId,
          engine: imageEngine,
          quantization,
          trustRemoteCode,
          credentials,
        }),
      });
      const startData = await startRes.json();
      appendLogs(startData.logs);
      if (!startRes.ok) throw new Error(startData.error || "Failed to start model download on Colab.");
      if (startData.runtime) {
        setActiveRuntime(startData.runtime);
        currentRuntimeName = startData.runtime.name;
      }
      if (startData.session) {
        setActiveSession(startData.session);
        currentSessionName = startData.session.name;
      }

      // Demo mode finishes immediately
      if (startData.status === "ready") {
        setTelemetry(startData.telemetry ?? null);
        if (isImage) setActiveTab("image");
        setBanner({
          type: "success",
          text: `Loaded ${startData.modelId} (${startData.quantization}) in ${startData.loadSeconds ?? "?"}s · VRAM ${startData.telemetry?.vramUsedGb ?? 0}/${startData.telemetry?.vramTotalGb ?? 0} GB`,
        });
        return;
      }

      // Step 3: Poll Colab every 4s (tolerates transient busy-kernel timeouts during weight load)
      const maxPolls = 240;
      let consecutivePollErrors = 0;
      for (let attempt = 0; attempt < maxPolls; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 4000));

        let pollData: Record<string, unknown>;
        try {
          const pollRes = await fetch(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              mode,
              action: "load_status",
              sessionName: currentSessionName,
              runtimeName: currentRuntimeName,
              runtimeSpec: selectedSpecId,
              specKey: chosenSpec?.specKey,
              credentials,
            }),
          });
          pollData = await pollRes.json();
          if (!pollRes.ok) {
            throw new Error(String(pollData.error || "Lost connection while polling Colab load status."));
          }
          consecutivePollErrors = 0;
        } catch (pollErr) {
          consecutivePollErrors += 1;
          if (consecutivePollErrors >= 4) {
            throw pollErr;
          }
          setBusyAction(
            `Colab GPU busy loading ${effectiveModelId} weights (retry ${consecutivePollErrors}/3)...`
          );
          continue;
        }

        const tel = pollData.telemetry as GpuTelemetry | null | undefined;
        if (tel) {
          setTelemetry(tel);
        }

        if (pollData.status === "ready") {
          appendLogs(pollData.logs as McpLogEntry[] | undefined);
          if (isImage) setActiveTab("image");
          setBanner({
            type: "success",
            text: `Loaded ${pollData.modelId} (${pollData.quantization}) in ${pollData.loadSeconds ?? pollData.elapsedSeconds ?? "?"}s · VRAM ${tel?.vramUsedGb ?? 0}/${tel?.vramTotalGb ?? 0} GB`,
          });
          return;
        }

        if (pollData.status === "error") {
          appendLogs(pollData.logs as McpLogEntry[] | undefined);
          throw new Error(String(pollData.error || "Model failed to load inside Google Colab."));
        }

        if (pollData.status === "idle" && attempt >= 1) {
          throw new Error(
            "Colab kernel restarted while loading the model (usually out of CPU RAM or GPU VRAM). Make sure 4-bit NF4 is selected, or switch to a High-RAM / L4 / A100 GPU."
          );
        }

        const cacheStr =
          tel?.hfCacheGb !== undefined && tel?.hfCacheGb !== null
            ? ` · HF Cache: ${tel.hfCacheGb} GB`
            : "";
        const vramStr = tel?.vramTotalGb
          ? ` · VRAM: ${tel.vramUsedGb}/${tel.vramTotalGb} GB`
          : "";
        setBusyAction(
          `${String(pollData.stage || `Downloading & loading ${effectiveModelId}...`)} (${Math.round(Number(pollData.elapsedSeconds ?? 0))}s${cacheStr}${vramStr})`
        );
      }

      throw new Error("Timed out after 15 minutes waiting for Colab model load.");
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "Model load failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateImage = async () => {
    if (!imageGenConfig.prompt.trim() || busyAction) return;
    const isEdit = Boolean(initImageDataUrl);
    const inputSnapshot = initImageDataUrl ?? undefined;
    const chosenSpec = specs.find((s) => s.id === selectedSpecId);
    let currentSessionName = activeSession?.name;
    let currentRuntimeName = activeRuntime?.name;

    setBusyAction(isEdit ? "Sending image & edit prompt to Colab GPU..." : "Starting image generation on Colab GPU...");
    setBanner(null);

    try {
      const startRes = await fetch("/api/colab/image", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: "start_generate",
          sessionName: currentSessionName,
          runtimeName: currentRuntimeName,
          runtimeSpec: selectedSpecId,
          specKey: chosenSpec?.specKey,
          modelId: telemetry?.loadedModel || effectiveModelId,
          config: imageGenConfig,
          initImageBase64: initImageDataUrl,
          credentials,
        }),
      });
      const startData = await startRes.json();
      appendLogs(startData.logs);
      if (!startRes.ok) throw new Error(startData.error || "Image generation failed to start.");
      if (startData.runtime) {
        setActiveRuntime(startData.runtime);
        currentRuntimeName = startData.runtime.name;
      }
      if (startData.session) {
        setActiveSession(startData.session);
        currentSessionName = startData.session.name;
      }

      // Demo mode finishes immediately
      if (startData.status === "ready" && startData.imageDataUrl) {
        const item: GeneratedImageItem = {
          id: crypto.randomUUID(),
          prompt: imageGenConfig.prompt,
          negativePrompt: imageGenConfig.negativePrompt || undefined,
          mode: isEdit ? "img2img" : "txt2img",
          modelId: startData.modelId || telemetry?.loadedModel || effectiveModelId,
          gpuName: startData.gpuName || telemetry?.gpuName,
          width: startData.width || imageGenConfig.width,
          height: startData.height || imageGenConfig.height,
          steps: imageGenConfig.steps,
          guidanceScale: imageGenConfig.guidanceScale,
          strength: isEdit ? imageGenConfig.strength : undefined,
          seed: startData.seed ?? 0,
          latencyMs: startData.latencyMs ?? 0,
          imageDataUrl: startData.imageDataUrl,
          inputImageDataUrl: inputSnapshot,
          createdAt: new Date().toISOString(),
        };
        setImageGallery((prev) => [item, ...prev]);
        setBanner({ type: "success", text: `${isEdit ? "Edited" : "Generated"} image (Demo Mode).` });
        return;
      }

      // Poll gen_status every 4 seconds (tolerates transient busy-GPU poll timeouts)
      const maxPolls = 150;
      let consecutiveGenErrors = 0;
      for (let attempt = 0; attempt < maxPolls; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 4000));

        let pollData: Record<string, unknown>;
        try {
          const pollRes = await fetch("/api/colab/image", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              mode,
              action: "gen_status",
              sessionName: currentSessionName,
              runtimeName: currentRuntimeName,
              credentials,
            }),
          });
          pollData = await pollRes.json();
          if (!pollRes.ok) throw new Error(String(pollData.error || "Lost connection while polling image generation."));
          consecutiveGenErrors = 0;
        } catch (pollErr) {
          consecutiveGenErrors += 1;
          if (consecutiveGenErrors >= 4) {
            throw pollErr;
          }
          setBusyAction(`Colab GPU busy rendering image (retry ${consecutiveGenErrors}/3)...`);
          continue;
        }

        const tel = pollData.telemetry as GpuTelemetry | null | undefined;
        if (tel) setTelemetry(tel);

        if (pollData.status === "ready" && typeof pollData.imageDataUrl === "string") {
          appendLogs(pollData.logs as McpLogEntry[] | undefined);
          const item: GeneratedImageItem = {
            id: crypto.randomUUID(),
            prompt: imageGenConfig.prompt,
            negativePrompt: imageGenConfig.negativePrompt || undefined,
            mode: isEdit ? "img2img" : "txt2img",
            modelId: String(pollData.modelId || telemetry?.loadedModel || effectiveModelId),
            gpuName: String(pollData.gpuName || telemetry?.gpuName || ""),
            width: Number(pollData.width || imageGenConfig.width),
            height: Number(pollData.height || imageGenConfig.height),
            steps: imageGenConfig.steps,
            guidanceScale: imageGenConfig.guidanceScale,
            strength: isEdit ? imageGenConfig.strength : undefined,
            seed: Number(pollData.seed ?? startData.seed ?? 0),
            latencyMs: Number(pollData.latencyMs ?? Math.round(Number(pollData.elapsedSeconds ?? 0) * 1000)),
            imageDataUrl: pollData.imageDataUrl,
            inputImageDataUrl: inputSnapshot,
            createdAt: new Date().toISOString(),
          };
          setImageGallery((prev) => [item, ...prev]);
          setBanner({
            type: "success",
            text: `${isEdit ? "Edited" : "Generated"} ${item.width}×${item.height} image in ${(item.latencyMs / 1000).toFixed(1)}s (seed ${item.seed}).`,
          });
          return;
        }

        if (pollData.status === "error") {
          appendLogs(pollData.logs as McpLogEntry[] | undefined);
          throw new Error(String(pollData.error || "Image generation failed on Colab."));
        }

        if (pollData.status === "idle" && attempt >= 1) {
          throw new Error("Colab kernel restarted during image generation (likely GPU VRAM OOM). Try a smaller resolution or 4-bit quantization.");
        }

        setBusyAction(
          `${String(pollData.stage || (isEdit ? "Editing image on Colab GPU..." : "Generating image on Colab GPU..."))} (${Math.round(Number(pollData.elapsedSeconds ?? 0))}s)`
        );
      }

      throw new Error("Timed out waiting for image generation.");
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "Image generation failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnloadModel = async () => {
    if (!activeSession) return;
    setBusyAction("Unloading model & clearing CUDA VRAM...");
    setBanner(null);
    try {
      const res = await fetch("/api/colab/model", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: "unload",
          sessionName: activeSession.name,
          credentials,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to unload model.");
      if (data.telemetry) setTelemetry(data.telemetry);
      appendLogs(data.logs);
      setBanner({ type: "info", text: "Model unloaded and CUDA cache cleared." });
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "Unload failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSetupDeps = async () => {
    const chosenSpec = specs.find((s) => s.id === selectedSpecId);
    const isImage = modelKind === "image";
    const imageEngine = isImage ? detectImageEngine(effectiveModelId) : undefined;
    setBusyAction(
      isImage
        ? imageEngine === "sdcpp-qwen-image"
          ? "Installing stable-diffusion.cpp (sd-cli CUDA) on Colab..."
          : "Installing/verifying diffusers, transformers & bitsandbytes on Colab..."
        : "Installing/verifying transformers, accelerate & bitsandbytes..."
    );
    setBanner(null);
    try {
      const res = await fetch(isImage ? "/api/colab/image" : "/api/colab/model", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: "setup_deps",
          sessionName: activeSession?.name,
          runtimeName: activeRuntime?.name,
          runtimeSpec: selectedSpecId,
          specKey: chosenSpec?.specKey,
          modelId: effectiveModelId,
          engine: imageEngine,
          credentials,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Dependency check failed.");
      if (data.runtime) setActiveRuntime(data.runtime);
      if (data.session) setActiveSession(data.session);
      appendLogs(data.logs);
      setBanner({
        type: "success",
        text: isImage
          ? `Colab Image deps ready (${data.engine === "sdcpp-qwen-image" ? "sd-cli CUDA" : `diffusers ${data.diffusers_version ?? ""}`})`
          : `Colab ready: PyTorch ${data.torch_version ?? ""} · Transformers ${data.transformers_version ?? ""}`,
      });
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "Dependency install failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = chatInput.trim();
    if (!prompt || busyAction) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: prompt,
      createdAt: new Date().toISOString(),
    };

    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    setChatInput("");
    setBusyAction(`Generating on ${telemetry?.loadedModel ?? "Colab GPU"}...`);
    setBanner(null);

    try {
      const res = await fetch("/api/colab/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          sessionName: activeSession?.name,
          messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
          config: genConfig,
          credentials,
        }),
      });
      const data = await res.json();
      appendLogs(data.logs);
      if (!res.ok) throw new Error(data.error || "Chat inference failed.");

      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: data.reply,
        createdAt: new Date().toISOString(),
        latencyMs: data.latencyMs,
        tokensGenerated: data.tokensGenerated,
        modelId: data.modelId,
        gpuName: data.gpuName,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "Inference failed." });
    } finally {
      setBusyAction(null);
    }
  };

  // IME-safe Enter-to-submit (Modern Web Guidance)
  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return;
      }
      chatFormRef.current?.requestSubmit();
    }
  };

  const handleRunConsoleCode = async () => {
    if (!activeSession && mode === "mcp") {
      setBanner({ type: "error", text: "No active Colab session." });
      return;
    }
    setBusyAction("Running Python in Colab MCP session...");
    try {
      const res = await fetch("/api/colab/exec", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          action: "execute_code",
          sessionName: activeSession?.name,
          code: consoleCode,
          credentials,
        }),
      });
      const data = await res.json();
      appendLogs(data.logs);
      if (!res.ok) throw new Error(data.error || "Code execution failed.");
      setConsoleOutput([data.stdout, data.stderr ? `STDERR:\n${data.stderr}` : ""].filter(Boolean).join("\n\n"));
    } catch (err) {
      setConsoleOutput(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscoverTools = async () => {
    setBusyAction("Querying Colab MCP tools/list...");
    try {
      const res = await fetch("/api/colab/exec", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode, action: "list_tools", credentials }),
      });
      const data = await res.json();
      appendLogs(data.logs);
      if (!res.ok) throw new Error(data.error || "Could not list MCP tools.");
      setDiscoveredTools(data.tools ?? []);
    } catch (err) {
      setBanner({ type: "error", text: err instanceof Error ? err.message : "tools/list failed." });
    } finally {
      setBusyAction(null);
    }
  };

  const vramPct =
    telemetry && telemetry.vramTotalGb > 0
      ? Math.min(100, Math.round((telemetry.vramUsedGb / telemetry.vramTotalGb) * 100))
      : 0;

  const modelCatalog = hfSearchResults.length > 0 ? hfSearchResults : CURATED_HF_MODELS;
  const imageModelCatalog = hfImageSearchResults.length > 0 ? hfImageSearchResults : CURATED_IMAGE_MODELS;

  return (
    <div className="flex min-h-screen flex-col bg-[#0b0e14] text-slate-100">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 bg-[#0e131d]/95 px-5 py-3 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-600 text-slate-950 shadow-lg shadow-amber-500/20">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-bold tracking-tight text-white">HF GPU Studio</span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  mode === "modal"
                    ? "border-lime-400/50 bg-lime-500/15 text-lime-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}
              >
                {mode === "modal" ? "Modal Cloud" : mode === "demo" ? "Demo" : "Google Colab"}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Run Hugging Face LLMs &amp; Image models on Google Colab or Modal GPUs
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Platform & Backend Switcher */}
          <div className="flex items-center rounded-lg border border-slate-700/80 bg-slate-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => switchMode("cli")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                mode === "cli" ? "bg-emerald-500/20 text-emerald-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Colab (CLI)
            </button>
            <button
              type="button"
              onClick={() => switchMode("mcp")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                mode === "mcp" ? "bg-amber-500/20 text-amber-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Colab (MCP)
            </button>
            <button
              type="button"
              onClick={() => switchMode("modal")}
              className={`rounded-md px-2.5 py-1 font-semibold transition ${
                mode === "modal" ? "bg-lime-500/20 text-lime-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Modal
            </button>
            <button
              type="button"
              onClick={() => switchMode("demo")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                mode === "demo" ? "bg-sky-500/20 text-sky-300" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Demo
            </button>
          </div>

          {/* Active Compute Pill */}
          <div className="hidden items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs sm:flex">
            <span
              className={`h-2 w-2 rounded-full ${
                activeRuntime ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-slate-600"
              }`}
            />
            <span className="font-medium text-slate-200">
              {telemetry?.gpuName || activeRuntime?.accelerator || "No Runtime"}
            </span>
            {subscription?.computeUnitsRemaining !== undefined && subscription.computeUnitsRemaining !== null && (
              <span className="border-l border-slate-700 pl-2 text-amber-300">
                {subscription.computeUnitsRemaining} CU
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void fetchStatus()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyAction ? "animate-spin" : ""}`} />
            Sync
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400"
          >
            <Settings className="h-3.5 w-3.5" />
            Settings
          </button>
        </div>
      </header>

      {/* Status / Error Banner */}
      {(banner || busyAction) && (
        <div
          className={`flex items-center justify-between gap-3 border-b px-5 py-2 text-xs ${
            busyAction
              ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
              : banner?.type === "error"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
                : banner?.type === "success"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                  : "border-sky-500/30 bg-sky-500/10 text-sky-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {busyAction ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            ) : banner?.type === "error" ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            )}
            <span className="break-words">{busyAction || banner?.text}</span>
          </div>
          {!busyAction && banner && (
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="shrink-0 text-xs underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Main Split Dashboard */}
      <div className="grid flex-1 grid-cols-1 lg:grid-cols-[380px_1fr]">
        {/* Left Sidebar: GPU Switcher + HF Model Loader + Generation Settings */}
        <aside className="studio-scroll flex flex-col gap-5 border-b border-slate-800/90 bg-[#101520] p-4 lg:h-[calc(100vh-61px)] lg:overflow-y-auto lg:border-r lg:border-b-0">
          {/* 1. Cloud Compute & GPU (Google Colab / Modal) */}
          <section className="rounded-2xl border border-slate-800 bg-[#141b29] p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <Zap className={`h-4 w-4 ${mode === "modal" ? "text-lime-400" : "text-amber-400"}`} />
                1. {mode === "modal" ? "Modal Compute & GPU" : "Colab Compute & GPU"}
              </h2>
              <span className="text-[11px] text-slate-400">
                {subscription?.tier ?? (mode === "modal" ? "Modal Cloud" : "Google Colab")}
              </span>
            </div>

            <div className="studio-scroll max-h-64 space-y-2 overflow-y-auto pr-1">
              {specs.map((spec) => {
                const isSelected = selectedSpecId === spec.id;
                const isActive = activeRuntime?.runtimeSpec === spec.id;
                return (
                  <button
                    key={spec.id}
                    type="button"
                    disabled={!spec.eligible}
                    title={!spec.eligible ? "Not available on your current Colab plan" : undefined}
                    onClick={() => setSelectedSpecId(spec.id)}
                    className={`w-full rounded-xl border p-2.5 text-left transition ${
                      isSelected
                        ? "border-amber-500/80 bg-amber-500/10"
                        : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                    } ${!spec.eligible ? "cursor-not-allowed opacity-50" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate text-xs font-semibold text-white">{spec.displayName}</span>
                        {isActive && (
                          <span className="shrink-0 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                            ACTIVE
                          </span>
                        )}
                        {!spec.eligible && (
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            Not on your plan
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                        {spec.vramGb > 0 ? `${spec.vramGb} GB VRAM` : spec.accelerator} · {spec.tier}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span className="truncate pr-2">{spec.description}</span>
                      {spec.computeUnitsPerHour && (
                        <span className="shrink-0 text-amber-300/90">{spec.computeUnitsPerHour}</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={Boolean(busyAction) || specs.find((s) => s.id === selectedSpecId)?.eligible === false}
                onClick={() => void handleProvisionOrSwitchGpu()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5" />
                {activeRuntime ? "Switch GPU Runtime" : "Provision GPU"}
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction) || !activeRuntime}
                onClick={() => void handleTerminateRuntime()}
                title="Terminate Colab runtime to stop compute unit usage"
                className="inline-flex items-center justify-center rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-40"
              >
                <Power className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Live VRAM Telemetry */}
            {telemetry && (
              <div className="mt-3.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-slate-300">
                    <Activity className="h-3.5 w-3.5 text-emerald-400" />
                    GPU VRAM
                  </span>
                  <span className="font-mono text-[11px] text-slate-300">
                    {telemetry.vramUsedGb} / {telemetry.vramTotalGb} GB ({vramPct}%)
                  </span>
                </div>
                <progress
                  className="studio-progress"
                  value={telemetry.vramUsedGb}
                  max={Math.max(telemetry.vramTotalGb, 0.1)}
                  aria-label="GPU VRAM usage"
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>Util: {telemetry.utilizationPct}%</span>
                  {telemetry.temperatureC !== null && telemetry.temperatureC !== undefined && (
                    <span>Temp: {telemetry.temperatureC}°C</span>
                  )}
                  {telemetry.hfCacheGb !== null && telemetry.hfCacheGb !== undefined && (
                    <span>HF Cache: {telemetry.hfCacheGb} GB</span>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 2. Hugging Face Model Hub & Loader */}
          <section className="rounded-2xl border border-slate-800 bg-[#141b29] p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <Download className="h-4 w-4 text-amber-400" />
                2. Hugging Face Model
              </h2>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void handleSetupDeps()}
                className="inline-flex items-center gap-1 text-[11px] text-slate-400 transition hover:text-amber-300 disabled:opacity-40"
              >
                <Wrench className="h-3 w-3" />
                Setup Deps
              </button>
            </div>

            {/* Model Type Switcher: Text LLMs vs Image Models */}
            <div className="mb-2.5 grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setModelKind("llm");
                  setCustomModelInput("");
                  setHfSearchQuery("");
                  setHfSearchResults([]);
                  setActiveTab("chat");
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold transition ${
                  modelKind === "llm"
                    ? "bg-amber-500/20 text-amber-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Text LLMs
              </button>
              <button
                type="button"
                onClick={() => {
                  setModelKind("image");
                  setCustomModelInput("");
                  setHfSearchQuery("");
                  setHfImageSearchResults([]);
                  setActiveTab("image");
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold transition ${
                  modelKind === "image"
                    ? "bg-fuchsia-500/20 text-fuchsia-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                Image Models
              </button>
            </div>

            {/* Live Hugging Face Hub Search */}
            <form onSubmit={handleSearchHf} className="mb-2.5 flex gap-1.5">
              <label htmlFor="hf-search-input" className="sr-only">
                Search Hugging Face Hub
              </label>
              <input
                id="hf-search-input"
                type="search"
                value={hfSearchQuery}
                onChange={(e) => {
                  setHfSearchQuery(e.target.value);
                  if (!e.target.value.trim()) {
                    setHfSearchResults([]);
                    setHfImageSearchResults([]);
                  }
                }}
                placeholder={
                  modelKind === "image"
                    ? "Search HF Image models (e.g. flux, pony, sdxl, chroma)..."
                    : "Search Hugging Face Hub (e.g. llama, qwen, phi)..."
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={searchingHf}
                aria-label="Search Hugging Face Hub"
                className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-slate-200 hover:bg-slate-700"
              >
                {searchingHf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              </button>
            </form>

            {/* Preset / Search Results List */}
            <div className="studio-scroll max-h-52 space-y-1.5 overflow-y-auto pr-1">
              {modelKind === "llm"
                ? modelCatalog.map((m) => {
                    const selected = !customModelInput.trim() && selectedModelId === m.id;
                    const loaded = telemetry?.loadedModel === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setSelectedModelId(m.id);
                          setCustomModelInput("");
                          setQuantization(m.recommendedQuant);
                        }}
                        className={`w-full rounded-xl border p-2 text-left transition ${
                          selected
                            ? "border-amber-500/80 bg-amber-500/10"
                            : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-white">{m.id}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {m.gated && (
                              <span title="Requires HF_TOKEN" className="text-amber-400">
                                <Lock className="h-3 w-3" />
                              </span>
                            )}
                            {loaded && (
                              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                LOADED
                              </span>
                            )}
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {m.params}
                            </span>
                          </div>
                        </div>
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">{m.description}</p>
                      </button>
                    );
                  })
                : imageModelCatalog.map((m) => {
                    const selected = !customModelInput.trim() && selectedImageModelId === m.id;
                    const loaded = telemetry?.loadedModel === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setSelectedImageModelId(m.id);
                          setCustomModelInput("");
                          setQuantization(m.recommendedQuant);
                          setImageGenConfig((prev) => ({
                            ...prev,
                            steps: m.defaultSteps,
                            guidanceScale: m.defaultGuidance,
                            width: m.defaultWidth,
                            height: m.defaultHeight,
                          }));
                        }}
                        className={`w-full rounded-xl border p-2 text-left transition ${
                          selected
                            ? "border-fuchsia-500/80 bg-fuchsia-500/10"
                            : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-white">{m.id}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {m.gated && (
                              <span title="Requires HF_TOKEN" className="text-amber-400">
                                <Lock className="h-3 w-3" />
                              </span>
                            )}
                            {loaded && (
                              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                LOADED
                              </span>
                            )}
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-fuchsia-200">
                              {m.architecture}
                            </span>
                          </div>
                        </div>
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">{m.description}</p>
                      </button>
                    );
                  })}
            </div>

            {/* Direct Custom HF Repo ID */}
            <div className="mt-3">
              <label htmlFor="custom-hf-id" className="mb-1 block text-[11px] font-medium text-slate-400">
                Or paste any custom Hugging Face Repo ID
              </label>
              <input
                id="custom-hf-id"
                type="text"
                value={customModelInput}
                onChange={(e) => setCustomModelInput(e.target.value)}
                placeholder="org/model-name (overrides selection above)"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>

            {/* Quantization & Options */}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="quant-select" className="mb-1 block text-[11px] font-medium text-slate-400">
                  Quantization / Dtype
                </label>
                <select
                  id="quant-select"
                  value={quantization}
                  onChange={(e) => setQuantization(e.target.value as QuantizationMode)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                >
                  <option value="4bit">4-bit NF4 (Best for T4)</option>
                  <option value="8bit">8-bit (bitsandbytes)</option>
                  <option value="fp16">FP16 (Half precision)</option>
                  <option value="bf16">BF16 (L4 / A100 / H100)</option>
                  <option value="auto">Auto</option>
                </select>
              </div>
              <div className="flex items-end pb-1">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={trustRemoteCode}
                    onChange={(e) => setTrustRemoteCode(e.target.checked)}
                    className="h-4 w-4 rounded"
                  />
                  <span>trust_remote_code</span>
                </label>
              </div>
            </div>

            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void handleLoadModel()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                Download &amp; Load Model
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction) || !telemetry?.loadedModel}
                onClick={() => void handleUnloadModel()}
                title="Unload model and free GPU VRAM"
                className="inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </section>

          {/* 3. Generation Controls */}
          <section className="rounded-2xl border border-slate-800 bg-[#141b29] p-4">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <Sliders className="h-4 w-4 text-amber-400" />
              3. Inference Parameters
            </h2>

            <div className="space-y-3">
              <div>
                <label htmlFor="sys-prompt" className="mb-1 block text-[11px] font-medium text-slate-400">
                  System Prompt
                </label>
                <textarea
                  id="sys-prompt"
                  rows={2}
                  value={genConfig.systemPrompt}
                  onChange={(e) => setGenConfig((c) => ({ ...c, systemPrompt: e.target.value }))}
                  className="w-full resize-y rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-[11px]">
                  <label htmlFor="range-temp" className="text-slate-400">
                    Temperature
                  </label>
                  <span className="font-mono text-amber-300">{genConfig.temperature.toFixed(2)}</span>
                </div>
                <input
                  id="range-temp"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={genConfig.temperature}
                  onChange={(e) => setGenConfig((c) => ({ ...c, temperature: Number(e.target.value) }))}
                  className="w-full"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-[11px]">
                  <label htmlFor="range-topp" className="text-slate-400">
                    Top-P
                  </label>
                  <span className="font-mono text-amber-300">{genConfig.topP.toFixed(2)}</span>
                </div>
                <input
                  id="range-topp"
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={genConfig.topP}
                  onChange={(e) => setGenConfig((c) => ({ ...c, topP: Number(e.target.value) }))}
                  className="w-full"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-[11px]">
                  <label htmlFor="range-tokens" className="text-slate-400">
                    Max New Tokens
                  </label>
                  <span className="font-mono text-amber-300">{genConfig.maxNewTokens}</span>
                </div>
                <input
                  id="range-tokens"
                  type="range"
                  min={64}
                  max={2048}
                  step={64}
                  value={genConfig.maxNewTokens}
                  onChange={(e) => setGenConfig((c) => ({ ...c, maxNewTokens: Number(e.target.value) }))}
                  className="w-full"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={genConfig.doSample}
                  onChange={(e) => setGenConfig((c) => ({ ...c, doSample: e.target.checked }))}
                  className="h-4 w-4 rounded"
                />
                <span>Stochastic sampling (uncheck for greedy decoding)</span>
              </label>
            </div>
          </section>
        </aside>

        {/* Right Main Area: Chat Playground + Colab MCP Console */}
        <main className="flex flex-col lg:h-[calc(100vh-61px)]">
          {/* Workspace Tab Header */}
          <div className="flex items-center justify-between border-b border-slate-800/90 bg-[#0d111a] px-5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("chat");
                  setModelKind("llm");
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === "chat"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5 text-amber-400" />
                Chat (LLMs)
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveTab("image");
                  setModelKind("image");
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === "image"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5 text-fuchsia-400" />
                Image Studio ({imageGallery.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("console")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === "console"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                }`}
              >
                <Terminal className="h-3.5 w-3.5 text-sky-400" />
                {mode === "modal" ? "Modal Console" : "Colab Console"} ({mcpLogs.length})
              </button>
            </div>

            <div className="flex items-center gap-3 text-xs">
              {telemetry?.loadedModel ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-300">
                  <Sparkles className="h-3 w-3" />
                  {telemetry.loadedModel} ({telemetry.quantization})
                </span>
              ) : (
                <span className="text-slate-500">No model loaded yet</span>
              )}
              {messages.length > 0 && activeTab === "chat" && (
                <button
                  type="button"
                  onClick={() => setMessages([])}
                  className="text-slate-400 transition hover:text-rose-300"
                >
                  Clear Chat
                </button>
              )}
            </div>
          </div>

          {activeTab === "image" ? (
            <ImageStudio
              loadedImageModel={
                telemetry?.loadedModelKind === "image" || (telemetry?.loadedModel && modelKind === "image")
                  ? telemetry.loadedModel
                  : null
              }
              loadedGpuName={telemetry?.gpuName || activeRuntime?.accelerator}
              config={imageGenConfig}
              onConfigChange={setImageGenConfig}
              initImageDataUrl={initImageDataUrl}
              onInitImageChange={setInitImageDataUrl}
              gallery={imageGallery}
              onClearGallery={() => setImageGallery([])}
              busyAction={busyAction}
              onGenerate={() => void handleGenerateImage()}
            />
          ) : activeTab === "chat" ? (
            <>
              {/* Chat Transcript */}
              <div className="studio-scroll flex-1 space-y-4 overflow-y-auto p-5">
                {messages.length === 0 ? (
                  <div className="mx-auto mt-10 max-w-2xl rounded-2xl border border-slate-800/90 bg-[#111724] p-6">
                    <div className="flex items-center gap-2.5 text-amber-400">
                      <Sparkles className="h-5 w-5" />
                      <h2 className="text-base font-semibold text-white">
                        Run Hugging Face Models on Google Colab via MCP
                      </h2>
                    </div>
                    <p className="mt-2 text-sm text-slate-400">
                      This Next.js UI connects to Google Colab&apos;s Model Context Protocol server
                      (<code className="text-amber-300">https://colaboratory.googleapis.com/mcp</code>) to
                      provision GPUs, download weights from Hugging Face, and execute inference in a stateful
                      Colab kernel.
                    </p>
                    <ol className="mt-4 grid gap-2.5 text-xs text-slate-300 sm:grid-cols-3">
                      <li className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                        <div className="font-semibold text-amber-300">Step 1 · Pick GPU</div>
                        <p className="mt-1 text-slate-400">
                          Choose T4, L4, A100, or H100 on the left and click <strong>Switch / Provision GPU</strong>.
                        </p>
                      </li>
                      <li className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                        <div className="font-semibold text-emerald-300">Step 2 · Load HF Model</div>
                        <p className="mt-1 text-slate-400">
                          Select a curated model or search Hugging Face Hub, pick 4-bit/FP16, and click{" "}
                          <strong>Download &amp; Load</strong>.
                        </p>
                      </li>
                      <li className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                        <div className="font-semibold text-sky-300">Step 3 · Chat &amp; Inspect</div>
                        <p className="mt-1 text-slate-400">
                          Send prompts below and inspect live MCP JSON-RPC calls &amp; GPU VRAM in the Console tab.
                        </p>
                      </li>
                    </ol>
                  </div>
                ) : (
                  messages.map((m) => (
                    <div
                      key={m.id}
                      className={`mx-auto flex max-w-3xl gap-3 ${
                        m.role === "user" ? "justify-end" : "justify-start"
                      }`}
                    >
                      {m.role === "assistant" && (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                          <Bot className="h-4 w-4" />
                        </div>
                      )}
                      <div
                        className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                          m.role === "user"
                            ? "bg-amber-500 text-slate-950"
                            : "border border-slate-800 bg-[#141b29] text-slate-100"
                        }`}
                      >
                        <div className="whitespace-pre-wrap break-words">{m.content}</div>
                        {m.role === "assistant" && (m.latencyMs || m.modelId) && (
                          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-1.5 font-mono text-[10px] text-slate-400">
                            {m.modelId && <span>{m.modelId}</span>}
                            {m.gpuName && <span>· {m.gpuName}</span>}
                            {m.tokensGenerated && <span>· {m.tokensGenerated} tok</span>}
                            {m.latencyMs && <span>· {m.latencyMs} ms</span>}
                          </div>
                        )}
                      </div>
                      {m.role === "user" && (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-slate-300">
                          <User className="h-4 w-4" />
                        </div>
                      )}
                    </div>
                  ))
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Chat Composer (IME-safe Enter-to-submit) */}
              <form
                ref={chatFormRef}
                onSubmit={handleSendMessage}
                className="border-t border-slate-800/90 bg-[#0e131d] p-4"
              >
                <div className="mx-auto flex max-w-3xl items-end gap-2.5">
                  <div className="flex-1">
                    <label htmlFor="chat-composer" className="sr-only">
                      Prompt for Hugging Face model on Colab
                    </label>
                    <textarea
                      id="chat-composer"
                      rows={2}
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={handleTextareaKeyDown}
                      placeholder={
                        telemetry?.loadedModel
                          ? `Ask ${telemetry.loadedModel} on ${telemetry.gpuName}... (Enter to send, Shift+Enter for newline)`
                          : "Load a Hugging Face model on the left first, then type your prompt here..."
                      }
                      className="w-full resize-none rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={Boolean(busyAction) || !chatInput.trim()}
                    className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-amber-500 px-4 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-40"
                  >
                    {busyAction ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    Send
                  </button>
                </div>
              </form>
            </>
          ) : (
            /* Tab 2: Colab MCP Console & Python Runner */
            <div className="studio-scroll flex-1 space-y-5 overflow-y-auto p-5">
              {/* Interactive Python Cell via MCP execute_code */}
              <section className="rounded-2xl border border-slate-800 bg-[#121826] p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Terminal className="h-4 w-4 text-sky-400" />
                    Direct Colab Session Execution (<code>execute_code</code>)
                  </h2>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_PYTHON_SNIPPETS.map((s) => (
                      <button
                        key={s.label}
                        type="button"
                        onClick={() => setConsoleCode(s.code)}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-500/60 hover:text-white"
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label htmlFor="colab-python-editor" className="sr-only">
                  Python code to run in Google Colab
                </label>
                <textarea
                  id="colab-python-editor"
                  rows={5}
                  value={consoleCode}
                  onChange={(e) => setConsoleCode(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-emerald-300 focus:border-sky-500 focus:outline-none"
                />

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void handleRunConsoleCode()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run on Colab
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void handleDiscoverTools()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    Inspect MCP Tools (tools/list)
                  </button>
                </div>

                {consoleOutput && (
                  <pre className="studio-scroll mt-3 max-h-60 overflow-auto rounded-xl border border-slate-800 bg-black/70 p-3 font-mono text-xs text-slate-200">
                    {consoleOutput}
                  </pre>
                )}

                {discoveredTools.length > 0 && (
                  <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/80 p-3">
                    <div className="mb-2 text-xs font-semibold text-sky-300">
                      Discovered MCP Tools ({discoveredTools.length})
                    </div>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {discoveredTools.map((t) => (
                        <div key={t.name} className="rounded-lg border border-slate-800 bg-slate-900/70 p-2 text-xs">
                          <div className="font-mono font-semibold text-amber-300">{t.name}</div>
                          {t.description && <div className="mt-0.5 text-[11px] text-slate-400">{t.description}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              {/* MCP JSON-RPC Activity Log */}
              <section className="rounded-2xl border border-slate-800 bg-[#121826] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white">MCP JSON-RPC Call Log</h2>
                  {mcpLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setMcpLogs([])}
                      className="text-xs text-slate-400 hover:text-white"
                    >
                      Clear Log
                    </button>
                  )}
                </div>

                {mcpLogs.length === 0 ? (
                  <p className="text-xs text-slate-500">No MCP calls recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {mcpLogs.map((log) => (
                      <div
                        key={log.id}
                        className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 font-mono text-[11px]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-300">
                              {log.tool}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                              {log.mode}
                            </span>
                            <span className="text-emerald-400">{log.durationMs} ms</span>
                          </div>
                          <span className="text-slate-500">
                            {new Date(log.timestamp).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="mt-1.5 truncate text-slate-400">req: {log.requestPreview}</div>
                        <div className="mt-0.5 truncate text-slate-300">res: {log.responsePreview}</div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </main>
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        mode={mode}
        onModeChange={(nextMode) => {
          setMode(nextMode);
          setActiveRuntime(null);
          setActiveSession(null);
          setTelemetry(null);
        }}
        credentials={credentials}
        onSaveCredentials={(nextCreds) => {
          setCredentials(nextCreds);
          void fetchStatus(mode, nextCreds, "");
        }}
      />
    </div>
  );
}
