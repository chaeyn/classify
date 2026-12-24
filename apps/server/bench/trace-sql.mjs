import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync, StatementSync } from "node:sqlite";

const target = process.env.CLASSIFY_BENCH_SQL_TRACE;
const totals = new Map();

function note(sql, kind, ms) {
  const key = sql.replace(/\s+/g, " ").trim();
  const entry = totals.get(key) ?? { sql: key, calls: 0, ms: 0, maxMs: 0, prepares: 0, prepareMs: 0 };
  if (kind === "prepare") {
    entry.prepares += 1;
    entry.prepareMs += ms;
  } else {
    entry.calls += 1;
    entry.ms += ms;
    if (ms > entry.maxMs) entry.maxMs = ms;
  }
  totals.set(key, entry);
}

if (target !== undefined && target.length > 0) {
  for (const method of ["run", "get", "all"]) {
    const original = StatementSync.prototype[method];
    StatementSync.prototype[method] = function traced(...args) {
      const started = performance.now();
      try {
        return original.apply(this, args);
      } finally {
        note(this.sourceSQL, method, performance.now() - started);
      }
    };
  }
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function tracedPrepare(sql, ...rest) {
    const started = performance.now();
    try {
      return prepare.call(this, sql, ...rest);
    } finally {
      note(sql, "prepare", performance.now() - started);
    }
  };
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function tracedExec(sql) {
    const started = performance.now();
    try {
      return exec.call(this, sql);
    } finally {
      if (sql.length < 200) note(sql, "exec", performance.now() - started);
    }
  };
  process.on("exit", () => {
    writeFileSync(target, JSON.stringify([...totals.values()]));
  });
}
