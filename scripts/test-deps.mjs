import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|css|html|sh|json)$/;
const SKIP = new Set(["node_modules", ".git", "dist", ".ui-audit"]);
const PREFILTER = /import\.meta|__dirname|createRequire|\brequire\s*\(|node:path|["']path["']|child_process|readFile|existsSync|statSync|lstatSync|readdirSync|\b(?:spawn|execFile|fork)\s*\(|\.(?:ts|tsx|js|jsx|mjs|cjs|css|html|sh|json)["'`]/;

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function lines(text) {
  return text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
}

function scriptKind(file) {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (file.endsWith(".mjs") || file.endsWith(".js") || file.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parse(file, text) {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
}

function ancestors(file) {
  const found = [];
  let current = path.dirname(file);
  for (;;) {
    found.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return found;
}

function createContext(root, changed) {
  const changedSet = new Set(changed);
  const allFiles = [];
  const allSet = new Set();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const full = path.join(dir, name);
      let info;
      try {
        info = statSync(full);
      } catch {
        continue;
      }
      if (info.isDirectory()) walk(full);
      else if (info.isFile()) {
        const relative = toPosix(path.relative(root, full));
        allFiles.push(relative);
        allSet.add(relative);
      }
    }
  };
  walk(root);
  const byBase = new Map();
  for (const file of allFiles) {
    const base = file.slice(file.lastIndexOf("/") + 1);
    let bucket = byBase.get(base);
    if (bucket === undefined) byBase.set(base, bucket = []);
    bucket.push(file);
  }
  const suffixMatches = (suffix) => {
    const clean = suffix.startsWith("/") ? suffix.slice(1) : suffix;
    const base = suffix.slice(suffix.lastIndexOf("/") + 1);
    const found = new Set();
    for (const file of byBase.get(base) ?? []) if (file === clean || file.endsWith(suffix)) found.add(file);
    for (const file of changedSet) if (file === clean || file.endsWith(suffix)) found.add(file);
    return [...found];
  };
  const workspace = new Map();
  const packagesDir = path.join(root, "packages");
  if (existsSync(packagesDir)) {
    for (const name of readdirSync(packagesDir)) {
      const manifest = path.join(packagesDir, name, "package.json");
      const entry = path.join(packagesDir, name, "src", "index.ts");
      if (!existsSync(manifest) || !existsSync(entry)) continue;
      try {
        const parsed = JSON.parse(readFileSync(manifest, "utf8"));
        if (typeof parsed.name === "string") workspace.set(parsed.name, { dir: path.join(packagesDir, name), entry: toPosix(path.relative(root, entry)) });
      } catch {
        continue;
      }
    }
  }
  return { root, changedSet, allFiles, allSet, suffixMatches, workspace };
}

function relativeInside(root, candidate) {
  const relative = toPosix(path.relative(root, candidate));
  if (relative.length === 0 || relative.startsWith("../") || relative === ".." || path.isAbsolute(relative)) return null;
  return relative;
}

function createResolver(context) {
  const { root, changedSet, allSet, suffixMatches, workspace } = context;
  const isFile = (candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  };
  const knownFile = (root, candidate) => {
    const relative = relativeInside(root, candidate);
    if (relative === null) return null;
    if (changedSet.has(relative)) return relative;
    if (!allSet.has(relative)) return null;
    return isFile(candidate) ? relative : null;
  };

  const resolveFile = (base) => {
    const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, `${base}.mjs`, `${base}.cjs`];
    const match = /^(.*)\.js$/.exec(base);
    if (match !== null) candidates.push(`${match[1]}.ts`, `${match[1]}.tsx`);
    candidates.push(path.join(base, "index.ts"), path.join(base, "index.tsx"), path.join(base, "index.js"), path.join(base, "index.mjs"));
    for (const candidate of candidates) {
      const relative = knownFile(root, candidate);
      if (relative !== null) return relative;
    }
    return null;
  };

  const resolveSpec = (fromDir, specifier) => {
    if (specifier.startsWith(".")) return resolveFile(path.resolve(fromDir, specifier));
    const exact = workspace.get(specifier);
    if (exact !== undefined) return exact.entry;
    for (const [name, info] of workspace) {
      if (!specifier.startsWith(`${name}/`)) continue;
      const found = resolveFile(path.join(info.dir, "src", specifier.slice(name.length + 1)));
      if (found !== null) return found;
    }
    return null;
  };

  const edgeCache = new Map();
  const edges = (file) => {
    const cached = edgeCache.get(file);
    if (cached !== undefined) return cached;
    const out = [];
    edgeCache.set(file, out);
    if (!CODE.test(file)) return out;
    const abs = path.join(root, file);
    let text;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      return out;
    }
    const source = parse(abs, text);
    const add = (specifier) => {
      if (typeof specifier !== "string") return;
      const next = resolveSpec(path.dirname(abs), specifier);
      if (next !== null) out.push(next);
    };
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
          const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly === true : node.isTypeOnly;
          if (!typeOnly) add(node.moduleSpecifier.text);
        }
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const first = node.arguments[0];
        if (first !== undefined && ts.isStringLiteral(first) && (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require"))) {
          add(first.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return out;
  };

  const closureCache = new Map();
  const closure = (entry) => {
    const cached = closureCache.get(entry);
    if (cached !== undefined) return cached;
    const files = new Set();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.pop();
      if (files.has(file)) continue;
      files.add(file);
      for (const next of edges(file)) if (!files.has(next)) queue.push(next);
    }
    closureCache.set(entry, files);
    return files;
  };

  const resolveCandidate = (value, testAbs) => {
    const out = new Set();
    if (value.abs !== undefined) {
      const relative = knownFile(root, value.abs);
      if (relative !== null) out.add(relative);
      const dist = /^(.*)\/dist\/(.*)\.(m?js|cjs)$/.exec(toPosix(path.relative(root, value.abs)));
      if (dist !== null) {
        for (const extension of [".ts", ".tsx", ".mts", ".cts"]) {
          const source = path.join(root, dist[1], "src", dist[2] + extension);
          const found = knownFile(root, source);
          if (found !== null) out.add(found);
        }
      }
    }
    if (value.frag !== undefined) {
      const fragment = value.frag.replace(/\\/g, "/");
      let foundRelative = false;
      for (const ancestor of ancestors(testAbs)) {
        const candidate = path.resolve(ancestor, fragment);
        const relative = knownFile(root, candidate);
        if (relative !== null) {
          out.add(relative);
          foundRelative = true;
          break;
        }
      }
      if (!foundRelative) {
        const clean = fragment.replace(/^(\.\.\/|\.\/)+/, "").replace(/\/+/g, "/");
        if (clean.includes("/") && !clean.startsWith("../")) {
          const matches = suffixMatches(`/${clean}`);
          if (matches.length > 0 && matches.length <= 8) for (const match of matches) out.add(match);
        }
      }
    }
    return [...out];
  };

  return { root, resolveFile, resolveSpec, edges, closure, resolveCandidate, knownFile };
}

function analyzeTest(context, resolver, testFile) {
  const { root } = context;
  const abs = path.join(root, testFile);
  let text;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    return new Set();
  }
  if (!PREFILTER.test(text)) return new Set();
  const source = parse(abs, text);
  const importedPathNames = new Set();
  const pathModules = new Set();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier !== "node:path" && specifier !== "path") continue;
    const clause = statement.importClause;
    if (clause === undefined) continue;
    if (clause.name !== undefined) pathModules.add(clause.name.text);
    if (clause.namedBindings === undefined) continue;
    if (ts.isNamespaceImport(clause.namedBindings)) pathModules.add(clause.namedBindings.name.text);
    else if (ts.isNamedImports(clause.namedBindings)) for (const element of clause.namedBindings.elements) importedPathNames.add(element.name.text);
  }
  const variables = new Map();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;
      if (!variables.has(declaration.name.text)) variables.set(declaration.name.text, declaration.initializer);
    }
  }
  const evaluating = new Set();
  const evaluate = (node) => {
    if (node === undefined) return null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { frag: node.text };
    if (ts.isTemplateExpression(node)) {
      let value = node.head.text;
      for (const span of node.templateSpans) value += "${}" + span.literal.text;
      return { frag: value };
    }
    if (ts.isIdentifier(node)) {
      if (node.text === "__dirname") return { abs: path.dirname(abs) };
      const initializer = variables.get(node.text);
      if (initializer === undefined || evaluating.has(node.text)) return null;
      evaluating.add(node.text);
      try {
        return evaluate(initializer);
      } finally {
        evaluating.delete(node.text);
      }
    }
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return evaluate(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = evaluate(node.left);
      const right = evaluate(node.right);
      if (left === null || right === null) return null;
      if (left.abs !== undefined && right.frag !== undefined) return { abs: path.resolve(left.abs, right.frag) };
      if (left.frag !== undefined && right.frag !== undefined) return { frag: left.frag + right.frag };
      if (left.abs !== undefined && right.abs !== undefined) return { abs: left.abs + right.abs };
      return null;
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isMetaProperty(node.expression)) {
        if (node.name.text === "url") return { abs };
        if (node.name.text === "dirname") return { abs: path.dirname(abs) };
      }
      return null;
    }
    if (ts.isMetaProperty(node)) return { abs };
    if (ts.isNewExpression(node)) {
      if (node.expression.getText(source) === "URL" && node.arguments?.length === 2) {
        if (node.arguments[1].getText(source) === "import.meta.url") {
          const first = node.arguments[0];
          if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) return { abs: path.resolve(path.dirname(abs), first.text) };
        }
      }
      return null;
    }
    if (!ts.isCallExpression(node)) return null;
    const callee = node.expression;
    let name = null;
    if (ts.isIdentifier(callee)) name = callee.text;
    else if (ts.isPropertyAccessExpression(callee)) {
      const owner = callee.expression.getText(source);
      if (pathModules.has(owner) || owner === "path") name = callee.name.text;
    }
    const args = node.arguments;
    if (name === "fileURLToPath") return args[0] === undefined ? null : evaluate(args[0]);
    if (name === "dirname") {
      const value = args[0] === undefined ? null : evaluate(args[0]);
      if (value?.abs !== undefined) return { abs: path.dirname(value.abs) };
      if (value?.frag !== undefined) return { frag: path.posix.dirname(value.frag) };
      return null;
    }
    if (name === "join" || name === "resolve") {
      const values = args.map(evaluate);
      if (values.some((value) => value === null)) {
        const firstNull = values.findIndex((value) => value === null);
        if (firstNull > 0) return null;
        const parts = [];
        for (const value of values) {
          if (value === null) continue;
          if (value.frag !== undefined) parts.push(value.frag);
          else if (value.abs !== undefined) parts.push(value.abs);
        }
        const laterNull = values.slice(1).some((value) => value === null);
        if (parts.length === 0 || laterNull) return null;
        return { frag: parts.join("/") };
      }
      const parts = values.map((value) => value.abs ?? value.frag);
      if (values.some((value) => value.abs !== undefined)) {
        return { abs: name === "join" ? path.join(...parts) : path.resolve(...parts) };
      }
      return { frag: path.posix.join(...parts) };
    }
    return null;
  };

  const direct = new Set();
  const addReference = (value) => {
    if (value === null) return;
    for (const relative of resolver.resolveCandidate(value, abs)) direct.add(relative);
  };
  const addClosure = (relative) => {
    if (relative !== null) for (const file of resolver.closure(relative)) covered.add(file);
  };
  const covered = new Set();
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const owner = ts.isPropertyAccessExpression(callee) ? callee.expression.getText(source) : "";
      const isPathCall = (ts.isIdentifier(callee) && importedPathNames.has(callee.text)) || (ts.isPropertyAccessExpression(callee) && (pathModules.has(owner) || owner === "path") && (callee.name.text === "join" || callee.name.text === "resolve"));
      if (isPathCall) addReference(evaluate(node));
      for (const argument of node.arguments) {
        if (!ts.isObjectLiteralExpression(argument)) continue;
        for (const property of argument.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const propertyName = ts.isIdentifier(property.name) ? property.name.text : ts.isStringLiteral(property.name) ? property.name.text : "";
          if (propertyName !== "cwd") continue;
          const value = evaluate(property.initializer);
          if (value?.abs === undefined) continue;
          const dir = value.abs;
          if (!dir.startsWith(root + path.sep) || dir === root) continue;
          let info;
          try {
            info = statSync(dir);
          } catch {
            continue;
          }
          if (!info.isDirectory()) continue;
          const dirRelative = toPosix(path.relative(root, dir));
          for (const file of context.allFiles) if (file === dirRelative || file.startsWith(`${dirRelative}/`)) direct.add(file);
        }
      }
      if (calleeName === "require" && node.arguments[0] !== undefined) {
        const value = evaluate(node.arguments[0]);
        if (value?.frag?.startsWith(".")) {
          const found = resolver.resolveFile(path.resolve(path.dirname(abs), value.frag));
          if (found !== null) addClosure(found);
        } else addReference(value);
      }
      if (ts.isCallExpression(callee) && callee.expression.getText(source) === "createRequire" && node.arguments[0] !== undefined) {
        const value = evaluate(node.arguments[0]);
        if (value?.frag?.startsWith(".")) {
          const found = resolver.resolveFile(path.resolve(path.dirname(abs), value.frag));
          if (found !== null) addClosure(found);
        } else addReference(value);
      }
      if (["readFileSync", "readFile", "existsSync", "lstatSync", "statSync", "readdirSync"].includes(calleeName) && node.arguments[0] !== undefined) {
        addReference(evaluate(node.arguments[0]));
      }
    }
    if (ts.isNewExpression(node)) addReference(evaluate(node));
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const parent = node.parent;
      const isImportSpecifier = parent !== undefined && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || (ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(parent.expression) && parent.expression.text === "require"))));
      const value = node.text;
      if (!isImportSpecifier && FILE.test(value) && value.includes("/")) {
        for (const ancestor of ancestors(abs)) {
          const candidate = path.resolve(ancestor, value);
          const relative = resolver.knownFile(root, candidate);
          if (relative !== null) {
            direct.add(relative);
            break;
          }
        }
        if (value.startsWith("./") || value.startsWith("../")) {
          const found = resolver.resolveFile(path.resolve(path.dirname(abs), value));
          if (found !== null) direct.add(found);
        }
      }
    }
    if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const raw = ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ") : node.text;
      for (const match of raw.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const specifier = match[1];
        if (!specifier.startsWith(".")) continue;
        let found = false;
        for (const ancestor of ancestors(abs)) {
          for (const extension of ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx"]) {
            const candidate = path.resolve(ancestor, specifier + extension);
            const relative = resolver.knownFile(root, candidate);
            if (relative !== null) {
              direct.add(relative);
              found = true;
              break;
            }
          }
          if (found) break;
        }
        if (!found) {
          const base = specifier.replace(/^(\.\.\/|\.\/)+/, "");
          if (base.includes("/")) {
            for (const extension of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]) {
              const matches = context.suffixMatches(`/${base}${extension}`);
              if (matches.length > 0 && matches.length <= 3) {
                for (const match of matches) direct.add(match);
                break;
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const dependency of direct) {
    addClosure(dependency);
    covered.add(dependency);
  }
  return covered;
}

export function indirectDependencies(root, testFile, changed = []) {
  const context = createContext(root, changed);
  const resolver = createResolver(context);
  return [...analyzeTest(context, resolver, testFile)].sort();
}

export function testsAffectedIndirectly(root, changed, testFiles) {
  const context = createContext(root, changed);
  const resolver = createResolver(context);
  const changedSet = new Set(changed);
  const selected = [];
  for (const testFile of testFiles) {
    const dependencies = analyzeTest(context, resolver, testFile);
    let affected = false;
    for (const changedFile of changedSet) {
      if (dependencies.has(changedFile)) {
        affected = true;
        break;
      }
    }
    if (affected) selected.push(testFile);
  }
  return selected.sort();
}

export function changedFiles(root, since) {
  const diff = execFileSync("git", ["diff", "--name-only", since], { cwd: root, encoding: "utf8" });
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" });
  return [...new Set([...lines(diff), ...lines(untracked)])].sort();
}
