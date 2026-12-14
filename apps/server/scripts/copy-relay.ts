import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "..", "..", "workers", "relay");
const target = join(here, "..", "dist", "relay");

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const entry of ["src", "wrangler.jsonc", "package.json"]) {
  await cp(join(source, entry), join(target, entry), { recursive: true });
}
console.log("server: copied the relay worker into dist/relay");