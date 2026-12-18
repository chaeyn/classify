export type Issue = {
  readonly path: string;
  readonly message: string;
};

export type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly Issue[] };

export type Fields = "closed" | "open";

export type Schema<T> = {
  readonly check: (value: unknown, path: string, issues: Issue[], fields?: Fields) => boolean;
  readonly type?: T;
};

export type Infer<S> = S extends Schema<infer T> ? T : never;

type Shape = { readonly [key: string]: Schema<unknown> };

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type RequiredFields<R extends Shape> = { readonly [K in keyof R]: Infer<R[K]> };

type OptionalFields<O extends Shape> = { readonly [K in keyof O]?: Infer<O[K]> };

export type ObjectSchema<R extends Shape, O extends Shape> = Schema<
  Simplify<RequiredFields<R> & OptionalFields<O>>
> & {
  readonly required: R;
  readonly optional: O;
};

type RequiredOnlySchema<R extends Shape> = Schema<Simplify<RequiredFields<R>>> & {
  readonly required: R;
  readonly optional: Shape;
};

export function parse<T>(schema: Schema<T>, value: unknown, fields: Fields = "closed"): Parsed<T> {
  const issues: Issue[] = [];
  return schema.check(value, "", issues, fields)
    ? { ok: true, value: value as T }
    : { ok: false, issues };
}

export function at(path: string, key: string | number): string {
  if (typeof key === "number") return `${path}[${String(key)}]`;
  return path === "" ? key : `${path}.${key}`;
}

function fail(issues: Issue[], path: string, message: string): false {
  issues.push({ path, message });
  return false;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function string(
  options: {
    readonly min?: number;
    readonly max?: number;
    readonly pattern?: RegExp;
    readonly message?: string;
  } = {},
): Schema<string> {
  const min = options.min ?? 0;
  const max = options.max ?? 100_000;
  return {
    check: (value, path, issues) => {
      if (typeof value !== "string") return fail(issues, path, "must be a string");
      if (value.length < min || value.length > max) {
        return fail(issues, path, `must be ${String(min)} to ${String(max)} characters`);
      }
      if (options.pattern && !options.pattern.test(value)) {
        return fail(issues, path, options.message ?? `must match ${String(options.pattern)}`);
      }
      return true;
    },
  };
}

export function integer(options: { readonly min?: number; readonly max?: number } = {}): Schema<number> {
  const min = options.min ?? Number.MIN_SAFE_INTEGER;
  const max = options.max ?? Number.MAX_SAFE_INTEGER;
  return {
    check: (value, path, issues) => {
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        return fail(issues, path, "must be an integer");
      }
      if (value < min || value > max) {
        return fail(issues, path, `must be between ${String(min)} and ${String(max)}`);
      }
      return true;
    },
  };
}

export function number(options: { readonly min?: number; readonly max?: number } = {}): Schema<number> {
  const min = options.min ?? -Number.MAX_VALUE;
  const max = options.max ?? Number.MAX_VALUE;
  return {
    check: (value, path, issues) => {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return fail(issues, path, "must be a finite number");
      }
      if (value < min || value > max) {
        return fail(issues, path, `must be between ${String(min)} and ${String(max)}`);
      }
      return true;
    },
  };
}

export const boolean: Schema<boolean> = {
  check: (value, path, issues) =>
    typeof value === "boolean" || fail(issues, path, "must be true or false"),
};

export function oneOf<const L extends string>(values: readonly L[]): Schema<L> {
  const allowed = new Set<string>(values);
  return {
    check: (value, path, issues) =>
      (typeof value === "string" && allowed.has(value)) ||
      fail(issues, path, `must be one of ${values.join(", ")}`),
  };
}

export function nullable<T>(schema: Schema<T>): Schema<T | null> & { readonly inner: Schema<T> } {
  return {
    inner: schema,
    check: (value, path, issues, fields) => value === null || schema.check(value, path, issues, fields),
  };
}

export function array<T>(
  item: Schema<T>,
  options: { readonly min?: number; readonly max?: number } = {},
): Schema<readonly T[]> & { readonly item: Schema<T> } {
  const min = options.min ?? 0;
  const max = options.max ?? 10_000;
  return {
    item,
    check: (value, path, issues, fields) => {
      if (!Array.isArray(value)) return fail(issues, path, "must be an array");
      if (value.length < min || value.length > max) {
        return fail(issues, path, `must have ${String(min)} to ${String(max)} items`);
      }
      let ok = true;
      value.forEach((entry, index) => {
        if (!item.check(entry, at(path, index), issues, fields)) ok = false;
      });
      return ok;
    },
  };
}

export function object<R extends Shape>(required: R): RequiredOnlySchema<R>;
export function object<R extends Shape, O extends Shape>(required: R, optional: O): ObjectSchema<R, O>;
export function object(required: Shape, optional: Shape = {}): ObjectSchema<Shape, Shape> {
  return {
    required,
    optional,
    check: (value, path, issues, fields) => {
      if (!isPlainObject(value)) return fail(issues, path, "must be an object");
      let ok = true;
      for (const [key, schema] of Object.entries(required)) {
        if (!Object.hasOwn(value, key)) ok = fail(issues, at(path, key), "is required");
        else if (!schema.check(value[key], at(path, key), issues, fields)) ok = false;
      }
      for (const [key, entry] of Object.entries(value)) {
        if (Object.hasOwn(required, key)) continue;
        const schema = Object.hasOwn(optional, key) ? optional[key] : undefined;
        if (!schema) {
          if (fields !== "open") ok = fail(issues, at(path, key), "unknown field");
        } else if (!schema.check(entry, at(path, key), issues, fields)) ok = false;
      }
      return ok;
    },
  };
}

type Variants = { readonly [tag: string]: ObjectSchema<Shape, Shape> };

type TaggedType<K extends string, V extends Variants> = {
  [N in keyof V & string]: Simplify<{ readonly [P in K]: N } & Infer<V[N]>>;
}[keyof V & string];

export function tagged<const K extends string, V extends Variants>(
  key: K,
  variants: V,
  newer?: Schema<unknown>,
): Schema<TaggedType<K, V>> & { readonly tag: K; readonly variants: V } {
  const tags = Object.keys(variants);
  return {
    tag: key,
    variants,
    check: (value, path, issues, fields) => {
      if (!isPlainObject(value)) return fail(issues, path, "must be an object");
      const tag = value[key];
      const variant = typeof tag === "string" && Object.hasOwn(variants, tag) ? variants[tag] : undefined;
      if (!variant && newer && fields === "open" && typeof tag === "string") return newer.check(value, path, issues, fields);
      if (!variant) return fail(issues, at(path, key), `must be one of ${tags.join(", ")}`);
      const rest = Object.fromEntries(Object.entries(value).filter(([field]) => field !== key));
      return variant.check(rest, path, issues, fields);
    },
  };
}

const MAX_JSON_DEPTH = 20;
const MAX_JSON_BYTES = 32_768;

export function jsonValueOf(maxBytes: number): Schema<unknown> & { readonly json: true } {
  return {
    json: true,
    check: (value, path, issues) => {
      if (!isJsonValue(value, 0)) {
        return fail(issues, path, `must be JSON nested at most ${String(MAX_JSON_DEPTH)} levels deep`);
      }
      let encoded: string;
      try {
        encoded = JSON.stringify(value);
      } catch {
        return fail(issues, path, "must be JSON");
      }
      const bytes = utf8Bytes(encoded);
      if (bytes > maxBytes) {
        return fail(issues, path, `must be at most ${String(maxBytes)} UTF-8 bytes, not ${String(bytes)}`);
      }
      return true;
    },
  };
}

export const jsonValue = jsonValueOf(MAX_JSON_BYTES);

export function jsonObjectOf(maxBytes: number): Schema<Record<string, unknown>> & { readonly json: true } {
  const inner = jsonValueOf(maxBytes);
  return {
    json: true,
    check: (value, path, issues, fields) => {
      if (!isPlainObject(value)) return fail(issues, path, "must be an object");
      return inner.check(value, path, issues, fields);
    },
  };
}

export const jsonObject = jsonObjectOf(MAX_JSON_BYTES);

function utf8Bytes(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

function isJsonValue(value: unknown, depth: number): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth >= MAX_JSON_DEPTH) return false;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index) || !isJsonValue(value[index], depth + 1)) return false;
    }
    return true;
  }
  if (!isPlainObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (!isJsonValue(value[key], depth + 1)) return false;
  }
  return true;
}
