import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|css|html|sh|json|py|txt)$/;
const SKIP = new Set(["node_modules", ".git", "dist", ".ui-audit"]);
const MAX_VALUES = 24;
const CONFIG_NAMES = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"];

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

function relativeInside(root, candidate) {
  const relative = toPosix(path.relative(root, candidate));
  if (relative.length === 0 || relative.startsWith("../") || relative === ".." || path.isAbsolute(relative)) return null;
  return relative;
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
  return { root, changedSet, allFiles, allSet, suffixMatches, workspace, sourceCache: new Map(), moduleCache: new Map(), scanCache: new Map(), closureCache: new Map(), edgeCache: new Map(), setupCache: new Map(), pathFunctionCache: new Map() };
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
  const knownFile = (rootDir, candidate) => {
    const relative = relativeInside(rootDir, candidate);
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
  const sourceOf = (file) => {
    const abs = path.isAbsolute(file) ? file : path.join(root, file);
    const cached = context.sourceCache.get(abs);
    if (cached !== undefined) return cached;
    let text = "";
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      text = "";
    }
    const entry = { abs, text, source: text.length > 0 ? parse(abs, text) : null };
    context.sourceCache.set(abs, entry);
    return entry;
  };
  const edges = (file) => {
    const cached = context.edgeCache.get(file);
    if (cached !== undefined) return cached;
    const out = [];
    context.edgeCache.set(file, out);
    if (!CODE.test(file)) return out;
    const abs = path.join(root, file);
    const entry = sourceOf(abs);
    if (entry.source === null) return out;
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
    visit(entry.source);
    return out;
  };
  const closure = (entry) => {
    const cached = context.closureCache.get(entry);
    if (cached !== undefined) return cached;
    const files = new Set();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.pop();
      if (files.has(file)) continue;
      files.add(file);
      for (const next of edges(file)) if (!files.has(next)) queue.push(next);
    }
    context.closureCache.set(entry, files);
    return files;
  };
  const resolveCandidate = (value, baseFile) => {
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
      if (!fragment.includes("/") && !fragment.startsWith(".")) return [...out];
      let foundRelative = false;
      for (const ancestor of ancestors(baseFile)) {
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
  const moduleInfo = (abs) => {
    const cached = context.moduleCache.get(abs);
    if (cached !== undefined) return cached;
    const info = {
      abs,
      source: null,
      pathNamed: new Map(),
      pathModules: new Set(),
      imports: new Map(),
      reexports: new Map(),
      vars: new Map(),
      functions: new Map(),
    };
    context.moduleCache.set(abs, info);
    const entry = sourceOf(abs);
    info.source = entry.source;
    if (entry.source === null) return info;
    const addFunction = (name, node, params, body) => {
      if (!info.functions.has(name)) info.functions.set(name, { fileAbs: abs, node, params, body });
    };
    for (const statement of entry.source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause === undefined || clause.isTypeOnly) continue;
        const specifier = statement.moduleSpecifier.text;
        if (specifier === "node:path" || specifier === "path") {
          if (clause.name !== undefined) info.pathModules.add(clause.name.text);
          if (clause.namedBindings !== undefined) {
            if (ts.isNamespaceImport(clause.namedBindings)) info.pathModules.add(clause.namedBindings.name.text);
            else if (ts.isNamedImports(clause.namedBindings)) for (const element of clause.namedBindings.elements) if (!element.isTypeOnly) info.pathNamed.set(element.name.text, (element.propertyName ?? element.name).text);
          }
        }
        if (clause.name !== undefined) info.imports.set(clause.name.text, { specifier, importedName: "default" });
        if (clause.namedBindings !== undefined && ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            if (element.isTypeOnly) continue;
            info.imports.set(element.name.text, { specifier, importedName: (element.propertyName ?? element.name).text });
          }
        }
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;
          if (!info.vars.has(declaration.name.text)) info.vars.set(declaration.name.text, declaration.initializer);
          if (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) {
            addFunction(declaration.name.text, declaration.initializer, declaration.initializer.parameters, declaration.initializer.body);
          }
        }
      } else if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
        addFunction(statement.name.text, statement, statement.parameters, statement.body);
      } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier) && statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          info.reexports.set(element.name.text, { specifier: statement.moduleSpecifier.text, localName: (element.propertyName ?? element.name).text });
        }
      }
    }
    return info;
  };
  return { root, resolveFile, resolveSpec, edges, closure, resolveCandidate, knownFile, sourceOf, moduleInfo };
}

function uniqueValues(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const key = value.abs !== undefined ? `a:${value.abs}` : `f:${value.frag}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= MAX_VALUES) break;
  }
  return out;
}

function mergeValues(...lists) {
  return uniqueValues(lists.flat());
}

function cartesian(lists) {
  let combos = [[]];
  for (const list of lists) {
    if (list.length === 0) return [];
    const next = [];
    for (const combo of combos) {
      for (const value of list) {
        next.push([...combo, value]);
        if (next.length >= MAX_VALUES) return next;
      }
    }
    combos = next;
  }
  return combos;
}

function valueText(value) {
  if (value.frag !== undefined) return value.frag;
  if (value.abs !== undefined) return value.abs;
  return "";
}

function createAnalyzer(context, resolver) {
  const { root } = context;
  const PATH_PRIMITIVE = /\b(?:join|resolve|dirname|fileURLToPath)\s*\(|\bnew\s+URL\s*\(|import\.meta\.url/;
  const isPathFunction = (fn) => {
    const cached = context.pathFunctionCache.get(fn.node);
    if (cached !== undefined) return cached;
    let result = false;
    try {
      const info = resolver.moduleInfo(fn.fileAbs);
      if (info.source !== null && fn.node.getText(info.source).length <= 4000) result = PATH_PRIMITIVE.test(fn.node.getText(info.source));
    } catch {
      result = false;
    }
    context.pathFunctionCache.set(fn.node, result);
    return result;
  };
  const resolveFunction = (abs, name, seen = new Set()) => {
    const info = resolver.moduleInfo(abs);
    const local = info.functions.get(name);
    if (local !== undefined) return isPathFunction(local) ? local : null;
    const imported = info.imports.get(name);
    if (imported !== undefined) {
      const target = resolver.resolveSpec(path.dirname(abs), imported.specifier);
      if (target !== null) {
        const key = `${target}:${imported.importedName}`;
        if (!seen.has(key)) {
          seen.add(key);
          return resolveFunction(path.join(root, target), imported.importedName, seen);
        }
      }
    }
    const reexport = info.reexports.get(name);
    if (reexport !== undefined) {
      const target = resolver.resolveSpec(path.dirname(abs), reexport.specifier);
      if (target !== null) {
        const key = `${target}:${reexport.localName}`;
        if (!seen.has(key)) {
          seen.add(key);
          return resolveFunction(path.join(root, target), reexport.localName, seen);
        }
      }
    }
    return null;
  };

  const returnExpressions = (body) => {
    if (!ts.isBlock(body)) return [body];
    const found = [];
    const walk = (node) => {
      if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isClassDeclaration(node)) return;
      if (ts.isReturnStatement(node)) {
        if (node.expression !== undefined) found.push(node.expression);
        return;
      }
      ts.forEachChild(node, walk);
    };
    for (const statement of body.statements) walk(statement);
    return found;
  };

  const collectLocals = (body, env) => {
    if (!ts.isBlock(body)) return;
    const walk = (node) => {
      if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isClassDeclaration(node)) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
        if (!env.scope.has(node.name.text)) env.scope.set(node.name.text, { node: node.initializer, env });
      }
      ts.forEachChild(node, walk);
    };
    for (const statement of body.statements) walk(statement);
  };

  const evaluateFunction = (fn, argNodes, callerEnv, stack) => {
    if (stack.functions.has(fn.node) || stack.depth > 8) return [];
    const info = resolver.moduleInfo(fn.fileAbs);
    const env = { fileAbs: fn.fileAbs, info, scope: new Map() };
    stack.functions.add(fn.node);
    stack.depth += 1;
    try {
      fn.params.forEach((param, index) => {
        if (!ts.isIdentifier(param.name)) return;
        let values = [];
        if (argNodes[index] !== undefined) values = evaluate(argNodes[index], callerEnv, stack);
        else if (param.initializer !== undefined) values = evaluate(param.initializer, env, stack);
        env.scope.set(param.name.text, { values });
      });
      collectLocals(fn.body, env);
      let out = [];
      for (const expression of returnExpressions(fn.body)) out = mergeValues(out, evaluate(expression, env, stack));
      return out;
    } finally {
      stack.functions.delete(fn.node);
      stack.depth -= 1;
    }
  };

  const evaluateIdentifier = (name, env, stack) => {
    if (name === "__dirname") return [{ abs: path.dirname(env.fileAbs) }];
    const binding = env.scope.get(name);
    if (binding !== undefined) {
      if (binding.values !== undefined) return binding.values;
      if (stack.identifiers.has(binding.node)) return [];
      stack.identifiers.add(binding.node);
      try {
        return evaluate(binding.node, binding.env, stack);
      } finally {
        stack.identifiers.delete(binding.node);
      }
    }
    const top = env.info.vars.get(name);
    if (top !== undefined) {
      if (stack.identifiers.has(top)) return [];
      stack.identifiers.add(top);
      try {
        return evaluate(top, { fileAbs: env.fileAbs, info: env.info, scope: new Map() }, stack);
      } finally {
        stack.identifiers.delete(top);
      }
    }
    const imported = env.info.imports.get(name);
    if (imported !== undefined) {
      const target = resolver.resolveSpec(path.dirname(env.fileAbs), imported.specifier);
      if (target !== null) {
        const targetAbs = path.join(root, target);
        const targetInfo = resolver.moduleInfo(targetAbs);
        const topNode = targetInfo.vars.get(imported.importedName);
        if (topNode !== undefined) {
          if (stack.identifiers.has(topNode)) return [];
          stack.identifiers.add(topNode);
          try {
            return evaluate(topNode, { fileAbs: targetAbs, info: targetInfo, scope: new Map() }, stack);
          } finally {
            stack.identifiers.delete(topNode);
          }
        }
      }
    }
    return [];
  };

  const evaluate = (node, env, stack) => {
    if (node === undefined) return [];
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [{ frag: node.text }];
    if (ts.isTemplateExpression(node)) {
      const expressions = node.templateSpans.map((span) => evaluate(span.expression, env, stack));
      if (expressions.some((values) => values.length === 0)) return [];
      const combos = cartesian(expressions);
      const out = [];
      for (const combo of combos) {
        let text = node.head.text;
        combo.forEach((value, index) => {
          text += valueText(value) + node.templateSpans[index].literal.text;
        });
        out.push(path.isAbsolute(text) ? { abs: text } : { frag: text });
      }
      return uniqueValues(out);
    }
    if (ts.isIdentifier(node)) return evaluateIdentifier(node.text, env, stack);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return evaluate(node.expression, env, stack);
    if (ts.isSatisfiesExpression !== undefined && ts.isSatisfiesExpression(node)) return evaluate(node.expression, env, stack);
    if (ts.isConditionalExpression(node)) return mergeValues(evaluate(node.whenTrue, env, stack), evaluate(node.whenFalse, env, stack));
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator === ts.SyntaxKind.PlusToken) {
        const lefts = evaluate(node.left, env, stack);
        const rights = evaluate(node.right, env, stack);
        if (lefts.length === 0 || rights.length === 0) return [];
        const out = [];
        for (const left of lefts) {
          for (const right of rights) {
            if (left.abs !== undefined && right.frag !== undefined) out.push({ abs: path.resolve(left.abs, right.frag) });
            else if (left.frag !== undefined && right.frag !== undefined) out.push({ frag: left.frag + right.frag });
            else if (left.abs !== undefined && right.abs !== undefined) out.push({ abs: left.abs + right.abs });
          }
        }
        return uniqueValues(out);
      }
      if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken) {
        return mergeValues(evaluate(node.left, env, stack), evaluate(node.right, env, stack));
      }
      return [];
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isMetaProperty(node.expression)) {
        if (node.name.text === "url") return [{ abs: env.fileAbs }];
        if (node.name.text === "dirname") return [{ abs: path.dirname(env.fileAbs) }];
      }
      return [];
    }
    if (ts.isMetaProperty(node)) return [{ abs: env.fileAbs }];
    if (ts.isAwaitExpression(node)) return evaluate(node.expression, env, stack);
    if (ts.isNewExpression(node)) {
      if (node.expression.getText(env.info.source) === "URL" && node.arguments?.length === 2) {
        if (node.arguments[1].getText(env.info.source) === "import.meta.url") {
          const first = node.arguments[0];
          if (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first)) return [{ abs: path.resolve(path.dirname(env.fileAbs), first.text) }];
        }
      }
      return [];
    }
    if (ts.isObjectLiteralExpression(node)) {
      let out = [];
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) out = mergeValues(out, evaluate(property.initializer, env, stack));
        else if (ts.isShorthandPropertyAssignment(property)) out = mergeValues(out, evaluateIdentifier(property.name.text, env, stack));
        else if (ts.isSpreadAssignment(property)) out = mergeValues(out, evaluate(property.expression, env, stack));
      }
      return out;
    }
    if (ts.isArrayLiteralExpression(node)) {
      let out = [];
      for (const element of node.elements) out = mergeValues(out, evaluate(element, env, stack));
      return out;
    }
    if (!ts.isCallExpression(node)) return [];
    const callee = node.expression;
    let pathFunction = null;
    if (ts.isIdentifier(callee)) {
      const name = callee.text;
      if (env.info.pathNamed.has(name)) pathFunction = env.info.pathNamed.get(name);
      else if (name === "join" || name === "resolve" || name === "dirname" || name === "fileURLToPath") pathFunction = name;
      if (pathFunction === null) {
        const fn = resolveFunction(env.fileAbs, name);
        if (fn !== null) return evaluateFunction(fn, node.arguments, env, stack);
      }
    } else if (ts.isPropertyAccessExpression(callee)) {
      const owner = callee.expression.getText(env.info.source);
      if (env.info.pathModules.has(owner) || owner === "path") pathFunction = callee.name.text;
    }
    const args = node.arguments;
    if (pathFunction === "fileURLToPath") {
      if (args[0] === undefined) return [];
      return evaluate(args[0], env, stack);
    }
    if (pathFunction === "dirname") {
      if (args[0] === undefined) return [];
      const out = [];
      for (const value of evaluate(args[0], env, stack)) {
        if (value.abs !== undefined) out.push({ abs: path.dirname(value.abs) });
        else if (value.frag !== undefined) out.push({ frag: path.posix.dirname(value.frag) });
      }
      return uniqueValues(out);
    }
    if (pathFunction === "join" || pathFunction === "resolve") {
      const argValues = args.map((argument) => evaluate(argument, env, stack));
      const emptyIndexes = argValues.map((values, index) => (values.length === 0 ? index : -1)).filter((index) => index >= 0);
      if (emptyIndexes.length > 0) {
        if (emptyIndexes.length !== 1 || emptyIndexes[0] !== 0) return [];
        const combos = cartesian(argValues.slice(1));
        return uniqueValues(combos.map((combo) => ({ frag: pathFunction === "join" ? path.posix.join(...combo.map(valueText)) : path.posix.resolve(...combo.map(valueText)) })));
      }
      const combos = cartesian(argValues);
      return uniqueValues(combos.map((combo) => {
        const parts = combo.map(valueText);
        if (combo.some((value) => value.abs !== undefined)) return { abs: pathFunction === "join" ? path.join(...parts) : path.resolve(...parts) };
        return { frag: pathFunction === "join" ? path.posix.join(...parts) : path.posix.resolve(...parts) };
      }));
    }
    return [];
  };

  const configSetupFiles = (configAbs) => {
    const cached = context.setupCache.get(configAbs);
    if (cached !== undefined) return cached;
    const result = new Set();
    context.setupCache.set(configAbs, result);
    const entry = resolver.sourceOf(configAbs);
    if (entry.source === null) return result;
    const collectStrings = (node) => {
      if (node === undefined) return [];
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
      if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap((element) => collectStrings(element));
      return [];
    };
    const visit = (node) => {
      if (ts.isPropertyAssignment(node)) {
        const name = ts.isIdentifier(node.name) ? node.name.text : ts.isStringLiteral(node.name) ? node.name.text : "";
        if (name === "globalSetup" || name === "setupFiles") {
          for (const value of collectStrings(node.initializer)) {
            if (!value.startsWith(".")) continue;
            const candidate = path.resolve(path.dirname(configAbs), value);
            const relative = resolver.knownFile(root, candidate);
            if (relative !== null) result.add(relative);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(entry.source);
    return result;
  };

  const projectSetupFiles = (testFile) => {
    const testAbs = path.join(root, testFile);
    let dir = path.dirname(testAbs);
    for (;;) {
      for (const name of CONFIG_NAMES) {
        const configAbs = path.join(dir, name);
        if (existsSync(configAbs)) return configSetupFiles(configAbs);
      }
      if (dir === root) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return new Set();
  };

  const scanFileReferences = (file) => {
    const cached = context.scanCache.get(file);
    if (cached !== undefined) return cached;
    const out = new Set();
    context.scanCache.set(file, out);
    const abs = path.join(root, file);
    const info = resolver.moduleInfo(abs);
    if (info.source === null) return out;
    const moduleEnv = { fileAbs: abs, info, scope: new Map() };
    const stack = { functions: new Set(), identifiers: new Set(), depth: 0 };
    const addValues = (values) => {
      for (const value of values) for (const relative of resolver.resolveCandidate(value, abs)) if (relative !== file) out.add(relative);
    };
    const addReference = (value) => addValues([value]);
    for (const fn of info.functions.values()) if (isPathFunction(fn)) addValues(evaluateFunction(fn, [], moduleEnv, stack));
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        addValues(evaluate(node, moduleEnv, stack));
        const callee = node.expression;
        const calleeName = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
        for (const argument of node.arguments) {
          if (!ts.isObjectLiteralExpression(argument)) continue;
          for (const property of argument.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            const propertyName = ts.isIdentifier(property.name) ? property.name.text : ts.isStringLiteral(property.name) ? property.name.text : "";
            if (propertyName !== "cwd") continue;
            for (const value of evaluate(property.initializer, moduleEnv, stack)) {
              if (value.abs === undefined) continue;
              const dir = value.abs;
              if (!dir.startsWith(root + path.sep) || dir === root) continue;
              let dirInfo;
              try {
                dirInfo = statSync(dir);
              } catch {
                continue;
              }
              if (!dirInfo.isDirectory()) continue;
              for (const name of ["wrangler.jsonc", "wrangler.json", "wrangler.toml"]) {
                const config = path.join(dir, name);
                const configRelative = resolver.knownFile(root, config);
                if (configRelative === null) continue;
                out.add(configRelative);
                let text = "";
                try {
                  text = readFileSync(config, "utf8");
                } catch {
                  continue;
                }
                const main = /"main"\s*:\s*"([^"]+)"/.exec(text)?.[1];
                if (main === undefined) continue;
                const entry = resolver.resolveFile(path.resolve(dir, main));
                if (entry !== null) out.add(entry);
              }
            }
          }
        }
        if (calleeName === "require" && node.arguments[0] !== undefined) {
          for (const value of evaluate(node.arguments[0], moduleEnv, stack)) {
            if (value.frag?.startsWith(".")) {
              const found = resolver.resolveFile(path.resolve(path.dirname(abs), value.frag));
              if (found !== null) out.add(found);
            } else addReference(value);
          }
        }
        if (ts.isCallExpression(callee) && callee.expression.getText(info.source) === "createRequire" && node.arguments[0] !== undefined) {
          for (const value of evaluate(node.arguments[0], moduleEnv, stack)) {
            if (value.frag?.startsWith(".")) {
              const found = resolver.resolveFile(path.resolve(path.dirname(abs), value.frag));
              if (found !== null) out.add(found);
            } else addReference(value);
          }
        }
        if (["readFileSync", "readFile", "existsSync", "lstatSync", "statSync", "readdirSync"].includes(calleeName) && node.arguments[0] !== undefined) {
          addValues(evaluate(node.arguments[0], moduleEnv, stack));
        }
      }
      if (ts.isNewExpression(node)) addValues(evaluate(node, moduleEnv, stack));
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        const parent = node.parent;
        const isImportSpecifier = parent !== undefined && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || (ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(parent.expression) && parent.expression.text === "require"))));
        const value = node.text;
        if (!isImportSpecifier && FILE.test(value) && value.includes("/")) {
          for (const ancestor of ancestors(abs)) {
            const candidate = path.resolve(ancestor, value);
            const relative = resolver.knownFile(root, candidate);
            if (relative !== null) {
              out.add(relative);
              break;
            }
          }
          if (value.startsWith("./") || value.startsWith("../")) {
            const found = resolver.resolveFile(path.resolve(path.dirname(abs), value));
            if (found !== null) out.add(found);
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
                out.add(relative);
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
                  for (const match of matches) out.add(match);
                  break;
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(info.source);
    return out;
  };

  const analyzeTest = (testFile) => {
    const files = new Set(resolver.closure(testFile));
    for (const setup of projectSetupFiles(testFile)) {
      files.add(setup);
      for (const file of resolver.closure(setup)) files.add(file);
    }
    const direct = new Set();
    for (const file of files) for (const reference of scanFileReferences(file)) direct.add(reference);
    const covered = new Set();
    for (const dependency of direct) {
      covered.add(dependency);
      for (const file of resolver.closure(dependency)) covered.add(file);
    }
    return covered;
  };

  return { analyzeTest, scanFileReferences };
}

export function indirectDependencies(root, testFile, changed = []) {
  const context = createContext(root, changed);
  const resolver = createResolver(context);
  const analyzer = createAnalyzer(context, resolver);
  return [...analyzer.analyzeTest(testFile)].sort();
}

export function testsAffectedIndirectly(root, changed, testFiles) {
  const context = createContext(root, changed);
  const resolver = createResolver(context);
  const analyzer = createAnalyzer(context, resolver);
  const changedSet = new Set(changed);
  const selected = [];
  for (const testFile of testFiles) {
    const dependencies = analyzer.analyzeTest(testFile);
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
