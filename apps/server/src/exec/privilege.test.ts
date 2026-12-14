import { describe, expect, it } from "vitest";
import { NO_NEW_PRIVILEGES, gainsPrivileges, noNewPrivileges } from "./privilege.js";

describe("a card that would gain privileges", () => {
  it("names sudo and its kin, by program name or path", () => {
    expect(gainsPrivileges(["sudo", "systemctl", "restart", "nginx"])).toBe(true);
    expect(gainsPrivileges(["/usr/bin/sudo", "-v"])).toBe(true);
    expect(gainsPrivileges(["doas", "true"])).toBe(true);
    expect(gainsPrivileges(["pkexec", "true"])).toBe(true);
    expect(gainsPrivileges(["su", "-"])).toBe(true);
    expect(gainsPrivileges(["crontab", "-l"])).toBe(false);
    expect(gainsPrivileges(["echo", "sudo"])).toBe(false);
  });

  it("reads the no-new-privileges flag from the process status", () => {
    expect(noNewPrivileges("Name:\tnode\nNoNewPrivs:\t1\nSeccomp:\t0\n")).toBe(true);
    expect(noNewPrivileges("Name:\tnode\nNoNewPrivs:\t0\n")).toBe(false);
    expect(noNewPrivileges("")).toBe(false);
    expect(NO_NEW_PRIVILEGES).toContain("in their own terminal");
  });
});
