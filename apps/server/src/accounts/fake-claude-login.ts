import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const dir = process.env.CLASSIFY_FAKE_DIR ?? "";
if (process.argv.includes("status")) {
  const authDir = process.env.CLAUDE_CONFIG_DIR ?? dir;
  const emailPath = authDir.length > 0 ? join(authDir, "email") : "";
  const email = emailPath.length > 0 && existsSync(emailPath) ? readFileSync(emailPath, "utf8").trim() : null;
  process.stdout.write(`${JSON.stringify({ loggedIn: true, ...(email ? { email } : {}) })}\n`);
  process.exit(0);
}
if (process.argv.includes("logout")) {
  const authDir = process.env.CLAUDE_CONFIG_DIR ?? dir;
  if (authDir.length > 0) rmSync(join(authDir, "auth"), { force: true });
  process.stdout.write("Successfully logged out from your Anthropic account.\n");
  process.exit(0);
}
if (dir.length > 0) writeFileSync(join(dir, "browser"), process.env.BROWSER ?? "");
process.stdout.write("Opening browser to sign in…\n");
process.stdout.write("If the browser didn't open, visit:\n");
process.stdout.write("\u001b]8;;https://claude.ai/oauth/authorize?code=true&client_id=synthetic&state=s1\u0007https://claude.ai/oauth/authorize?code=true&client_id=synthetic&state=s1\u001b]8;;\u0007\n");
process.stdout.write("Paste code here if prompted > ");

const lines = createInterface({ input: process.stdin, terminal: false });
for await (const line of lines) {
  if (line.trim() === "good-code#s1") {
    const authDir = process.env.CLAUDE_CONFIG_DIR ?? dir;
    if (authDir.length > 0) writeFileSync(join(authDir, "auth"), "authenticated\n");
    process.stdout.write("Login successful.\n");
    process.exit(0);
  }
  process.stdout.write("Couldn't log in: That code wasn't accepted. Sign in again to get a new code.\n");
  process.exit(1);
}
