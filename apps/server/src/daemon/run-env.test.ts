import { describe, expect, it } from "vitest";
import { runEnvOf } from "./run-env.js";

describe("runEnvOf", () => {
  it("drops the service credential directory and tmux variables", () => {
    const env = runEnvOf({
      PATH: "/usr/bin",
      CREDENTIALS_DIRECTORY: "/run/credentials/maru.service",
      TMUX: "/tmp/tmux-1000/default,1,0",
      TMUX_PANE: "%1",
      KEPT: "yes",
    });
    expect(env).toEqual({ PATH: "/usr/bin", KEPT: "yes" });
  });
});
