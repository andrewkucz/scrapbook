/**
 * JSONata mappings (stack.md): config that turns one shape into another, e.g. a record into
 * an action input. Expressions are data, so they're compiled and checked on save.
 */
import jsonata from "jsonata";

import type { JSONSchema } from "./index";

export class MappingError extends Error {
  constructor(
    message: string,
    readonly position?: number,
  ) {
    super(message);
    this.name = "MappingError";
  }
}

type JsonataError = { message?: string; position?: number; token?: string };

function toMappingError(e: unknown): MappingError {
  const err = e as JsonataError;
  return new MappingError(err.message ?? String(e), err.position);
}

/** Throws a `MappingError` (with the character position) when the expression doesn't parse. */
export function compileMapping(expr: string): jsonata.Expression {
  try {
    return jsonata(expr);
  } catch (e) {
    throw toMappingError(e);
  }
}

/**
 * Evaluates `expr` against `input`. The result is plain JSON (JSONata sequences and
 * `undefined` become arrays and `null`). Runtime errors throw `MappingError`.
 */
export async function evaluateMapping(
  expr: string,
  input: unknown,
  opts: { timeoutMs?: number } = {},
): Promise<unknown> {
  const compiled = compileMapping(expr);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      compiled.evaluate(input),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new MappingError("The mapping took too long")),
          opts.timeoutMs ?? 2_000,
        );
      }),
    ]);
    return result === undefined ? null : (JSON.parse(JSON.stringify(result)) as unknown);
  } catch (e) {
    throw e instanceof MappingError ? e : toMappingError(e);
  } finally {
    clearTimeout(timer);
  }
}

const URL_NAMES = /^(url|link|href|uri|source|source_?url|page_?url)$/i;

/**
 * A starting mapping for an action input: URL-like properties take the context's `url`,
 * other required properties are left as `null` for the user to fill in.
 */
export function suggestMapping(input: JSONSchema): string {
  const properties = (input.properties ?? {}) as Record<string, JSONSchema>;
  const required = new Set((input.required ?? []) as string[]);
  const lines: string[] = [];
  for (const [name, schema] of Object.entries(properties)) {
    const isUrl = URL_NAMES.test(name) || schema.format === "uri";
    if (isUrl && (schema.type === "string" || schema.type === undefined)) {
      lines.push(`  ${JSON.stringify(name)}: url`);
    } else if (required.has(name)) {
      lines.push(`  ${JSON.stringify(name)}: null`);
    }
  }
  return lines.length ? `{\n${lines.join(",\n")}\n}` : "{}";
}
