import { isPlainObject, type Params, type Result } from "@chaeyn/classify-protocol";
import { listBots } from "../bots/bots.js";
import { MethodError } from "../protocol/errors.js";
import type { Services } from "../protocol/dispatch.js";
import { CLASSIFY_AUTHOR } from "./git.js";
import type { VaultHost } from "./host.js";
import { linkBotMemory } from "./memory.js";
import { callVaultTool } from "./tools.js";
import type { Vault } from "./vault.js";
import { loadYaml } from "../lazy/yaml.js";

export function vaultHost(services: Services): VaultHost {
  if (services.vault === undefined) throw new MethodError("unavailable", "the notes vault is not open");
  return services.vault;
}

export async function vaultCall(services: Services, params: Params<"vault.call">): Promise<Result<"vault.call">> {
  await loadYaml();
  const vault = await vaultHost(services).current();
  const author = params.author ?? CLASSIFY_AUTHOR;
  const args = isPlainObject(params.arguments) ? params.arguments : {};
  const result = await callVaultTool(vault, params.tool, args, {
    author,
    bot: params.bot ?? null,
    canWrite: true,
    now: services.now,
    refusal: () => services.move.refusal(),
  });
  return { result };
}

export async function linkAllBotMemory(services: Pick<Services, "db" | "dataDir">, vault: Vault, only?: string): Promise<void> {
  const bots = listBots(services.db).bots.map((bot) => ({ id: bot.id, name: bot.name }));
  await linkBotMemory(vault, services.dataDir, bots, only);
}
