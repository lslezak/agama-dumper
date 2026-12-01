import fs from "node:fs";
import http from "node:http";
import path from "node:path";

// A minimal static file server for trying the assembled demo site locally. It only needs Node.js.
// The Service Workers need "localhost" or HTTPS, so it listens on the loopback interface by default.

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export interface ServeOptions {
  dir: string;
  port: number;
  host: string;
}

export function createSiteServer(dir: string): http.Server {
  const root = path.resolve(dir);

  return http.createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return void res.writeHead(405, { allow: "GET, HEAD" }).end();
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    } catch {
      return void res.writeHead(400).end("bad request");
    }
    if (pathname.endsWith("/")) pathname += "index.html";

    const file = path.join(root, pathname);
    if (
      (file !== root && !file.startsWith(root + path.sep)) ||
      !fs.existsSync(file) ||
      fs.statSync(file).isDirectory()
    ) {
      return void res.writeHead(404).end("not found");
    }

    res.writeHead(200, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    if (req.method === "HEAD") return void res.end();
    fs.createReadStream(file).pipe(res);
  });
}

export function serve(options: ServeOptions): Promise<http.Server> {
  if (!fs.existsSync(path.join(options.dir, "index.html"))) {
    throw new Error(`${options.dir}/index.html not found, run "agama-demo assemble" first`);
  }

  const server = createSiteServer(options.dir);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => resolve(server));
  });
}
