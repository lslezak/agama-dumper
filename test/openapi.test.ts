import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openAPIFiles, readOpenAPI, openAPIInfo } from "../src/openapi.js";
import { PRIVATE_ENDPOINTS } from "../src/private-endpoints.js";

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agama-dumper-test-"));
}

test("a single file is accepted", async () => {
  const dir = tmpdir();
  const file = path.join(dir, "api.json");
  fs.writeFileSync(file, JSON.stringify({ info: { version: "1" }, paths: {} }));
  assert.deepEqual(await openAPIFiles(file), [file]);
});

test("a directory gives the sorted *.json files", async () => {
  const dir = tmpdir();
  for (const name of ["b.json", "a.json", "c.txt"]) fs.writeFileSync(path.join(dir, name), "{}");
  assert.deepEqual(await openAPIFiles(dir), [path.join(dir, "a.json"), path.join(dir, "b.json")]);
});

test("a missing source and an empty directory are errors", async () => {
  await assert.rejects(openAPIFiles("/nonexistent/openapi.json"), /Cannot read the OpenAPI source/);
  await assert.rejects(readOpenAPI(tmpdir()), /No OpenAPI/);
});

test("the document hash does not depend on formatting or key order", async () => {
  const dir = tmpdir();
  const one = path.join(dir, "one.json");
  const two = path.join(dir, "two.json");
  fs.writeFileSync(
    one,
    JSON.stringify({ info: { version: "0.1.0" }, paths: { "/a": {}, "/b": {} } })
  );
  fs.writeFileSync(
    two,
    JSON.stringify({ paths: { "/b": {}, "/a": {} }, info: { version: "0.1.0" } }, null, 4)
  );

  const a = openAPIInfo(one, (await readOpenAPI(one)).documents);
  const b = openAPIInfo(two, (await readOpenAPI(two)).documents);
  assert.equal(a.sha256, b.sha256);
  assert.equal(a.version, "0.1.0");

  fs.writeFileSync(two, JSON.stringify({ info: { version: "0.1.0" }, paths: { "/c": {} } }));
  assert.notEqual(openAPIInfo(two, (await readOpenAPI(two)).documents).sha256, a.sha256);
});

test("the private endpoints are paths below /api/private", () => {
  assert.ok(PRIVATE_ENDPOINTS.some((e) => e.path === "/api/private/storage_model"));
  for (const endpoint of PRIVATE_ENDPOINTS)
    assert.match(endpoint.path, /^\/api\/private\/[a-z_]+$/);
});
