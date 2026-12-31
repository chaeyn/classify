export type ElicitationOptionValue = string | number | boolean;

export interface ElicitationFieldOption {
  readonly value: ElicitationOptionValue;
  readonly label: string;
}

export type ElicitationFieldKind = 'string' | 'number' | 'boolean' | 'select';

export interface ElicitationField {
  readonly key: string;
  readonly kind: ElicitationFieldKind;
  readonly title: string | null;
  readonly description: string | null;
  readonly required: boolean;
  readonly minLength: number | null;
  readonly maxLength: number | null;
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly integer: boolean;
  readonly options: readonly ElicitationFieldOption[];
}

export type ElicitationForm =
  | { readonly ok: true; readonly fields: readonly ElicitationField[] }
  | { readonly ok: false };

export type ElicitationFormValues = Readonly<Record<string, string | boolean>>;

export type ElicitationFieldError =
  | { readonly code: 'required'; readonly field: string }
  | { readonly code: 'number'; readonly field: string }
  | { readonly code: 'integer'; readonly field: string }
  | { readonly code: 'minimum'; readonly field: string; readonly min: number }
  | { readonly code: 'maximum'; readonly field: string; readonly max: number }
  | { readonly code: 'minLength'; readonly field: string; readonly min: number }
  | { readonly code: 'maxLength'; readonly field: string; readonly max: number };

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function supportedType(type: string): type is 'string' | 'number' | 'integer' | 'boolean' {
  return type === 'string' || type === 'number' || type === 'integer' || type === 'boolean';
}

function typeOf(
  field: Record<string, unknown>,
): 'string' | 'number' | 'integer' | 'boolean' | null {
  const raw = field['type'];
  if (typeof raw === 'string') return supportedType(raw) ? raw : null;
  if (Array.isArray(raw)) {
    const names = raw.filter(
      (item): item is 'string' | 'number' | 'integer' | 'boolean' =>
        typeof item === 'string' && supportedType(item),
    );
    if (names.length === 1) return names[0] ?? null;
    if (names.includes('string')) return 'string';
    if (names.includes('number')) return 'number';
    if (names.includes('integer')) return 'integer';
    if (names.includes('boolean')) return 'boolean';
  }
  return null;
}

function optionValue(value: unknown): ElicitationOptionValue | null {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function parseOptions(
  field: Record<string, unknown>,
): readonly ElicitationFieldOption[] | 'invalid' | null {
  if (Array.isArray(field['enum'])) {
    if (field['enum'].length === 0) return 'invalid';
    const options: ElicitationFieldOption[] = [];
    for (const raw of field['enum']) {
      const value = optionValue(raw);
      if (value === null) return 'invalid';
      options.push({ value, label: String(value) });
    }
    return options;
  }
  if (Array.isArray(field['oneOf'])) {
    if (field['oneOf'].length === 0) return 'invalid';
    const options: ElicitationFieldOption[] = [];
    for (const entry of field['oneOf']) {
      const record = recordOf(entry);
      if (record === null || !Object.hasOwn(record, 'const')) return 'invalid';
      const value = optionValue(record['const']);
      if (value === null) return 'invalid';
      options.push({ value, label: nonEmptyString(record['title']) ?? String(value) });
    }
    return options;
  }
  return null;
}

function parseField(key: string, raw: unknown, required: boolean): ElicitationField | null {
  const field = recordOf(raw);
  if (field === null) return null;
  const title = nonEmptyString(field['title']);
  const description = nonEmptyString(field['description']);
  const base = {
    key,
    title,
    description,
    required,
    minLength: null,
    maxLength: null,
    minimum: null,
    maximum: null,
    integer: false,
    options: [] as readonly ElicitationFieldOption[],
  };
  const options = parseOptions(field);
  if (options === 'invalid') return null;
  if (options !== null) return { ...base, kind: 'select', options };
  const type = typeOf(field);
  if (type === 'string') {
    return {
      ...base,
      kind: 'string',
      minLength: finiteNumber(field['minLength']),
      maxLength: finiteNumber(field['maxLength']),
    };
  }
  if (type === 'number' || type === 'integer') {
    return {
      ...base,
      kind: 'number',
      integer: type === 'integer',
      minimum: finiteNumber(field['minimum']),
      maximum: finiteNumber(field['maximum']),
    };
  }
  if (type === 'boolean') return { ...base, kind: 'boolean' };
  return null;
}

export function parseElicitationSchema(raw: Record<string, unknown>): ElicitationForm {
  if (raw['type'] !== 'object') return { ok: false };
  const properties = recordOf(raw['properties']);
  if (properties === null) return { ok: false };
  const required: string[] = [];
  const rawRequired = raw['required'];
  if (rawRequired !== undefined) {
    if (!Array.isArray(rawRequired)) return { ok: false };
    for (const key of rawRequired) {
      if (typeof key !== 'string' || !Object.hasOwn(properties, key)) return { ok: false };
      required.push(key);
    }
  }
  const requiredKeys = new Set(required);
  const fields: ElicitationField[] = [];
  for (const [key, value] of Object.entries(properties)) {
    const field = parseField(key, value, requiredKeys.has(key));
    if (field === null) return { ok: false };
    fields.push(field);
  }
  return { ok: true, fields };
}

export function initialElicitationValues(
  fields: readonly ElicitationField[],
): ElicitationFormValues {
  const values: Record<string, string | boolean> = {};
  for (const field of fields) values[field.key] = field.kind === 'boolean' ? false : '';
  return values;
}

export function validateElicitationValues(
  fields: readonly ElicitationField[],
  values: ElicitationFormValues,
): {
  readonly content: Record<string, unknown>;
  readonly errors: Readonly<Record<string, ElicitationFieldError>>;
} {
  const content: Record<string, unknown> = {};
  const errors: Record<string, ElicitationFieldError> = {};
  for (const field of fields) {
    const label = field.title ?? field.key;
    const value = values[field.key];
    if (field.kind === 'boolean') {
      const checked = value === true;
      if (field.required || checked) content[field.key] = checked;
      continue;
    }
    const raw = typeof value === 'string' ? value : '';
    if (field.kind === 'select') {
      if (raw === '') {
        if (field.required) errors[field.key] = { code: 'required', field: label };
        continue;
      }
      const option = field.options[Number(raw)];
      if (option === undefined) {
        if (field.required) errors[field.key] = { code: 'required', field: label };
        continue;
      }
      content[field.key] = option.value;
      continue;
    }
    if (field.kind === 'string') {
      if (raw === '') {
        if (field.required) errors[field.key] = { code: 'required', field: label };
        continue;
      }
      if (field.minLength !== null && raw.length < field.minLength) {
        errors[field.key] = { code: 'minLength', field: label, min: field.minLength };
        continue;
      }
      if (field.maxLength !== null && raw.length > field.maxLength) {
        errors[field.key] = { code: 'maxLength', field: label, max: field.maxLength };
        continue;
      }
      content[field.key] = raw;
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (field.required) errors[field.key] = { code: 'required', field: label };
      continue;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      errors[field.key] = { code: 'number', field: label };
      continue;
    }
    if (field.integer && !Number.isSafeInteger(parsed)) {
      errors[field.key] = { code: 'integer', field: label };
      continue;
    }
    if (field.minimum !== null && parsed < field.minimum) {
      errors[field.key] = { code: 'minimum', field: label, min: field.minimum };
      continue;
    }
    if (field.maximum !== null && parsed > field.maximum) {
      errors[field.key] = { code: 'maximum', field: label, max: field.maximum };
      continue;
    }
    content[field.key] = parsed;
  }
  return { content, errors };
}
