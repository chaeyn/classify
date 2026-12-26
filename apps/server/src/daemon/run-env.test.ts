import { describe, expect, it } from "vitest";
import { runEnvOf } from "./run-env.js";

describe("runEnvOf", () => {
  it("drops the service credential directory, tmux, and Cloudflare Access variables", () => {
    const env = runEnvOf({
      PATH: "/usr/bin",
      CREDENTIALS_DIRECTORY: "/run/credentials/maru.service",
      TMUX: "/tmp/tmux-1000/default,1,0",
      TMUX_PANE: "%1",
      CLASSIFY_CF_ACCESS_CLIENT_ID: "cf-id",
      CLASSIFY_CF_ACCESS_CLIENT_SECRET: "cf-secret",
      MARU_CF_ACCESS_CLIENT_ID: "maru-cf-id",
      MARU_CF_ACCESS_CLIENT_SECRET: "maru-cf-secret",
      KEPT: "yes",
    });
    expect(env).toEqual({ PATH: "/usr/bin", KEPT: "yes" });
  });
});
