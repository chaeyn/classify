import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CARD, CARDS } from "./share-card.mjs";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "web");

for (const { page, file, title, ask, answers } of CARDS)
  test(`${page} links its own share card, at the size and with the title it has`, () => {
    const html = readFileSync(path.join(web, page), "utf8");
    const image = readFileSync(path.join(web, file));
    const [width, height] = [image.readUInt32BE(16), image.readUInt32BE(20)];
    assert.deepEqual([width, height], [CARD.width * CARD.scale, CARD.height * CARD.scale]);
    for (const tag of [
      `property="og:image" content="https://classify.chaeyn.com/${file}"`,
      `name="twitter:image" content="https://classify.chaeyn.com/${file}"`,
      `property="og:image:width" content="${width}"`,
      `property="og:image:height" content="${height}"`,
    ])
      assert.ok(html.includes(tag), tag);
    const heading = /<h1>([\s\S]*?)<\/h1>/.exec(html)[1].replace(/<[^>]+>/g, "");
    assert.equal(title.join(" "), heading.replace(/\s+/g, " ").trim());
    // The Korean font file only has the syllables the page uses.
    for (const syllable of [ask, ...answers].join("").match(/[가-힣]/g) ?? []) assert.ok(html.includes(syllable), syllable);
  });
