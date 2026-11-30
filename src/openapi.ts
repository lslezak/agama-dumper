import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import fs from "node:fs";

import { warn } from "./log.js";
import { canonicalHash } from "./canonical.js";

// how long is the downloaded OpenAPI file valid
const CACHE_MAX_AGE_MS = 60 * 60 * 1000;

// download the OpenAPI file from an URL, use a local cache, resolves to the local file name
async function cachedDownload(apiUrl: string): Promise<string> {
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  const cacheDir = path.join(cacheHome, "agama-dumper");
  const hash = crypto.createHash("sha256").update(apiUrl).digest("hex").slice(0, 16);
  const cacheFile = path.join(cacheDir, `${hash}.json`);

  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(cacheFile);
  } catch {
    // not cached yet
  }

  if (stat && Date.now() - stat.mtimeMs < CACHE_MAX_AGE_MS) {
    warn(`Using cached ${apiUrl} (${cacheFile})`);
    return cacheFile;
  }

  warn(`Downloading ${apiUrl}`);
  try {
    const res = await fetch(apiUrl);
    if (!res.ok) throw new Error(`HTTP code ${res.status}`);
    const body = await res.text();
    // check that it is a valid JSON before caching it
    JSON.parse(body);

    fs.mkdirSync(cacheDir, { recursive: true });
    // write atomically, do not leave a partial file in the cache
    const tmpFile = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, body);
    fs.renameSync(tmpFile, cacheFile);
    return cacheFile;
  } catch (error) {
    if (stat) {
      warn(`WARNING: Download of ${apiUrl} failed (${error}), using the outdated cache`);
      return cacheFile;
    }
    throw new Error(`Cannot download ${apiUrl}: ${error}`);
  }
}

// Returns the list of OpenAPI files to read. The source is an URL (downloaded and cached), a
// directory with *.json files or a single JSON file.
export async function openAPIFiles(source: string): Promise<string[]> {
  if (/^https?:\/\//.test(source)) {
    return [await cachedDownload(source)];
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(source);
  } catch (error) {
    throw new Error(`Cannot read the OpenAPI source ${source}: ${error}`);
  }

  if (stat.isFile()) {
    return [source];
  }

  // sort the files to get a stable output
  return fs
    .globSync("*.json", { cwd: source })
    .sort()
    .map((f) => path.join(source, f));
}

export interface OpenAPIDocuments {
  files: string[];
  documents: any[];
}

// read and parse the OpenAPI documents
export async function readOpenAPI(source: string): Promise<OpenAPIDocuments> {
  const files = await openAPIFiles(source);
  if (files.length === 0) {
    throw new Error(`No OpenAPI *.json file found in ${source}`);
  }

  const documents = files.map((file) => JSON.parse(fs.readFileSync(file, "utf-8")));
  return { files, documents };
}

// The information about the OpenAPI document(s) stored in the dump metadata. The hash is computed
// from the canonical JSON so it does not depend on the formatting or the key order.
export function openAPIInfo(source: string, documents: any[]) {
  return {
    version: documents[0]?.info?.version,
    sha256: canonicalHash(documents.length === 1 ? documents[0] : documents),
    source,
  };
}
