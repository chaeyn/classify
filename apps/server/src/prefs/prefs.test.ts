import type { DatabaseSync } from "node:sqlite";
import type { BotTeam } from "@chaeyn/classify-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase, eventsAfter } from "../db/database.js";
import { removeTempDirs, tempDatabaseFile } from "../db/temp-database.test-util.js";
import { MethodError } from "../protocol/errors.js";
import { renderEvent } from "../protocol/events.js";
import { readPrefs, setAppearance, setGroups, setHidden, setPins, setTeams } from "./prefs.js";

const NOW = "2026-01-02T03:04:05.000Z";
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  removeTempDirs();
});

function open(file = tempDatabaseFile()): DatabaseSync {
  const db = openDatabase(file);
  dbs.push(db);
  migrate(db);
  return db;
}

const group: BotTeam = {
  id: "research",
  name: "Research",
  coordinatorId: "main",
  memberIds: ["main", "scout"],
  sessionKey: "agent:main:group-research",
  createdAt: 1,
  updatedAt: 2,
};

function changes(db: DatabaseSync, work: () => void): unknown[] {
  const before = eventsAfter(db, 0).at(-1)?.seq ?? 0;
  work();
  return eventsAfter(db, before)
    .map((event) => renderEvent(db, event))
    .filter((frame) => frame !== null)
    .map((frame) => frame.data);
}

describe("client prefs", () => {
  it("starts empty", () => {
    expect(readPrefs(open())).toEqual({ pins: [], hidden: [], teams: [], groups: [], appearance: [] });
  });

  it("keeps the pin and hidden orders, groups, and appearance across a reopen", () => {
    const file = tempDatabaseFile();
    const db = open(file);
    expect(setPins(db, { pins: ["scout", "main"], key: "k1" }, NOW)).toEqual({ pins: ["scout", "main"] });
    expect(setHidden(db, { hidden: ["ops", "lab"], key: "k0" }, NOW)).toEqual({ hidden: ["ops", "lab"] });
    setTeams(db, { teams: [group, { ...group, id: "ops", name: "Ops" }], key: "k2" }, NOW);
    setAppearance(db, { bot: "main", key: "k3", avatarId: "star", colorSlot: 3, displayName: " Ada " }, NOW);
    setAppearance(db, { bot: "scout", key: "k4", colorSlot: 2 }, NOW);
    db.close();
    dbs.splice(0);
    expect(readPrefs(open(file))).toEqual({
      pins: ["scout", "main"],
      hidden: ["ops", "lab"],
      teams: [group, { ...group, id: "ops", name: "Ops" }],
      groups: [group, { ...group, id: "ops", name: "Ops" }],
      appearance: [
        { bot: "main", avatarId: "star", colorSlot: 3, displayName: "Ada" },
        { bot: "scout", colorSlot: 2 },
      ],
    });
  });

  it("stores an empty list as given and clears appearance only when asked", () => {
    const db = open();
    setPins(db, { pins: ["main"], key: "k1" }, NOW);
    setTeams(db, { teams: [group], key: "k2" }, NOW);
    setAppearance(db, { bot: "main", key: "k3", avatarId: "star" }, NOW);
    setAppearance(db, { bot: "scout", key: "k4", avatarId: "gem" }, NOW);
    setPins(db, { pins: [], key: "k5" }, NOW);
    setTeams(db, { teams: [], key: "k6" }, NOW);
    expect(setAppearance(db, { bot: "main", key: "k7" }, NOW)).toEqual({ bot: "main" });
    expect(readPrefs(db)).toEqual({ pins: [], hidden: [], teams: [], groups: [], appearance: [{ bot: "scout", avatarId: "gem" }] });
  });

  it("emits one event per change, none for a resend or an unchanged value", () => {
    const db = open();
    const seen: unknown[] = [];
    seen.push(...changes(db, () => setPins(db, { pins: ["main"], key: "k1" }, NOW)));
    seen.push(...changes(db, () => setPins(db, { pins: ["other"], key: "k1" }, NOW)));
    seen.push(...changes(db, () => setPins(db, { pins: ["main"], key: "k2" }, NOW)));
    seen.push(...changes(db, () => setHidden(db, { hidden: ["main"], key: "k3" }, NOW)));
    seen.push(...changes(db, () => setHidden(db, { hidden: ["main"], key: "k4" }, NOW)));
    seen.push(...changes(db, () => setHidden(db, { hidden: ["main"], key: "k5" }, NOW)));
    seen.push(...changes(db, () => setTeams(db, { teams: [group], key: "k6" }, NOW)));
    seen.push(...changes(db, () => setAppearance(db, { bot: "main", key: "k7", displayName: "Ada" }, NOW)));
    seen.push(...changes(db, () => setAppearance(db, { bot: "main", key: "k8" }, NOW)));
    expect(readPrefs(db).pins).toEqual([]);
    expect(readPrefs(db).hidden).toEqual(["main"]);
    expect(seen).toEqual([
      { change: "pins", pins: ["main"] },
      { change: "hidden", hidden: ["main"] },
      { change: "pins", pins: [] },
      { change: "groups", groups: [group], teams: [group] },
      { change: "appearance", bot: "main", displayName: "Ada" },
      { change: "appearance", bot: "main" },
    ]);
  });

  it("refuses duplicate ids, a team without its coordinator, and a blank name", () => {
    const db = open();
    const refused = (call: () => unknown) => {
      expect(call).toThrow(MethodError);
      try {
        call();
      } catch (error) {
        expect((error as MethodError).code).toBe("invalid_params");
      }
    };
    refused(() => setPins(db, { pins: ["main", "main"], key: "k1" }, NOW));
    refused(() => setHidden(db, { hidden: ["main", "main"], key: "k1b" }, NOW));
    refused(() => setTeams(db, { teams: [group, group], key: "k2" }, NOW));
    refused(() => setTeams(db, { teams: [{ ...group, memberIds: ["scout", "scout"] }], key: "k3" }, NOW));
    refused(() => setTeams(db, { teams: [{ ...group, memberIds: ["scout", "other"] }], key: "k4" }, NOW));
    refused(() => setTeams(db, { teams: [{ ...group, name: "  " }], key: "k5" }, NOW));
    refused(() => setAppearance(db, { bot: "main", key: "k6", displayName: "   " }, NOW));
    expect(readPrefs(db)).toEqual({ pins: [], hidden: [], teams: [], groups: [], appearance: [] });
  });

  it("keeps a group of up to eight bots", () => {
    const db = open();
    const memberIds = ["main", "b1", "b2", "b3", "b4", "b5", "b6", "b7"];
    setTeams(db, { teams: [{ ...group, memberIds }], key: "k1" }, NOW);
    expect(readPrefs(db).groups[0]?.memberIds).toEqual(memberIds);
    expect(() =>
      setTeams(db, { teams: [{ ...group, memberIds: [...memberIds, "b8"] }], key: "k2" }, NOW),
    ).toThrow(MethodError);
  });

  it("keeps pinned and hidden exclusive in both directions", () => {
    const db = open();
    setPins(db, { pins: ["main", "scout"], key: "k1" }, NOW);
    const toHidden = changes(db, () => setHidden(db, { hidden: ["scout", "ops"], key: "k2" }, NOW));
    expect(readPrefs(db).pins).toEqual(["main"]);
    expect(readPrefs(db).hidden).toEqual(["scout", "ops"]);
    expect(toHidden).toEqual([
      { change: "hidden", hidden: ["scout", "ops"] },
      { change: "pins", pins: ["main"] },
    ]);
    const toPins = changes(db, () => setPins(db, { pins: ["main", "scout"], key: "k3" }, NOW));
    expect(readPrefs(db).pins).toEqual(["main", "scout"]);
    expect(readPrefs(db).hidden).toEqual(["ops"]);
    expect(toPins).toEqual([
      { change: "pins", pins: ["main", "scout"] },
      { change: "hidden", hidden: ["ops"] },
    ]);
  });

  it("keeps the old groups method working as an alias for teams", () => {
    const db = open();
    expect(setGroups(db, { groups: [group], key: "k9" }, NOW)).toEqual({ groups: [group] });
    expect(readPrefs(db).teams).toEqual([group]);
    expect(readPrefs(db).groups).toEqual([group]);
  });
});
