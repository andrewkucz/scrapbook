import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

import type { JSONSchema } from "./index";

// ajv-formats is CommonJS; its default export arrives wrapped under some loaders.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => Ajv2020;

const ajv = addFormats(new Ajv2020({ allErrors: true, strict: false, validateFormats: true }));
const cache = new WeakMap<object, ReturnType<Ajv2020["compile"]>>();

export type InputIssue = { path: string; message: string };

/**
 * Checks an action input against its JSON Schema. OpenAPI 3.0 keywords Ajv doesn't know
 * (`nullable`, `example`) are ignored rather than rejected.
 */
export function validateActionInput(schema: JSONSchema, input: unknown): InputIssue[] {
  let validate = cache.get(schema);
  if (!validate) {
    validate = ajv.compile(schema);
    cache.set(schema, validate);
  }
  if (validate(input)) return [];
  return (validate.errors ?? []).map((e) => {
    const missing =
      e.keyword === "required"
        ? (e.params as { missingProperty?: string }).missingProperty
        : undefined;
    const path = [e.instancePath.replace(/^\//, "").replaceAll("/", "."), missing]
      .filter(Boolean)
      .join(".");
    return { path, message: missing ? "is required" : (e.message ?? "is invalid") };
  });
}
