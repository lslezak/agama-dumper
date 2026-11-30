#! /usr/bin/env node

import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";

import { program } from "commander";
import { question } from "readline-sync";

import { warn } from "./log.js";
import { canonicalJson } from "./canonical.js";
import { normalizeDumps } from "./normalize.js";
import { readOpenAPI, openAPIInfo } from "./openapi.js";
import { PRIVATE_ENDPOINTS } from "./private-endpoints.js";
import { isIdle, waitForIdle } from "./idle.js";

// the default OpenAPI specification
const DEFAULT_API_URL = "https://agama-project.github.io/openapi/nightly/openapi-full.json";

// define command line arguments
program
  .description("Dump the current Agama REST API data")
  .option(
    "-a, --api <dir|url>",
    "Agama OpenAPI specification: a JSON file, a directory with *.json files or an URL of a JSON file (downloaded files are cached for 1 hour)",
    DEFAULT_API_URL
  )
  .option("-d, --debug", "Enable debugging")
  .option("-u, --url <url>", "Agama server URL", "https://agama.local")
  .option("-p, --password <password>", "Agama login password")
  .option(
    "-o, --output <dir>",
    "Output directory for the dump files, one directory is one dataset",
    "dump/tumbleweed"
  )
  .option(
    "--id <id>",
    "Dataset identifier stored in meta.json (default: the output directory name)"
  )
  .option(
    "--title <text>",
    "Dataset title stored in meta.json (default: the selected product name)"
  );

program.parse();
const options = program.opts();

// read the password from terminal if not specified from command line
if (!options.password) {
  options.password = question(`Enter login password for Agama at ${options.url}: `, {
    // do not print the entered password in the terminal
    hideEchoBack: true,
    mask: "",
  });
}

// helper function, login to Agama, resolves to the Agama authentication token
async function login(url: string, password: string): Promise<string> {
  const downloader = url.startsWith("https://") ? https : http;
  const loginData = JSON.stringify({ password });

  const httpOptions = {
    // ignore HTTPS errors (self-signed certificate)
    rejectUnauthorized: false,
    headers: {
      "Content-Type": "application/json",
    },
    method: "POST",
  };

  return new Promise((resolve, reject) => {
    const chunks: any[] = [];
    const req = downloader.request(url + "/api/auth", httpOptions, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (res.statusCode !== 200) {
          reject("Login failed");
        } else {
          try {
            const data = JSON.parse(chunks.join(""));
            if (!data.token) {
              reject("Login failed: no token in the response");
            } else {
              resolve(data.token);
            }
          } catch (e) {
            reject("Login failed: invalid response");
          }
        }
      });
    });

    req.on("error", (e) => {
      reject(e.message);
    });

    // write request body
    req.write(loginData);
    req.end();
  });
}

async function api(url: string, token: string): Promise<any> {
  const downloader = url.startsWith("https://") ? https : http;
  const httpOptions = {
    // ignore HTTPS errors (self-signed certificate)
    rejectUnauthorized: false,
    headers: {
      authorization: "Bearer " + token,
    },
  };

  return new Promise((resolve, reject) => {
    const chunks: any[] = [];
    const req = downloader.get(url, httpOptions, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (res.statusCode === 404) {
          // e.g. no proposal exists yet, it is a valid state
          warn(`Not found: ${url}`);
          resolve(null);
        } else if (res.statusCode !== 200) {
          if (options.debug) warn(`HTTP code ${res.statusCode}, response: ${chunks.join("")}`);
          reject("Download failed");
        } else {
          // the header might contain parameters, e.g. "application/json; charset=utf-8"
          if (res.headers["content-type"]?.startsWith("application/json")) {
            try {
              resolve(JSON.parse(chunks.join("")));
            } catch (e) {
              reject(`Invalid JSON received from ${url}`);
            }
          } else {
            warn(`Ignoring ${res.headers["content-type"]} content`);
            resolve(null);
          }
        }
      });
    });

    req.on("error", (e) => {
      reject(e.message);
    });
  });
}

// check the downloaded data
function sanityCheck(data: any) {
  const config = data["/api/config"];
  if (!config || !config.product) {
    warn(
      "WARNING: No product is selected, some settings (storage, software) depend on selected product."
    );
  } else if (data["/api/private/storage_model"] === null) {
    warn("WARNING: No storage model, the storage pages of the web UI will not work in the demo.");
  }
}

// the paths returning localized data (i.e. depending on the current UI language) are marked
// in the OpenAPI data with this vendor flag
function isTranslated(pathItem: any): boolean {
  return pathItem["x-agama-translated"] === true || pathItem.get?.["x-agama-translated"] === true;
}

// Paths with parameters, it returns the list of parameter values for the given path. The values
// are read from the (already downloaded) data of the given language.
const pathParameters: Record<string, (data: any) => string[]> = {
  // only the licenses referenced by a product
  "/api/licenses/{id}": (data) => {
    const system = data["/api/system"];
    const used = new Set<string>((system?.products || []).flatMap((p: any) => p.licenses || []));
    return (system?.licenses || []).map((l: any) => l.id).filter((id: string) => used.has(id));
  },
};

// expand a path with parameter, resolves to the list of concrete paths
function expandPath(name: string, data: any): string[] {
  const values = pathParameters[name];
  if (!values) {
    warn(`Skipping ${name}: unknown parameter values`);
    return [];
  }
  return values(data).map((value) => name.replace(/\{[^}]+\}/, encodeURIComponent(value)));
}

// download a path and store the result in the target object
async function apiDownload(url: string, apiPath: string, token: string, target: any) {
  warn(`Downloading ${apiPath}`);
  // remove trailing slash from the path
  const requestPath = apiPath.replace(/\/$/, "");
  const res = await api(url + requestPath, token);
  target[requestPath] = res;
}

// run an installer action, see the POST /api/action in the OpenAPI specification
async function runAction(url: string, token: string, action: any) {
  const downloader = url.startsWith("https://") ? https : http;
  const httpOptions = {
    // ignore HTTPS errors (self-signed certificate)
    rejectUnauthorized: false,
    headers: {
      "Content-Type": "application/json",
      authorization: "Bearer " + token,
    },
    method: "POST",
  };

  return new Promise((resolve, reject) => {
    const chunks: any[] = [];
    const req = downloader.request(url + "/api/action", httpOptions, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          if (options.debug) warn(`HTTP code ${res.statusCode}, response: ${chunks.join("")}`);
          reject("Running the action failed");
        } else {
          resolve(null);
        }
      });
    });
    req.on("error", (e) => {
      reject(e.message);
    });

    // write request body
    req.write(JSON.stringify(action));
    req.end();
  });
}

function switchLanguage(url: string, token: string, language: string) {
  return runAction(url, token, { configureL10n: { locale: language } });
}

// wait until Agama has finished all running calculations, see waitForIdle()
const waitUntilIdle = (url: string, token: string) =>
  waitForIdle(() => api(url + "/api/status", token));

// how many times is a language recorded again if Agama became busy while downloading
const MAX_RECORD_ATTEMPTS = 3;

// download the translated paths for all supported languages, resolves to an object
// with the data for each language
async function localizedPaths(
  url: string,
  token: string,
  localized: string[],
  localizedTemplates: string[]
) {
  const apiPath = "/languages.json";
  warn(`Downloading ${apiPath}`);
  const languages = await api(url + apiPath, token);

  if (!languages) {
    warn("No languages found, skipping localized paths");
    return {};
  }

  // remember the original language to restore it at the end
  const system = await api(url + "/api/system", token);
  const originalLanguage: string | undefined = system?.l10n?.locale;
  const result: Record<string, any> = {};

  try {
    for (const language in languages) {
      const [lang, country] = language.split("-", 2);
      // the country part is optional
      const uiLanguage = (country ? lang + "_" + country.toUpperCase() : lang) + ".UTF-8";
      warn("Switching UI language to " + uiLanguage);
      await switchLanguage(url, token, uiLanguage);

      for (let attempt = 1; ; attempt++) {
        // changing the language triggers a new calculation (e.g. the software proposal)
        await waitUntilIdle(url, token);

        const langData: any = {};
        for (const localizedPath of localized) {
          await apiDownload(url, localizedPath, token, langData);
        }

        for (const template of localizedTemplates) {
          for (const expanded of expandPath(template, langData)) {
            await apiDownload(url, expanded, token, langData);
          }
        }

        // Agama must not have started another calculation while downloading
        if (isIdle(await api(url + "/api/status", token))) {
          result[language] = langData;
          break;
        }

        if (attempt >= MAX_RECORD_ATTEMPTS) {
          throw new Error(`Agama was busy while recording ${uiLanguage}, giving up`);
        }
        warn(`Agama became busy while recording ${uiLanguage}, recording it again`);
      }
    }
  } finally {
    if (originalLanguage) {
      warn("Restoring UI language to " + originalLanguage);
      try {
        await switchLanguage(url, token, originalLanguage);
      } catch (error) {
        // do not hide the original error (if any)
        warn(`WARNING: Cannot restore the UI language: ${error}`);
      }
    } else {
      warn("WARNING: Original UI language unknown, not restoring it.");
    }
  }

  return result;
}

// save the data as a canonical JSON file (sorted keys, 2 spaces indentation)
function saveJson(file: string, data: any) {
  warn(`Writing ${file}`);
  fs.writeFileSync(file, canonicalJson(data));
}

// the language tag used by the web UI ("en-US") from the locale used by the API ("en_US.UTF-8")
function languageFromLocale(locale: string | undefined): string | undefined {
  return locale?.split(".")[0].replace("_", "-");
}

// the rules which are expected to match in a recording from a VM, a rule which matches nothing is
// reported (the Agama data format might have changed)
const EXPECTED_NORMALIZATIONS = [
  "hardware.cpu",
  "hardware.model",
  "macAddress",
  "udevIds",
  "ip.addresses",
  "storage.sid",
  "drive.model",
];

// the title of the dataset: the name of the selected product
function defaultTitle(data: any, language: any, id: string): string {
  const productId = data["/api/config"]?.product?.id;
  const product = language?.["/api/system"]?.products?.find((p: any) => p.id === productId);
  return product?.name || productId || id;
}

async function dump(source: string, baseUrl: string, password: string, outputDir: string) {
  // remove trailing slashes to avoid double slashes in the requests
  const url = baseUrl.replace(/\/+$/, "");
  const token = await login(url, password);
  const { files, documents } = await readOpenAPI(source);
  // do not record the data while Agama is calculating something
  await waitUntilIdle(url, token);
  const data: any = {};
  // paths with translated data, downloaded separately for each language
  const localized: string[] = [];
  // the same, but paths with parameters
  const localizedTemplates: string[] = [];

  // the language active at the start, the language independent data is recorded in this language
  const system = await api(url + "/api/system", token);
  const defaultLanguage = languageFromLocale(system?.l10n?.locale);

  for (const apiData of documents) {
    const paths = apiData.paths || {};
    for (const name in paths) {
      if (!paths[name].get) continue;

      // not a data path, it only checks the login session
      if (name === "/api/auth") continue;

      if (name.includes("{")) {
        // paths with parameters need special handling
        if (isTranslated(paths[name])) {
          localizedTemplates.push(name);
        } else {
          warn(`Skipping ${name}`);
        }
      } else if (isTranslated(paths[name])) {
        localized.push(name);
      } else {
        await apiDownload(url, name, token, data);
      }
    }
  }

  // the endpoints which are not in the OpenAPI specification
  for (const endpoint of PRIVATE_ENDPOINTS) {
    if (endpoint.localized) {
      localized.push(endpoint.path);
    } else {
      await apiDownload(url, endpoint.path, token, data);
    }
  }

  const translated = await localizedPaths(url, token, localized, localizedTemplates);

  // normalize the machine specific values, process the files in a stable order
  const languages = Object.keys(translated).sort();
  const dumps: Record<string, any> = { "dump.json": data };
  for (const language of languages) {
    // the language comes from the server, do not allow path separators in the file name
    const safeName = language.replace(/[^A-Za-z0-9_-]/g, "_");
    dumps[`dump-${safeName}.json`] = translated[language];
  }

  const normalized = normalizeDumps(dumps);
  for (const [rule, count] of Object.entries(normalized.report).sort()) {
    warn(`Normalized ${rule}: ${count} replacement(s)`);
  }
  for (const rule of EXPECTED_NORMALIZATIONS) {
    if (!normalized.report[rule]) warn(`WARNING: the normalization rule "${rule}" did not match`);
  }

  const id = options.id || path.basename(path.resolve(outputDir));
  const meta = {
    id,
    title:
      options.title ||
      defaultTitle(
        normalized.dumps["dump.json"],
        normalized.dumps[`dump-${defaultLanguage}.json`],
        id
      ),
    defaultLanguage,
    openapi: openAPIInfo(source, documents),
    languages,
  };

  // never write a recording of a busy Agama (this should not happen, see waitForIdle())
  const busy = Object.keys(normalized.dumps).filter(
    (name) => !isIdle(normalized.dumps[name]["/api/status"])
  );
  if (busy.length > 0) {
    throw new Error(`The recorded data is incomplete, Agama was busy: ${busy.join(", ")}`);
  }

  fs.mkdirSync(outputDir, { recursive: true });
  for (const name of Object.keys(normalized.dumps)) {
    saveJson(path.join(outputDir, name), normalized.dumps[name]);
  }
  saveJson(path.join(outputDir, "meta.json"), meta);

  sanityCheck(normalized.dumps["dump.json"]);
}

// await cannot be used at the top level, define an anonymous async function and execute it
(async () => {
  try {
    await dump(options.api, options.url, options.password, options.output);
  } catch (error) {
    warn(String(error));
    if (options.debug) {
      // print debug backtrace
      throw new Error("Agama dump failed", { cause: error });
    } else {
      process.exit(1);
    }
  }
})();
