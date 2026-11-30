import test from "node:test";
import assert from "node:assert/strict";
import { canonicalize, canonicalJson, canonicalHash } from "../src/canonical.js";

test("object keys are sorted recursively, arrays keep their order", () => {
  const data = { b: 1, a: { z: [3, { y: 1, x: 2 }, 1], c: null }, "": 0 };
  const result = canonicalize(data);
  assert.deepEqual(Object.keys(result), ["", "a", "b"]);
  assert.deepEqual(Object.keys(result.a), ["c", "z"]);
  assert.deepEqual(result.a.z, [3, { x: 2, y: 1 }, 1]);
  assert.deepEqual(Object.keys((result.a.z as any)[1]), ["x", "y"]);
});

test("the same data with shuffled keys gives identical text and hash", () => {
  const one = { x: { b: 1, a: [1, 2] }, y: "text" };
  const two = { y: "text", x: { a: [1, 2], b: 1 } };
  assert.equal(canonicalJson(one), canonicalJson(two));
  assert.equal(canonicalHash(one), canonicalHash(two));
  assert.notEqual(canonicalHash(one), canonicalHash({ ...one, y: "other" }));
});

test("the text is pretty printed with a trailing newline", () => {
  assert.equal(canonicalJson({ a: [1] }), '{\n  "a": [\n    1\n  ]\n}\n');
  assert.equal(canonicalJson(null), "null\n");
});

test("the input is not modified", () => {
  const data = { b: 1, a: 2 };
  canonicalize(data);
  assert.deepEqual(Object.keys(data), ["b", "a"]);
});
