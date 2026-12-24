import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENGINE_GUARD_ENV, clearNpmPrefixCache, engineGuardActive, notInstalledText, resolveEngine, settleEngineLookups, withBinDir } from "./resolve.js";
import { ENGINES } from "./worker.js";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function box(): Promise<{ readonly home: string; readonly prefix: string; readonly first: string; readonly second: string }> {
  const root = await mkdtemp(join(tmpdir(), "classify-resolve-"));
  dirs.push(root);
  const home = join(root, "home");
  const prefix = join(root, "npm-prefix");
  const first = join(root, "first");
  const second = join(root, "second");
  for (const dir of [home, prefix, first, second]) await mkdir(dir, { recursive: true });
  return { home, prefix, first, second };
}

async function dummy(dir: string, name: string, mode = 0o755): Promise<string> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, "#!/bin/sh\nexit 0\n");
  await chmod(path, mode);
  return path;
}

describe("the engine guard of a test run", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is on for the server's tests", () => {
    expect(engineGuardActive()).toBe(true);
    expect(engineGuardActive({ [ENGINE_GUARD_ENV]: "1" })).toBe(false);
    expect(engineGuardActive({ [ENGINE_GUARD_ENV]: "0", VITEST: "true" })).toBe(false);
  });

  it("finds an engine by name only in a temporary folder, and still lists the other folders", async () => {
    const { home, first } = await box();
    const outside = await mkdtemp(join(process.cwd(), ".engine-guard-"));
    dirs.push(outside);
    await dummy(outside, "claude");
    const env = { HOME: home, PATH: `${outside}:${first}`, npm_config_prefix: join(home, "npm") };

    const hidden = await resolveEngine(ENGINES.claude, env);
    expect(hidden.found).toBe(false);
    expect(hidden.checked[0]).toBe(join(outside, "claude"));

    const inTemp = await dummy(first, "claude");
    expect(await resolveEngine(ENGINES.claude, env)).toMatchObject({ found: true, path: inTemp });

    vi.stubEnv(ENGINE_GUARD_ENV, "0");
    expect(await resolveEngine(ENGINES.claude, env)).toMatchObject({ found: true, path: join(outside, "claude") });
  });

  it("takes a command given as a path wherever it is", async () => {
    const outside = await mkdtemp(join(process.cwd(), ".engine-guard-"));
    dirs.push(outside);
    const path = await dummy(outside, "claude");
    expect(await resolveEngine({ label: "Test CLI", bin: path }, {})).toEqual({ found: true, path, checked: [path] });
  });
});

describe("resolveEngine", () => {
  it("checks PATH, then ~/.local/bin and the common folders, then the npm prefix, then the engine's own folders", async () => {
    const { home, prefix, first, second } = await box();
    const env = { HOME: home, PATH: `${first}:relative/bin:${second}:${first}`, npm_config_prefix: prefix };
    const missing = await resolveEngine(ENGINES.claude, env);
    expect(missing).toEqual({
      found: false,
      checked: [
        join(first, "claude"),
        join(second, "claude"),
        join(home, ".local", "bin", "claude"),
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
        join(home, ".npm-global", "bin", "claude"),
        join(prefix, "bin", "claude"),
        join(home, ".claude", "local", "claude"),
      ],
    });

    const own = await dummy(join(home, ".claude", "local"), "claude");
    expect(await resolveEngine(ENGINES.claude, env)).toMatchObject({ found: true, path: own });
    const npm = await dummy(join(prefix, "bin"), "claude");
    expect(await resolveEngine(ENGINES.claude, env)).toMatchObject({ found: true, path: npm });
    const local = await dummy(join(home, ".local", "bin"), "claude");
    expect(await resolveEngine(ENGINES.claude, env)).toMatchObject({ found: true, path: local });
    const onPath = await dummy(second, "claude");
    expect(await resolveEngine(ENGINES.claude, env)).toMatchObject({ found: true, path: onPath });
  });

  it("finds GitHub Copilot in its own install folder last", async () => {
    const { home, prefix, first } = await box();
    const env = { HOME: home, PATH: first, npm_config_prefix: prefix };
    const missing = await resolveEngine(ENGINES.copilot, env);
    expect(missing.checked.at(-1)).toBe(join(home, ".local", "share", "gh", "copilot", "copilot"));
    expect(missing.found).toBe(false);
    const own = await dummy(join(home, ".local", "share", "gh", "copilot"), "copilot");
    expect(await resolveEngine(ENGINES.copilot, env)).toMatchObject({ found: true, path: own });
  });

  it("looks for Auggie in PATH, the common folders and the npm prefix, and names every one when it is missing", async () => {
    const { home, prefix, first } = await box();
    const env = { HOME: home, PATH: first, npm_config_prefix: prefix };
    const missing = await resolveEngine(ENGINES.auggie, env);
    const checked = [
      join(first, "auggie"),
      join(home, ".local", "bin", "auggie"),
      "/opt/homebrew/bin/auggie",
      "/usr/local/bin/auggie",
      join(home, ".npm-global", "bin", "auggie"),
      join(prefix, "bin", "auggie"),
    ];
    expect(missing).toEqual({ found: false, checked });
    expect(notInstalledText(ENGINES.auggie, missing.checked)).toBe(`Auggie is not installed on this device. Checked: ${checked.join(", ")}`);
    const npm = await dummy(join(prefix, "bin"), "auggie");
    expect(await resolveEngine(ENGINES.auggie, env)).toMatchObject({ found: true, path: npm });
  });

  it("checks every folder for Kiro and names each one when it is missing", async () => {
    const { home, prefix, first } = await box();
    const env = { HOME: home, PATH: first, npm_config_prefix: prefix };
    const checked = [
      join(first, "kiro-cli"),
      join(home, ".local", "bin", "kiro-cli"),
      "/opt/homebrew/bin/kiro-cli",
      "/usr/local/bin/kiro-cli",
      join(home, ".npm-global", "bin", "kiro-cli"),
      join(prefix, "bin", "kiro-cli"),
      "/Applications/Kiro CLI.app/Contents/MacOS/kiro-cli",
    ];
    expect(await resolveEngine(ENGINES.kiro, env)).toEqual({ found: false, checked });
    expect(notInstalledText(ENGINES.kiro, checked)).toBe(`Kiro is not installed on this device. Checked: ${checked.join(", ")}`);
    const local = await dummy(join(home, ".local", "bin"), "kiro-cli");
    expect(await resolveEngine(ENGINES.kiro, env)).toMatchObject({ found: true, path: local });
  });

  it("checks every folder for Grok Build, its installer's ~/.grok/bin last, and names each one when it is missing", async () => {
    const { home, prefix, first } = await box();
    const env = { HOME: home, PATH: first, npm_config_prefix: prefix };
    const checked = [
      join(first, "grok"),
      join(home, ".local", "bin", "grok"),
      "/opt/homebrew/bin/grok",
      "/usr/local/bin/grok",
      join(home, ".npm-global", "bin", "grok"),
      join(prefix, "bin", "grok"),
      join(home, ".grok", "bin", "grok"),
    ];
    expect(await resolveEngine(ENGINES.grok, env)).toEqual({ found: false, checked });
    expect(notInstalledText(ENGINES.grok, checked)).toBe(`Grok Build is not installed on this device. Checked: ${checked.join(", ")}`);
    const own = await dummy(join(home, ".grok", "bin"), "grok");
    expect(await resolveEngine(ENGINES.grok, env)).toMatchObject({ found: true, path: own });
  });

  it("looks for Antigravity as agy in the common folders only, and names each one when it is missing", async () => {
    const { home, prefix, first } = await box();
    const env = { HOME: home, PATH: first, npm_config_prefix: prefix };
    const checked = [
      join(first, "agy"),
      join(home, ".local", "bin", "agy"),
      "/opt/homebrew/bin/agy",
      "/usr/local/bin/agy",
      join(home, ".npm-global", "bin", "agy"),
      join(prefix, "bin", "agy"),
    ];
    expect(await resolveEngine(ENGINES.antigravity, env)).toEqual({ found: false, checked });
    expect(notInstalledText(ENGINES.antigravity, checked)).toBe(`Antigravity is not installed on this device. Checked: ${checked.join(", ")}`);
    const local = await dummy(join(home, ".local", "bin"), "agy");
    expect(await resolveEngine(ENGINES.antigravity, env)).toMatchObject({ found: true, path: local });
  });

  it("skips a file that is not executable and a folder with the binary's name", async () => {
    const { home, prefix, first, second } = await box();
    await dummy(first, "codex", 0o644);
    await mkdir(join(home, ".local", "bin", "codex"), { recursive: true });
    const found = await dummy(second, "codex");
    const env = { HOME: home, PATH: `${first}:/usr/bin`, NPM_CONFIG_PREFIX: prefix };
    expect((await resolveEngine({ ...ENGINES.codex, installDirs: [second] }, env)).found).toBe(true);
    expect(await resolveEngine({ ...ENGINES.codex, installDirs: [second] }, env)).toMatchObject({ path: found });
  });

  it("takes an absolute command as it is", async () => {
    const { first } = await box();
    const path = await dummy(first, "agent");
    expect(await resolveEngine({ label: "Agent", bin: path }, {})).toEqual({ found: true, path, checked: [path] });
    expect(await resolveEngine({ label: "Agent", bin: join(first, "none") }, {})).toEqual({ found: false, checked: [join(first, "none")] });
  });

  it("names the engine and every checked path in one message, and points at classify doctor when cut", () => {
    const checked = ["/usr/bin/claude", "/bin/claude", "/home/test-box/.local/bin/claude"];
    expect(notInstalledText(ENGINES.claude, checked)).toBe(
      "Claude Code is not installed on this device. Checked: /usr/bin/claude, /bin/claude, /home/test-box/.local/bin/claude",
    );
    const cut = notInstalledText(ENGINES.claude, checked, 90);
    expect(cut.length).toBeLessThanOrEqual(90);
    expect(cut).toMatch(/^Claude Code is not installed on this device\. Checked: .*\(full list: classify doctor\)$/);
  });

  it("puts the resolved folder first on a child's PATH once", () => {
    expect(withBinDir({ PATH: "/usr/bin:/bin" }, "/home/test-box/.local/bin/claude")).toEqual({ PATH: "/home/test-box/.local/bin:/usr/bin:/bin" });
    expect(withBinDir({ PATH: "/usr/bin:/bin" }, "/usr/bin/claude")).toEqual({ PATH: "/usr/bin:/bin" });
  });
});

describe("the npm prefix lookup", () => {
  afterEach(() => {
    clearNpmPrefixCache();
  });

  it("is finished, with nothing left writing to HOME, once settleEngineLookups returns", async () => {
    const { home, first } = await box();
    const npm = join(first, "npm");
    await writeFile(npm, `#!/bin/sh\nsleep 0.3\necho ran > "$HOME/npm-ran"\necho "$HOME/prefix"\n`);
    await chmod(npm, 0o755);
    clearNpmPrefixCache();
    const located = resolveEngine(ENGINES.claude, { HOME: home, PATH: `${first}:/usr/bin:/bin` });
    await settleEngineLookups();
    expect(existsSync(join(home, "npm-ran"))).toBe(true);
    await located;
  });
});
