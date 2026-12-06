import { NextResponse } from "next/server";
import { detectImageEngine } from "@/lib/models";
import type { HfModelPreset, ImageModelPreset } from "@/types/colab";

interface HfHubModelResponse {
  id: string;
  downloads?: number;
  likes?: number;
  gated?: boolean | string;
  pipeline_tag?: string;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const query = (searchParams.get("q") || "").trim();
  const kind = searchParams.get("kind") === "image" ? "image" : "llm";

  if (!query) {
    return NextResponse.json({ models: [] });
  }

  try {
    const url = new URL("https://huggingface.co/api/models");
    url.searchParams.set("search", query);
    url.searchParams.set("filter", kind === "image" ? "text-to-image" : "text-generation");
    url.searchParams.set("sort", "downloads");
    url.searchParams.set("direction", "-1");
    url.searchParams.set("limit", "10");

    const res = await fetch(url.toString(), {
      headers: { accept: "application/json" },
      next: { revalidate: 120 },
    });

    if (!res.ok) {
      throw new Error(`Hugging Face API returned ${res.status}`);
    }

    const raw = (await res.json()) as HfHubModelResponse[];

    if (kind === "image") {
      const models: ImageModelPreset[] = raw
        .filter((m) => m.id && m.id.includes("/"))
        .map((m) => {
          const [author, ...rest] = m.id.split("/");
          const shortName = rest.join("/");
          const engine = detectImageEngine(m.id);
          return {
            id: m.id,
            name: shortName,
            author,
            architecture: engine === "sdcpp-qwen-image" ? "Qwen-Image · sd.cpp" : "Diffusers",
            engine,
            minVramGb: 10,
            gated: Boolean(m.gated),
            defaultSteps: engine === "sdcpp-qwen-image" ? 8 : 25,
            defaultGuidance: engine === "sdcpp-qwen-image" ? 1.0 : 5.0,
            defaultWidth: 1024,
            defaultHeight: 1024,
            supportsEdit: true,
            recommendedQuant: "4bit",
            description: `Live image model from Hugging Face Hub (${m.pipeline_tag ?? "text-to-image"}).`,
            downloads: m.downloads,
          };
        });
      return NextResponse.json({ models });
    }

    const models: HfModelPreset[] = raw
      .filter((m) => m.id && m.id.includes("/"))
      .map((m) => {
        const [author, ...rest] = m.id.split("/");
        const shortName = rest.join("/");
        return {
          id: m.id,
          name: shortName,
          author,
          params: "HF Hub",
          minVramGb: 6,
          task: shortName.toLowerCase().includes("coder")
            ? "code"
            : shortName.toLowerCase().includes("r1") || shortName.toLowerCase().includes("think")
              ? "reasoning"
              : "chat",
          gated: Boolean(m.gated),
          recommendedQuant: "4bit",
          description: `Live result from Hugging Face Hub (${m.pipeline_tag ?? "text-generation"}).`,
          downloads: m.downloads,
          likes: m.likes,
        };
      });

    return NextResponse.json({ models });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to search Hugging Face Hub.";
    return NextResponse.json({ error: message, models: [] }, { status: 502 });
  }
}
