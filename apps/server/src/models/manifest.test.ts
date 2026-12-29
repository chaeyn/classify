import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bundledManifest,
  canonicalModelId,
  currentManifest,
  displayName,
  parseModelManifest,
  refreshManifest,
  resetManifestForTests,
  resolveAccountModels,
  sameModelId,
  type AccountModel,
  type ManifestFetch,
  type ModelManifest,
} from "./manifest.js";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const RELEASE_NOW = new Date("2026-12-22T12:00:00.000Z");
const dirs: string[] = [];

afterEach(() => {
  resetManifestForTests();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-manifest-"));
  dirs.push(dir);
  return dir;
}

function row(
  id: string,
  label: string | null = null,
  efforts: readonly string[] = [],
): AccountModel {
  return { id, label, efforts, contextWindow: null };
}

function extraManifest(base: ModelManifest, updatedAt: string): ModelManifest {
  const claude = base.providers["claude"] ?? [];
  return {
    ...base,
    updatedAt,
    currentModels: {
      ...base.currentModels,
      claude: [...(base.currentModels["claude"] ?? []), "claude-extra-9-9"],
    },
    providers: {
      ...base.providers,
      claude: [
        ...claude,
        {
          slug: "claude-extra-9-9",
          name: "Claude Extra 9.9",
          aliases: ["extra"],
          status: "current",
          releasedAt: "2026-11-25T00:00:00.000Z",
        },
      ],
    },
  };
}

function fetchOf(
  body: unknown,
  status = 200,
): { fetch: ManifestFetch; calls: number } {
  const state = { calls: 0 };
  const fetch: ManifestFetch = () => {
    state.calls += 1;
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return Promise.resolve(new Response(text, { status }));
  };
  return {
    fetch,
    get calls() {
      return state.calls;
    },
  };
}

describe("canonical model ids", () => {
  it("map manifest aliases and gateway source ids to the catalog slug and keep unknown ids", () => {
    expect(canonicalModelId("sonnet")).toBe("claude-sonnet-5-6");
    expect(canonicalModelId("claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
    expect(canonicalModelId("claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(canonicalModelId("anthropic/claude-opus-5-6")).toBe("claude-opus-5-6");
    expect(canonicalModelId("anthropic/claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(canonicalModelId("custom-model")).toBe("custom-model");
  });

  it("catalogs Claude Opus 5.6 and Sonnet 5.6 as current and marks 5.5 legacy", () => {
    const claude = bundledManifest().providers["claude"] ?? [];
    expect(bundledManifest().currentModels["claude"]).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-haiku-5-5",
    ]);
    expect(claude.find((model) => model.slug === "claude-opus-5-6")).toEqual({
      slug: "claude-opus-5-6",
      name: "Claude Opus 5.6",
      aliases: ["opus", "opus-5.6", "claude-opus-5.6"],
      status: "current",
      releasedAt: "2026-12-21T00:00:00.000Z",
      pricing: { input: 15, output: 75 },
      tools: true,
      family: "claude",
      description: "Claude Opus 5.6 for complex reasoning, coding, and agentic work.",
      contextWindow: 1_000_000,
      images: true,
    });
    expect(claude.find((model) => model.slug === "claude-sonnet-5-6")).toEqual({
      slug: "claude-sonnet-5-6",
      name: "Claude Sonnet 5.6",
      aliases: ["sonnet", "sonnet-5.6", "claude-sonnet-5.6"],
      status: "current",
      releasedAt: "2026-12-21T00:00:00.000Z",
      pricing: { input: 3, output: 15 },
      tools: true,
      family: "claude",
      description: "Claude Sonnet 5.6 for fast everyday coding and analysis.",
      contextWindow: 1_000_000,
      images: true,
    });
    expect(claude.find((model) => model.slug === "claude-opus-5-5")?.status).toBe("legacy");
    expect(claude.find((model) => model.slug === "claude-sonnet-5-5")?.status).toBe("legacy");
  });

  it("treat only ids of the same catalog model as the same model", () => {
    expect(sameModelId("claude-sonnet-5-6", "sonnet")).toBe(true);
    expect(sameModelId("sonnet", "opus")).toBe(false);
    expect(sameModelId("custom-model", "custom-model")).toBe(true);
    expect(sameModelId("custom-model", "other-model")).toBe(false);
  });
});

describe("resolveAccountModels", () => {
  const manifest = bundledManifest();

  it("collapses a dated id and its alias into one current entry", () => {
    const resolved = resolveAccountModels(
      "anthropic",
      [
        row("opus", "Opus", ["low"]),
        row("claude-opus-5-6-20261221", null, ["high"]),
      ],
      manifest,
      NOW,
    );
    expect(resolved).toEqual([
      {
        id: "claude-opus-5-6",
        sourceIds: ["opus", "claude-opus-5-6-20261221"],
        label: "Opus",
        efforts: ["low", "high"],
        contextWindow: 1_000_000,
        name: "Claude Opus 5.6",
        status: "current",
        isNew: false,
        releasedAt: "2026-12-21T00:00:00.000Z",
        pricing: { input: 15, output: 75 },
        tools: true,
        family: "claude",
        description: "Claude Opus 5.6 for complex reasoning, coding, and agentic work.",
        images: true,
      },
    ]);
  });

  it("lists Claude Opus 5.6 and Sonnet 5.6 in catalog order and marks them new", () => {
    const resolved = resolveAccountModels(
      "claude",
      [row("fable"), row("opus"), row("sonnet"), row("haiku")],
      manifest,
      RELEASE_NOW,
    );
    expect(resolved.map((model) => [model.id, model.name, model.status])).toEqual([
      ["claude-fable-5-2", "Claude Fable 5.2", "current"],
      ["claude-opus-5-6", "Claude Opus 5.6", "current"],
      ["claude-sonnet-5-6", "Claude Sonnet 5.6", "current"],
      ["claude-haiku-5-5", "Claude Haiku 5.5", "current"],
    ]);
    expect(resolved.find((model) => model.id === "claude-opus-5-6")?.isNew).toBe(true);
    expect(resolved.find((model) => model.id === "claude-sonnet-5-6")?.isNew).toBe(true);
    expect(resolved.find((model) => model.id === "claude-fable-5-2")?.isNew).toBe(false);
  });

  it("names an unknown id and marks an older release of that line as legacy", () => {
    expect(displayName("claude-foo-6-1")).toBe("Claude Foo 6.1");
    expect(displayName("o1")).toBe("O1");
    const alone = resolveAccountModels(
      "anthropic",
      [row("claude-foo-6-1")],
      manifest,
      NOW,
    );
    expect(alone[0]).toMatchObject({
      name: "Claude Foo 6.1",
      status: "current",
      isNew: true,
      id: "claude-foo-6-1",
    });
    const pair = resolveAccountModels(
      "anthropic",
      [row("claude-foo-6-1"), row("claude-foo-6-2")],
      manifest,
      NOW,
    );
    expect(pair.map((model) => [model.id, model.name, model.status])).toEqual([
      ["claude-foo-6-2", "Claude Foo 6.2", "current"],
      ["claude-foo-6-1", "Claude Foo 6.1", "legacy"],
    ]);
  });

  it("groups legacy models by family with the newest first", () => {
    const resolved = resolveAccountModels(
      "claude",
      [
        row("claude-opus-4-5"),
        row("claude-sonnet-4-5"),
        row("claude-opus-4-6"),
        row("claude-haiku-4-5"),
      ],
      manifest,
      NOW,
    );
    expect(
      resolved
        .filter((model) => model.status === "legacy")
        .map((model) => model.id),
    ).toEqual([
      "claude-haiku-4-5",
      "claude-opus-4-6",
      "claude-opus-4-5",
      "claude-sonnet-4-5",
    ]);
  });

  it("keeps dotted ids the catalog does not know, in the order they were given", () => {
    const resolved = resolveAccountModels(
      "openai",
      [row("gpt-9.2-sol"), row("gpt-9.1-sol")],
      manifest,
      NOW,
    );
    expect(resolved.map((model) => [model.id, model.status])).toEqual([
      ["gpt-9.2-sol", "current"],
      ["gpt-9.1-sol", "current"],
    ]);
  });

  it("keeps version dots in a readable name for a model the catalog does not know", () => {
    expect(displayName("acme-v4.1-pro")).toBe("Acme V4.1 Pro");
    const resolved = resolveAccountModels(
      "openai-compatible",
      [row("acme-v4.1-pro")],
      manifest,
      NOW,
    );
    expect(resolved[0]).toMatchObject({
      id: "acme-v4.1-pro",
      name: "Acme V4.1 Pro",
      status: "current",
      isNew: true,
    });
  });

  it("lists current Claude models first and folds aliases", () => {
    const resolved = resolveAccountModels(
      "claude",
      [
        row("fable"),
        row("opus"),
        row("sonnet"),
        row("haiku"),
        row("claude-haiku-4-5-20251001"),
        row("claude-opus-4-6"),
        row("claude-opus-5-5"),
      ],
      manifest,
      NOW,
    );
    expect(resolved.map((model) => model.name)).toEqual([
      "Claude Fable 5.2",
      "Claude Opus 5.6",
      "Claude Sonnet 5.6",
      "Claude Haiku 5.5",
      "Claude Haiku 4.5",
      "Claude Opus 5.5",
      "Claude Opus 4.6",
    ]);
    expect(new Set(resolved.map((model) => model.id)).size).toBe(
      resolved.length,
    );
    expect(
      resolved.find((model) => model.id === "claude-fable-5-2")?.isNew,
    ).toBe(true);
    expect(
      resolved.find((model) => model.id === "claude-sonnet-5-6")?.isNew,
    ).toBe(false);
    expect(
      resolved.find((model) => model.id === "claude-haiku-4-5")?.status,
    ).toBe("legacy");
  });

  it("does not offer a manifest current model the provider did not report", () => {
    const sample: ModelManifest = {
      version: 1,
      updatedAt: "2026-11-25T00:00:00.000Z",
      currentModels: {
        claude: ["claude-opus-5-5", "claude-sonnet-5-5"],
      },
      providers: {
        claude: [
          {
            slug: "claude-opus-5-5",
            name: "Claude Opus 5.5",
            aliases: ["opus"],
            status: "current",
          },
          {
            slug: "claude-sonnet-5-5",
            name: "Claude Sonnet 5.5",
            aliases: ["sonnet"],
            status: "current",
          },
        ],
      },
    };
    const resolved = resolveAccountModels(
      "claude",
      [row("claude-fable-5-2")],
      sample,
      NOW,
    );
    expect(resolved.map((model) => model.id)).toEqual(["claude-fable-5-2"]);
    expect(resolved[0]).toMatchObject({
      name: "Claude Fable 5.2",
      status: "current",
      isNew: true,
      sourceIds: ["claude-fable-5-2"],
    });
    expect(
      resolveAccountModels("claude", [row("opus")], sample, NOW).map(
        (model) => [model.id, model.name],
      ),
    ).toEqual([["claude-opus-5-5", "Claude Opus 5.5"]]);
    expect(
      resolveAccountModels("claude", [], sample, NOW),
    ).toEqual([]);
  });

  it("offers the manifest current models a subscription account omits", () => {
    const sample: ModelManifest = {
      version: 1,
      updatedAt: "2026-11-25T00:00:00.000Z",
      currentModels: {
        claude: ["claude-opus-5-5", "claude-sonnet-5-5"],
      },
      providers: {
        claude: [
          {
            slug: "claude-opus-5-5",
            name: "Claude Opus 5.5",
            aliases: ["opus"],
            status: "current",
          },
          {
            slug: "claude-sonnet-5-5",
            name: "Claude Sonnet 5.5",
            aliases: ["sonnet"],
            status: "current",
          },
        ],
      },
    };
    const resolved = resolveAccountModels(
      "claude",
      [row("claude-fable-5-2")],
      sample,
      NOW,
      { subscription: true },
    );
    expect(resolved.map((model) => [model.id, model.name, model.status])).toEqual([
      ["claude-opus-5-5", "Claude Opus 5.5", "current"],
      ["claude-sonnet-5-5", "Claude Sonnet 5.5", "current"],
      ["claude-fable-5-2", "Claude Fable 5.2", "current"],
    ]);
    expect(resolved.find((model) => model.id === "claude-fable-5-2")?.isNew).toBe(true);
    expect(resolved.find((model) => model.id === "claude-opus-5-5")?.isNew).toBe(false);
    expect(resolveAccountModels("claude", [], sample, NOW, { subscription: true })).toEqual([]);
  });

  it("does not invent manifest models for a gateway account", () => {
    const sample: ModelManifest = {
      version: 1,
      updatedAt: "2026-11-25T00:00:00.000Z",
      currentModels: { claude: ["claude-opus-5-5"] },
      providers: {
        claude: [
          {
            slug: "claude-opus-5-5",
            name: "Claude Opus 5.5",
            aliases: ["opus"],
            status: "current",
          },
        ],
      },
    };
    const resolved = resolveAccountModels(
      "anthropic",
      [row("deepseek/deepseek-v4.1-flash-eco", "DeepSeek V4.1 Flash Eco")],
      sample,
      NOW,
      { gateway: true },
    );
    expect(resolved.map((model) => model.id)).toEqual([
      "deepseek/deepseek-v4.1-flash-eco",
    ]);
  });

  it("names a gateway Claude model with versions and the Claude group name", () => {
    expect(displayName("anthropic/claude-fable-5-1")).toBe(
      "Claude Fable 5.1",
    );
    expect(displayName("anthropic/claude-opus-4-8")).toBe(
      "Claude Opus 4.8",
    );
    const resolved = resolveAccountModels(
      "anthropic",
      [row("anthropic/claude-fable-5-1")],
      manifest,
      NOW,
      { gateway: true },
    );
    expect(resolved[0]).toMatchObject({
      id: "claude-fable-5-1",
      sourceIds: ["anthropic/claude-fable-5-1"],
      name: "Claude Fable 5.1",
      status: "legacy",
    });
  });

  it("resolves Codex, Grok, Cursor, and Antigravity aliases inside their catalogs", () => {
    expect(
      resolveAccountModels("openai", [row("gpt-5")], manifest, NOW)[0],
    ).toMatchObject({
      id: "gpt-5",
      name: "GPT-5",
      status: "legacy",
    });
    expect(
      resolveAccountModels("xai", [row("grok")], manifest, NOW)[0],
    ).toMatchObject({
      id: "grok-4",
      name: "Grok 4",
      status: "current",
    });
    expect(
      resolveAccountModels("cursor", [row("composer")], manifest, NOW)[0],
    ).toMatchObject({
      id: "composer-1-5",
      name: "Composer 1.5",
      status: "current",
    });
    expect(
      resolveAccountModels(
        "antigravity",
        [row("gemini-2.5-pro")],
        manifest,
        NOW,
      ).find((model) => model.id === "gemini-2-5-pro"),
    ).toMatchObject({
      id: "gemini-2-5-pro",
      name: "Gemini 2.5 Pro",
      status: "legacy",
    });
    expect(
      resolveAccountModels("openai", [row("opus")], manifest, NOW)[0],
    ).toMatchObject({
      id: "opus",
      name: "Opus",
      status: "current",
    });
  });

  it("matches a gateway id without its creator prefix and keeps the gateway id for turns", () => {
    const resolved = resolveAccountModels(
      "anthropic",
      [row("anthropic/claude-opus-5-6", "Gateway Opus")],
      manifest,
      RELEASE_NOW,
      { gateway: true },
    );
    expect(resolved).toEqual([
      {
        id: "claude-opus-5-6",
        sourceIds: ["anthropic/claude-opus-5-6"],
        label: "Gateway Opus",
        efforts: [],
        contextWindow: 1_000_000,
        name: "Claude Opus 5.6",
        status: "current",
        isNew: true,
        releasedAt: "2026-12-21T00:00:00.000Z",
        pricing: { input: 15, output: 75 },
        tools: true,
        family: "claude",
        description: "Claude Opus 5.6 for complex reasoning, coding, and agentic work.",
        images: true,
      },
    ]);
    expect(
      resolveAccountModels(
        "anthropic",
        [row("anthropic/claude-opus-4-6")],
        manifest,
        NOW,
        { gateway: true },
      )[0],
    ).toMatchObject({
      id: "claude-opus-4-6",
      name: "Claude Opus 4.6",
      status: "legacy",
    });
  });

  it("uses the gateway's own name for a model the manifest does not know", () => {
    const resolved = resolveAccountModels(
      "anthropic",
      [row("deepseek/deepseek-v4.1-flash-eco", "DeepSeek V4.1 Flash Eco")],
      manifest,
      NOW,
    );
    expect(resolved[0]).toMatchObject({
      id: "deepseek/deepseek-v4.1-flash-eco",
      sourceIds: ["deepseek/deepseek-v4.1-flash-eco"],
      label: "DeepSeek V4.1 Flash Eco",
      name: "DeepSeek V4.1 Flash Eco",
      isNew: true,
    });
  });

  it("tidies a gateway id with a known creator brand and dotted versions", () => {
    expect(displayName("deepseek/deepseek-v4.1-flash-eco")).toBe(
      "DeepSeek V4.1 Flash Eco",
    );
    expect(displayName("z-ai/glm-5.2")).toBe("Z.ai GLM 5.2");
    expect(displayName("moonshotai/kimi-k2.5")).toBe(
      "Moonshot AI Kimi K2.5",
    );
    expect(displayName("amazon/ergo-1.0-ultrafast")).toBe(
      "Amazon Ergo 1.0 Ultrafast",
    );
    const resolved = resolveAccountModels(
      "anthropic",
      [row("z-ai/glm-5.2")],
      manifest,
      NOW,
    );
    expect(resolved[0]).toMatchObject({
      id: "z-ai/glm-5.2",
      sourceIds: ["z-ai/glm-5.2"],
      name: "Z.ai GLM 5.2",
      status: "current",
      isNew: true,
    });
  });

  it("treats a release that is exactly seven days old as not new", () => {
    const sample: ModelManifest = {
      version: 1,
      updatedAt: "2026-11-25T00:00:00.000Z",
      currentModels: { claude: ["claude-test-1-0"] },
      providers: {
        claude: [
          {
            slug: "claude-test-1-0",
            name: "Claude Test 1.0",
            aliases: [],
            status: "current",
            releasedAt: "2026-11-18T12:00:00.000Z",
          },
        ],
      },
    };
    expect(
      resolveAccountModels(
        "anthropic",
        [row("claude-test-1-0")],
        sample,
        NOW,
      )[0]?.isNew,
    ).toBe(false);
  });

  it("rejects a manifest whose aliases point at two slugs", () => {
    expect(
      parseModelManifest({
        version: 1,
        updatedAt: "2026-11-25T00:00:00.000Z",
        currentModels: {},
        providers: {
          claude: [
            {
              slug: "claude-a-1",
              name: "A",
              aliases: ["same"],
              status: "current",
            },
            {
              slug: "claude-b-1",
              name: "B",
              aliases: ["same"],
              status: "current",
            },
          ],
        },
      }),
    ).toBeNull();
    expect(bundledManifest().currentModels["claude"]?.[0]).toBe(
      "claude-fable-5-2",
    );
  });
});

describe("model metadata", () => {
  const base = {
    version: 1,
    updatedAt: "2026-11-25T00:00:00.000Z",
    currentModels: {},
  };
  const model = {
    slug: "claude-test-1-0",
    name: "Claude Test 1.0",
    aliases: [],
    status: "current",
  };

  it("parses optional model facts and keeps manifests without them", () => {
    const parsed = parseModelManifest({
      ...base,
      providers: {
        claude: [
          {
            ...model,
            pricing: { input: 3, output: 15 },
            tools: true,
            family: "claude",
            description: "A test model.",
            contextWindow: 1_000_000,
            images: true,
          },
        ],
      },
    });
    expect(parsed?.providers["claude"]?.[0]).toEqual({
      ...model,
      pricing: { input: 3, output: 15 },
      tools: true,
      family: "claude",
      description: "A test model.",
      contextWindow: 1_000_000,
      images: true,
    });
    const plain = parseModelManifest({
      ...base,
      providers: { claude: [model] },
    });
    expect(plain?.providers["claude"]?.[0]).toEqual(model);
    for (const key of ["pricing", "tools", "family", "description", "contextWindow", "images"]) {
      expect(plain?.providers["claude"]?.[0]).not.toHaveProperty(key);
    }
  });

  it("ignores malformed optional facts without discarding the model", () => {
    const parsed = parseModelManifest({
      ...base,
      providers: {
        claude: [
          {
            ...model,
            pricing: { input: -1, output: 5 },
            tools: "yes",
            family: "",
            description: "x".repeat(501),
            contextWindow: 0,
            images: "yes",
          },
          {
            ...model,
            slug: "claude-test-2-0",
            pricing: { input: "3", output: 15 },
            family: "claude",
            contextWindow: 1.5,
          },
          {
            ...model,
            slug: "claude-test-3-0",
            pricing: null,
            releasedAt: "yesterday",
          },
        ],
      },
    });
    expect(parsed).not.toBeNull();
    const first = parsed?.providers["claude"]?.[0];
    expect(first).toEqual(model);
    for (const key of ["pricing", "tools", "family", "description", "contextWindow", "images"]) {
      expect(first).not.toHaveProperty(key);
    }
    expect(parsed?.providers["claude"]?.[1]).toEqual({
      ...model,
      slug: "claude-test-2-0",
      family: "claude",
    });
    expect(parsed?.providers["claude"]?.[2]).toEqual({
      ...model,
      slug: "claude-test-3-0",
    });
    expect(parsed?.providers["claude"]?.[2]).not.toHaveProperty("releasedAt");
    expect(parsed?.providers["claude"]).toHaveLength(3);
  });

  it("resolves catalog facts and keeps unknown model ids unknown", () => {
    const manifest = bundledManifest();
    const claude = resolveAccountModels("claude", [row("claude-opus-5-6")], manifest, NOW)[0];
    expect(claude).toMatchObject({
      family: "claude",
      tools: true,
      pricing: { input: 15, output: 75 },
      description: "Claude Opus 5.6 for complex reasoning, coding, and agentic work.",
      contextWindow: 1_000_000,
      images: true,
      releasedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(resolveAccountModels("antigravity", [row("gemini-4-neon")], manifest, NOW)[0]).toMatchObject({
      family: "gemini",
      tools: true,
      pricing: { input: 3, output: 15 },
      contextWindow: 1_000_000,
      images: true,
    });
    expect(resolveAccountModels("openai", [row("gpt-6-2-sol")], manifest, NOW)[0]).toMatchObject({
      family: "gpt",
      tools: true,
      pricing: { input: 4, output: 20 },
      contextWindow: 400_000,
      images: true,
    });
    const unknown = resolveAccountModels("claude", [row("claude-synthetic-6-0")], manifest, NOW)[0];
    for (const key of ["pricing", "tools", "family", "description", "releasedAt", "images"]) {
      expect(unknown, key).not.toHaveProperty(key);
    }
  });

  it("lets a provider context window override a catalog fact", () => {
    const resolved = resolveAccountModels(
      "anthropic",
      [{ id: "claude-opus-5-6", label: null, efforts: [], contextWindow: 64_000 }],
      bundledManifest(),
      NOW,
    )[0];
    expect(resolved).toMatchObject({
      id: "claude-opus-5-6",
      contextWindow: 64_000,
      pricing: { input: 15, output: 75 },
    });
  });
});

describe("refreshManifest", () => {
  it("fetches, caches, and falls back when the network fails", async () => {
    const dir = tempDir();
    const remote = extraManifest(bundledManifest(), "2026-12-23T00:00:00.000Z");
    const ok = fetchOf(remote);
    const first = await refreshManifest({
      dataDir: dir,
      fetch: ok.fetch,
      now: NOW,
    });
    expect(first.source).toBe("remote");
    expect(
      currentManifest().providers["claude"]?.some(
        (model) => model.slug === "claude-extra-9-9",
      ),
    ).toBe(true);
    expect(
      resolveAccountModels(
        "anthropic",
        [row("extra")],
        currentManifest(),
        NOW,
      )[0]?.name,
    ).toBe("Claude Extra 9.9");

    const skipped = fetchOf(remote);
    const second = await refreshManifest({
      dataDir: dir,
      fetch: skipped.fetch,
      now: new Date(NOW.getTime() + 30 * 60 * 1000),
    });
    expect(second.source).toBe("cache");
    expect(skipped.calls).toBe(0);

    resetManifestForTests();
    const offline = fetchOf("nope", 500);
    const bundled = await refreshManifest({
      dataDir: tempDir(),
      fetch: offline.fetch,
      now: NOW,
    });
    expect(bundled.source).toBe("bundle");
    expect(
      resolveAccountModels(
        "anthropic",
        [row("opus")],
        currentManifest(),
        NOW,
      )[0]?.id,
    ).toBe("claude-opus-5-6");

    resetManifestForTests();
    const cachedDir = tempDir();
    await refreshManifest({
      dataDir: cachedDir,
      fetch: fetchOf(remote).fetch,
      now: NOW,
    });
    const failed = fetchOf("{}", 500);
    const kept = await refreshManifest({
      dataDir: cachedDir,
      fetch: failed.fetch,
      now: new Date(NOW.getTime() + 61 * 60 * 1000),
    });
    expect(kept.source).toBe("cache");
    expect(failed.calls).toBe(1);
    expect(
      resolveAccountModels(
        "anthropic",
        [row("extra")],
        currentManifest(),
        NOW,
      )[0]?.name,
    ).toBe("Claude Extra 9.9");

    const invalid = fetchOf("not-json");
    const still = await refreshManifest({
      dataDir: cachedDir,
      fetch: invalid.fetch,
      now: new Date(NOW.getTime() + 122 * 60 * 1000),
    });
    expect(still.source).toBe("cache");
    expect(
      currentManifest().providers["claude"]?.some(
        (model) => model.slug === "claude-extra-9-9",
      ),
    ).toBe(true);

    resetManifestForTests();
    const older = extraManifest(bundledManifest(), "2020-01-01T00:00:00.000Z");
    const aged = await refreshManifest({
      dataDir: tempDir(),
      fetch: fetchOf(older).fetch,
      now: NOW,
    });
    expect(aged.source).toBe("bundle");
    expect(
      resolveAccountModels(
        "anthropic",
        [row("extra")],
        currentManifest(),
        NOW,
      )[0]?.name,
    ).not.toBe("Claude Extra 9.9");
    expect(
      resolveAccountModels(
        "anthropic",
        [row("opus")],
        currentManifest(),
        NOW,
      )[0]?.id,
    ).toBe("claude-opus-5-6");
  });
});
