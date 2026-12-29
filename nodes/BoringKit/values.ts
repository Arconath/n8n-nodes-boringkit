import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';

/** A field holds a value the tool cannot use. Nothing has been sent or charged. */
export class FieldError extends Error {}

/** The text a user reads for a missing value; expressions that find nothing give undefined. */
export function requireValue(value: unknown, label: string): NonNullable<unknown> {
  if (value === undefined || value === null || (typeof value === 'string' && value === '')) {
    throw new FieldError(`"${label}" is empty. Fill it in, or check that its expression finds a value.`);
  }
  return value;
}

export function toText(value: unknown, label: string): string {
  const present = requireValue(value, label);
  if (typeof present === 'object' || typeof present === 'function') {
    throw new FieldError(`"${label}" must be text, but its value is an object or a list.`);
  }
  const text = String(present);
  if (!text.trim()) {
    throw new FieldError(`"${label}" is empty. Fill it in, or check that its expression finds a value.`);
  }
  return text;
}

export function toNumber(value: unknown, label: string): number {
  const present = requireValue(value, label);
  const parsed = typeof present === 'string' && present.trim() ? Number(present) : present;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    throw new FieldError(`"${label}" must be a number.`);
  }
  return parsed;
}

function toBoolean(value: unknown, label: string): boolean {
  const present = requireValue(value, label);
  if (present === true || present === 'true') return true;
  if (present === false || present === 'false') return false;
  throw new FieldError(`"${label}" must be true or false.`);
}

function toChoice(value: unknown, field: INodeProperties): string {
  const chosen = String(requireValue(value, field.displayName));
  const options = (field.options ?? []) as INodePropertyOptions[];
  if (!options.some((option) => option.value === chosen)) {
    const allowed = options.map((option) => JSON.stringify(option.value)).join(', ');
    throw new FieldError(`"${field.displayName}" must be one of ${allowed}.`);
  }
  return chosen;
}

/**
 * An expression can return any type, while the API accepts only the declared one.
 * Convert what is unambiguous and name the field for everything else.
 */
export function readField(value: unknown, field: INodeProperties): unknown {
  if (field.typeOptions?.multipleValues) {
    return (Array.isArray(value) ? value : [value]).map((entry) => toText(entry, field.displayName));
  }
  switch (field.type) {
    case 'number':
      return toNumber(value, field.displayName);
    case 'boolean':
      return toBoolean(value, field.displayName);
    case 'options':
      return toChoice(value, field);
    default:
      return toText(value, field.displayName);
  }
}
