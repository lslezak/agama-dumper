// Helpers for reading an OpenAPI 3.1 document (JSON schemas with local $refs) and the type of the
// "contract": the facts about the Agama API which the demo and the dumper depend on, see
// SPECIFICATION.md section 9.1 (check V5).

// A fact which the code relies on and which is not visible in the recorded data. It is declared next
// to the code which depends on it. check() returns undefined if the fact holds in the OpenAPI
// document, otherwise a text which says what is different.
export interface Assumption {
  description: string;
  check(openapi: any): string | undefined;
}

const isObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Follows the local references ("#/components/schemas/X") of a schema. A reference which cannot
// be resolved (or a loop of references) gives undefined.
export function resolve(openapi: any, schema: unknown): any {
  const seen = new Set<string>();
  let current = schema;

  while (isObject(current) && typeof current.$ref === "string") {
    const ref: string = current.$ref;
    if (seen.has(ref) || !ref.startsWith("#/")) return undefined;
    seen.add(ref);

    current = ref
      .slice(2)
      .split("/")
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce((node: any, key: string) => node?.[key], openapi);
  }

  return current;
}

export function hasOperation(openapi: any, path: string, method: string): boolean {
  return isObject(openapi?.paths?.[path]?.[method.toLowerCase()]);
}

// the schema of the (JSON) response of an operation, undefined if there is none
export function responseSchema(openapi: any, path: string, method = "get", status = "200"): any {
  const response = resolve(openapi, openapi?.paths?.[path]?.[method]?.responses?.[status]);
  return response?.content?.["application/json"]?.schema;
}

// the schema of the (JSON) request body of an operation
export function requestSchema(openapi: any, path: string, method: string): any {
  const body = resolve(openapi, openapi?.paths?.[path]?.[method.toLowerCase()]?.requestBody);
  return body?.content?.["application/json"]?.schema;
}

// The schema of the property of an object schema. The schema can be a reference and the property
// can be in any of the alternatives (oneOf, anyOf, allOf). Undefined if there is no such property.
export function findProperty(openapi: any, schema: unknown, name: string, depth = 0): any {
  const resolved = resolve(openapi, schema);
  if (!isObject(resolved) || depth > 8) return undefined;

  if (isObject(resolved.properties) && name in resolved.properties)
    return resolved.properties[name];

  for (const key of ["allOf", "oneOf", "anyOf"]) {
    for (const alternative of resolved[key] ?? []) {
      const found = findProperty(openapi, alternative, name, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

// true if the schema allows a value of the type, e.g. "string" (also in alternatives and in
// the list form type: ["string", "null"])
export function allowsType(openapi: any, schema: unknown, type: string, depth = 0): boolean {
  const resolved = resolve(openapi, schema);
  if (!isObject(resolved) || depth > 8) return false;

  if (resolved.type === type || (Array.isArray(resolved.type) && resolved.type.includes(type))) {
    return true;
  }
  return ["allOf", "oneOf", "anyOf"].some((key) =>
    (resolved[key] ?? []).some((alternative: unknown) =>
      allowsType(openapi, alternative, type, depth + 1)
    )
  );
}

// true if the properties are in the schema of the object, e.g. ["progresses", "tasks"]
export function missingProperties(openapi: any, schema: unknown, names: string[]): string[] {
  return names.filter((name) => findProperty(openapi, schema, name) === undefined);
}
