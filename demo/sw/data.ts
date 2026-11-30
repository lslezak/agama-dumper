import type { DumpData } from "./routing.js";

// one dataset in the index: the content of its meta.json (see the dumper)
export interface DatasetInfo {
  id: string;
  title?: string;
  languages: string[];
  [key: string]: unknown;
}

// The loader of the recorded data. The files are fetched when needed and kept in memory, a failed
// request is not remembered so the next request tries again.
export class DumpLoader {
  private cache = new Map<string, Promise<any>>();

  // base: the URL of the directory with the datasets (demo/data/), the files get the "?v=" query with
  // the build id so a new deployment never uses outdated files from the HTTP cache
  constructor(
    private base: URL,
    private buildId: string,
    private fetchFn: typeof fetch = (...args) => fetch(...args)
  ) {}

  private json(file: string): Promise<any> {
    let result = this.cache.get(file);
    if (!result) {
      const url = new URL(file, this.base);
      url.searchParams.set("v", this.buildId);

      result = this.fetchFn(url.toString()).then((response) => {
        if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
        return response.json();
      });
      this.cache.set(file, result);
      result.catch(() => this.cache.delete(file));
    }
    return result;
  }

  // the list of the datasets, the first one is the default
  async index(): Promise<DatasetInfo[]> {
    const index = await this.json("index.json");
    if (!Array.isArray(index) || index.length === 0) throw new Error("index.json: no datasets");
    return index;
  }

  async load(dataset: string, language: string): Promise<DumpData> {
    // the names are used in URLs, allow only what the dumper writes
    for (const name of [dataset, language]) {
      if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`Invalid name: ${name}`);
    }

    const [common, localized] = await Promise.all([
      this.json(`${dataset}/dump.json`),
      this.json(`${dataset}/dump-${language}.json`),
    ]);
    return { common, localized };
  }
}
