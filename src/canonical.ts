import crypto from "node:crypto";

// Canonical JSON: object keys are sorted recursively, arrays keep their order. The server does not
// return the keys in a stable order, sorting them makes two recordings of the same data identical.
export function canonicalize<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(canonicalize) as T;
  }

  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      result[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return result as T;
  }

  return value;
}

// The canonical pretty printed JSON text (2 spaces indentation, trailing newline), used for the
// dump files.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value), null, 2) + "\n";
}

// SHA-256 (hex) of the canonical compact JSON text, e.g. to identify an OpenAPI document
export function canonicalHash(value: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalize(value)))
    .digest("hex");
}
