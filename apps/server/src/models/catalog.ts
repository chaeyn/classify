import type { ModelInfo, ModelPricing } from "@chaeyn/classify-protocol";

export type ModelMetadata = {
  readonly pricing?: ModelPricing | null;
  readonly tools?: boolean;
  readonly family?: string;
  readonly description?: string;
  readonly releasedAt?: string;
};

export type CatalogFacts = ModelMetadata & {
  readonly contextWindow?: number;
  readonly images?: boolean;
};

type ModelFacts = {
  readonly efforts: readonly string[];
  readonly contextWindow: number | null;
  readonly images: boolean;
  readonly metadata?: ModelMetadata;
};

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const REASONING_EFFORTS = ["low", "medium", "high"] as const;
const ISO_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DESCRIPTION_MAX = 500;
const FAMILY_MAX = 200;

const SHIPPED: Readonly<Record<string, readonly ModelInfo[]>> = {};

export function shippedModels(provider: string): readonly ModelInfo[] | null {
  return SHIPPED[provider] ?? null;
}

function modelFacts(id: string): ModelFacts | null {
  return deepseekFacts(id) ?? geminiFacts(id) ?? claudeFacts(id) ?? openaiFacts(id);
}

function deepseekFacts(id: string): ModelFacts | null {
  if (id === "deepseek/deepseek-v4.1-flash-eco")
    return {
      efforts: [],
      contextWindow: null,
      images: true,
      metadata: {
        pricing: { input: 0.28, output: 0.42 },
        tools: true,
        family: "deepseek",
        description: "DeepSeek V4.1 Flash Eco for fast, economical coding and chat.",
      },
    };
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
  readonly pricing?: ModelPricing | null;
  readonly tools?: boolean;
  readonly family?: string;
  readonly description?: string;
  readonly releasedAt?: string;
  readonly catalog?: CatalogFacts;
};

export function decorateModel(model: DecorateInput): ModelInfo {
  const facts = modelFacts(model.id);
  const catalog = model.catalog;
  const efforts = model.efforts.length > 0 ? [...model.efforts] : [...(facts?.efforts ?? [])];
  const contextWindow =
    model.contextWindow ??
    validPositiveInteger(catalog?.contextWindow) ??
    facts?.contextWindow ??
    null;
  const images = catalog?.images ?? facts?.images ?? model.images ?? false;
  const pricing = validPricing(model.pricing ?? catalog?.pricing ?? facts?.metadata?.pricing);
  const tools = validBoolean(model.tools ?? catalog?.tools ?? facts?.metadata?.tools);
  const family = validText(model.family ?? catalog?.family ?? facts?.metadata?.family, FAMILY_MAX);
  const description = validText(
    model.description ?? catalog?.description ?? facts?.metadata?.description,
    DESCRIPTION_MAX,
  );
  const releasedAt = validTimestamp(model.releasedAt ?? catalog?.releasedAt ?? facts?.metadata?.releasedAt);
  return {
    id: model.id,
    label: model.label,
    efforts,
    contextWindow,
    images,
    ...(pricing === undefined ? {} : { pricing }),
    ...(tools === undefined ? {} : { tools }),
    ...(family === undefined ? {} : { family }),
    ...(description === undefined ? {} : { description }),
    ...(releasedAt === undefined ? {} : { releasedAt }),
  };
}

function validPricing(value: unknown): ModelPricing | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const input = (value as Record<string, unknown>)["input"];
  const output = (value as Record<string, unknown>)["output"];
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) return undefined;
  if (typeof output !== "number" || !Number.isFinite(output) || output < 0) return undefined;
  return { input, output };
}

function validBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function validText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.length >= 1 && value.length <= max ? value : undefined;
}

function validTimestamp(value: unknown): string | undefined {
  return typeof value === "string" && ISO_TIMESTAMP.test(value) && Number.isFinite(Date.parse(value))
    ? value
    : undefined;
}

function validPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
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
