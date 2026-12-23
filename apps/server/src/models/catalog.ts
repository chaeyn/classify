import type { ModelInfo } from "@chaeyn/classify-protocol";

type ModelFacts = {
  readonly efforts: readonly string[];
  readonly contextWindow: number | null;
  readonly images: boolean;
};

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const REASONING_EFFORTS = ["low", "medium", "high"] as const;

const SHIPPED: Readonly<Record<string, readonly ModelInfo[]>> = {};

export function shippedModels(provider: string): readonly ModelInfo[] | null {
  return SHIPPED[provider] ?? null;
}

function modelFacts(id: string): ModelFacts | null {
  return deepseekFacts(id) ?? geminiFacts(id) ?? claudeFacts(id) ?? openaiFacts(id);
}

function deepseekFacts(id: string): ModelFacts | null {
  if (id === "deepseek/deepseek-v4.1-flash-eco") return { efforts: [], contextWindow: null, images: true };
  return null;
}

function geminiFacts(id: string): ModelFacts | null {
  if (!id.startsWith("gemini-")) return null;
  return { efforts: [], contextWindow: null, images: true };
}

type DecorateInput = {
  readonly id: string;
  readonly label: string | null;
  readonly efforts: readonly string[];
  readonly contextWindow: number | null;
  readonly images?: boolean;
};

export function decorateModel(model: DecorateInput): ModelInfo {
  const facts = modelFacts(model.id);
  const efforts = model.efforts.length > 0 ? [...model.efforts] : [...(facts?.efforts ?? [])];
  return {
    id: model.id,
    label: model.label,
    efforts,
    contextWindow: model.contextWindow ?? facts?.contextWindow ?? null,
    images: facts?.images ?? model.images ?? false,
  };
}

function claudeFacts(id: string): ModelFacts | null {
  if (!id.startsWith("claude-")) return null;
  const match = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/.exec(id);
  if (match === null) return { efforts: [], contextWindow: 200_000, images: true };
  const family = match[1] ?? "";
  const major = Number(match[2]);
  const minor = match[3] === undefined ? 0 : Number(match[3]);
  const current = family === "fable" || family === "mythos" || major >= 4;
  const million =
    family === "fable" ||
    family === "mythos" ||
    major >= 5 ||
    (family === "haiku" && major >= 5) ||
    ((family === "opus" || family === "sonnet") && major === 4 && minor >= 6);
  return {
    efforts: current ? [...CLAUDE_EFFORTS] : [],
    contextWindow: million ? 1_000_000 : 200_000,
    images: true,
  };
}

function openaiFacts(id: string): ModelFacts | null {
  if (id.startsWith("gpt-4o")) return { efforts: [], contextWindow: 128_000, images: true };
  if (id.startsWith("gpt-4.1")) return { efforts: [], contextWindow: 1_047_576, images: true };
  if (id.startsWith("gpt-5") || id.startsWith("gpt-6")) {
    return { efforts: [...REASONING_EFFORTS], contextWindow: null, images: true };
  }
  if (id === "o3" || id.startsWith("o3-") || id.startsWith("o4")) {
    return { efforts: [...REASONING_EFFORTS], contextWindow: 200_000, images: !id.startsWith("o3-mini") };
  }
  if (id.startsWith("o1")) return { efforts: [...REASONING_EFFORTS], contextWindow: 200_000, images: false };
  return null;
}
