import { MoveLock } from "./lock.js";

export function idleMoveLock(): MoveLock {
  return new MoveLock({
    file: "/nonexistent/classify-test.move.json",
    now: () => new Date(),
    pass: () => undefined,
    unlocked: () => undefined,
  });
}
