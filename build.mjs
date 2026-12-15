// Build pipeline for Zodiac Chronobox. Plain Node + esbuild, no other dependencies.
//
//   node build.mjs          production build into out/ (reproducible)
//   node build.mjs --dev    watch + rebuild into out/, serve on PORT (default 3130)
//
// Production options: --sourcemap adds linked sourcemaps (off by default).
//
// The build hash:
//   One hash names the whole build. The page shows its first 8 characters in
//   the footer, so the page must contain the hash, so the hash cannot cover
//   the final index.html. It is defined like this:
//     sha256 over the sorted lines "<path> <sha256>\n" of every file in out/
//     except build.json, where index.html is hashed with the placeholder
//     __BUILD_HASH__ in the place where the hash goes.
//   To check a deployed copy: put the placeholder back into index.html and
//   compute the same thing, or build the same commit and compare.
//   build.json lists the final sha256 of every file, index.html included.

import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import { watch as fsWatch } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, "src");
const STATIC = path.join(ROOT, "static");
const args = new Set(process.argv.slice(2));
const DEV = args.has("--dev");
/** A short tag of the film's content, in both of its sizes. It goes into the film's address, so that a new film is never taken from a cache. */
function filmTag() {
  const files = ["chronobox-film.mp4", "chronobox-film-1440.mp4"].map((name) => path.join(STATIC, name)).filter((file) => existsSync(file));
  if (files.length === 0) return "none";
  const hash = createHash("sha256");
  for (const file of files) hash.update(readFileSync(file));
  return hash.digest("hex").slice(0, 10);
}

// The dev server writes to its own folder, so a production build never mixes with it.
const OUT = path.join(ROOT, DEV ? "out-dev" : "out");
const SOURCEMAP = DEV || args.has("--sourcemap");

const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8"));

// The page talks to nobody but the token index of third-party services, and only after they are switched on.
const PROD_CONNECT = "connect-src https://eth.blockscout.com https://eth-sepolia.blockscout.com";
const DEV_CONNECT = `${PROD_CONNECT} 'self' http://127.0.0.1:8545 http://localhost:8545 http://127.0.0.1:8546`;
const HASH_PLACEHOLDER = "__BUILD_HASH__";
const SHORT_HASH_PLACEHOLDER = "__BUILD_SHORT__";
// The same host and text as in src/lib/seo.ts. test/seo.test.ts compares the built pages with that file.
const SITE_ORIGIN = "https://www.chrono.box";
const OG_IMAGE_URL = `${SITE_ORIGIN}/og-image.png`;
const OG_IMAGE_ALT = "Chronobox by Zodiac. Money that cannot leave in a hurry.";

function escAttr(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function jsonLdBlocks(schemas) {
  if (!schemas || schemas.length === 0) return "";
  return schemas
    .map((schema) => `<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, "\\u003c")}</script>`)
    .join("\n    ");
}

/** Bundle src/ssr.tsx in-memory so production builds pre-render all public HTML pages without external SSR deps. */
async function loadPrerenderer() {
  const stripCss = {
    name: "strip-css",
    setup(build) {
      build.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: "strip-css" }));
      build.onLoad({ filter: /.*/, namespace: "strip-css" }, () => ({ contents: "", loader: "js" }));
    },
  };
  const ssrHooks = {
    name: "ssr-hooks",
    setup(build) {
      build.onResolve({ filter: /^preact\/hooks$/ }, () => ({ path: "preact/hooks", namespace: "ssr-hooks" }));
      build.onLoad({ filter: /.*/, namespace: "ssr-hooks" }, () => ({
        contents: `
          export function useState(init) { return [typeof init === "function" ? init() : init, () => {}]; }
          export function useReducer(reducer, init, initAction) { return [initAction ? initAction(init) : init, () => {}]; }
          export function useRef(init) { return { current: init }; }
          export function useEffect() {}
          export function useLayoutEffect() {}
          export function useMemo(fn) { return fn(); }
          export function useCallback(fn) { return fn; }
          export function useId() { return "ssr"; }
        `,
        loader: "js",
      }));
    },
  };
  const built = await esbuild.build({
    ...appOptions(),
    entryPoints: [path.join(SRC, "ssr.tsx")],
    platform: "node",
    loader: {},
    write: false,
    minify: false,
    sourcemap: false,
    plugins: [stripCss, ssrHooks],
  });
  const code = built.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`);
}

/** Shared esbuild options for app code. */
function appOptions() {
  return {
    absWorkingDir: ROOT,
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    jsxImportSource: "preact",
    charset: "utf8",
    minify: !DEV,
    sourcemap: SOURCEMAP ? "linked" : false,
    sourcesContent: DEV,
    define: {
      __DEV__: JSON.stringify(DEV),
      __FILM__: JSON.stringify(filmTag()),
    },
    loader: {
      ".svg": "file",
      ".png": "file",
      ".woff2": "file",
      ".woff": "file",
    },
    assetNames: "assets/[name]-[hash]",
    logLevel: "warning",
  };
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

async function clean() {
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
}

async function copyStatic() {
  if (!existsSync(STATIC)) return;
  await fs.cp(STATIC, OUT, { recursive: true });
}

/** Fill src/index.html for one page: metadata, pre-rendered HTML, hashed asset names, dev CSP and dev wallet script. */
function renderHtmlTemplate(template, { js, css, base, title, description, canonical, schemas, appHtml }) {
  let html = template;
  const replaceAll = (from, to) => {
    if (!html.includes(from)) throw new Error(`src/index.html: expected to find ${from}`);
    html = html.split(from).join(to);
  };
  replaceAll("__TITLE__", escAttr(title));
  replaceAll("__DESCRIPTION__", escAttr(description));
  replaceAll("__CANONICAL__", escAttr(canonical));
  replaceAll("__OG_IMAGE__", escAttr(OG_IMAGE_URL));
  replaceAll("__OG_IMAGE_ALT__", escAttr(OG_IMAGE_ALT));
  replaceAll("__BASE__", base);
  replaceAll(`href="${base}assets/app.css"`, `href="${base}${css}"`);
  replaceAll(`src="${base}assets/app.js"`, `src="${base}${js}"`);
  replaceAll("__STRUCTURED_DATA__", jsonLdBlocks(schemas));
  replaceAll("__APP_HTML__", appHtml);
  if (!html.includes(HASH_PLACEHOLDER)) throw new Error(`src/index.html: expected to find ${HASH_PLACEHOLDER}`);
  if (DEV) {
    html = html.split(HASH_PLACEHOLDER).join("dev").split(SHORT_HASH_PLACEHOLDER).join("dev");
    replaceAll(PROD_CONNECT, DEV_CONNECT);
    // Classic script without defer: runs before the module app script.
    replaceAll(
      `<script type="module" src="${base}${js}"></script>`,
      `<script src="${base}dev-wallet.js"></script>\n    <script type="module" src="${base}${js}"></script>`,
    );
  }
  assertNoInline(html);
  return html;
}

async function writeDevIndex({ js, css }) {
  const template = await fs.readFile(path.join(SRC, "index.html"), "utf8");
  const html = renderHtmlTemplate(template, {
    js,
    css,
    base: "/",
    title: "Chronobox by Zodiac",
    description: "A vault that nobody can empty quickly.",
    canonical: `${SITE_ORIGIN}/`,
    schemas: [],
    appHtml: "",
  });
  await fs.writeFile(path.join(OUT, "index.html"), html);
}

function assertNoInline(html) {
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    const body = m[2].trim();
    if (/\btype="application\/ld\+json"/i.test(attrs) && !/\bsrc=/i.test(attrs)) {
      JSON.parse(body);
      continue;
    }
    if (!/\bsrc=/.test(attrs) || body !== "") throw new Error("index.html: inline script not allowed");
  }
  if (/<style\b/i.test(html) || /\sstyle=/i.test(html)) throw new Error("index.html: inline style not allowed");
  if (/\son[a-z]+=/i.test(html)) throw new Error("index.html: inline event handler not allowed");
}

async function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full, base)));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out.sort();
}

// ---------------------------------------------------------------------------
// Production

async function buildProd() {
  await clean();
  await copyStatic();

  const stripDevCss = {
    name: "strip-dev-css",
    setup(build) {
      build.onResolve({ filter: /devbar\.css$/ }, () => ({ path: "devbar.css", namespace: "strip-dev" }));
      build.onLoad({ filter: /.*/, namespace: "strip-dev" }, () => ({ contents: "", loader: "css" }));
    },
  };
  const result = await esbuild.build({
    ...appOptions(),
    entryPoints: [{ in: "src/main.tsx", out: "app" }],
    outdir: OUT,
    entryNames: "assets/[name]-[hash]",
    plugins: [stripDevCss],
    metafile: true,
    write: true,
  });
  const outputs = Object.keys(result.metafile.outputs).map((p) => path.relative(OUT, path.join(ROOT, p)).split(path.sep).join("/"));
  const js = outputs.find((p) => /^assets\/app-[^/]+\.js$/.test(p));
  const css = outputs.find((p) => /^assets\/app-[^/]+\.css$/.test(p));
  if (!js) throw new Error("build: no app JS output");
  if (!css) throw new Error("build: no app CSS output (src/main.tsx must import ./styles.css)");

  // Pre-render every public page into static HTML with relative paths, page metadata, and JSON-LD.
  const template = await fs.readFile(path.join(SRC, "index.html"), "utf8");
  const ssr = await loadPrerenderer();
  const htmlFiles = [];
  for (const page of ssr.PUBLIC_PAGES) {
    const meta = ssr.PAGE_META[page];
    const base = meta.dir ? "../" : "./";
    const appHtml = ssr.renderPublicPage(page, base, SHORT_HASH_PLACEHOLDER);
    const html = renderHtmlTemplate(template, {
      js,
      css,
      base,
      title: meta.title,
      description: meta.description,
      canonical: `${SITE_ORIGIN}${meta.canonicalPath}`,
      schemas: ssr.structuredDataFor(page),
      appHtml,
    });
    const outPath = meta.dir ? path.join(OUT, meta.dir, "index.html") : path.join(OUT, "index.html");
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, html);
    htmlFiles.push(outPath);
  }

  // Generate sitemap.xml from the same route table.
  const sitemapEntries = ssr.PUBLIC_PAGES.filter((page) => ssr.PAGE_META[page].inSitemap)
    .map(
      (page) =>
        `  <url>\n    <loc>${SITE_ORIGIN}${ssr.PAGE_META[page].canonicalPath}</loc>\n    <priority>${ssr.PAGE_META[page].priority}</priority>\n  </url>`,
    )
    .join("\n");
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapEntries}\n</urlset>\n`;
  await fs.writeFile(path.join(OUT, "sitemap.xml"), sitemap);

  // The build hash (see the header comment). HTML files still have placeholders here.
  const files = {};
  for (const p of await listFiles(OUT)) files[p] = sha256(await fs.readFile(path.join(OUT, p)));
  const buildHash = sha256(Object.keys(files).sort().map((p) => `${p} ${files[p]}\n`).join(""));
  const shortHash = buildHash.slice(0, 8);
  for (const filePath of htmlFiles) {
    const content = (await fs.readFile(filePath, "utf8"))
      .split(HASH_PLACEHOLDER)
      .join(buildHash)
      .split(SHORT_HASH_PLACEHOLDER)
      .join(shortHash);
    await fs.writeFile(filePath, content);
  }

  // build.json: the final hash of every file except itself.
  const all = {};
  for (const p of await listFiles(OUT)) all[p] = sha256(await fs.readFile(path.join(OUT, p)));
  const manifest = { version: pkg.version, buildHash, files: all };
  await fs.writeFile(path.join(OUT, "build.json"), JSON.stringify(manifest, null, 2) + "\n");

  // Guard: dev-only tools must never reach production.
  for (const p of await listFiles(OUT)) {
    const text = await fs.readFile(path.join(OUT, p), "latin1");
    if (text.includes("dev-wallet") || text.includes("devbar")) throw new Error(`build: dev-only code found in out/${p}`);
  }

  // Report.
  const rows = [];
  for (const p of await listFiles(OUT)) {
    const buf = await fs.readFile(path.join(OUT, p));
    rows.push([p, String(buf.length), sha256(buf)]);
  }
  const w0 = Math.max(...rows.map((r) => r[0].length));
  const w1 = Math.max(...rows.map((r) => r[1].length));
  for (const [p, size, hash] of rows) console.log(`${p.padEnd(w0)}  ${size.padStart(w1)}  ${hash}`);
  console.log(`\nversion     ${pkg.version}\nbuild hash  ${buildHash}`);
}

// ---------------------------------------------------------------------------
// Dev

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".mp4": "video/mp4",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function serve(req, res) {
  const send = (status, body, type = "text/plain; charset=utf-8") => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(req.method === "HEAD" ? undefined : body);
  };
  if (req.method !== "GET" && req.method !== "HEAD") return send(405, "Method not allowed\n");

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  } catch {
    return send(400, "Bad request\n");
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  // The states that `npm run scenarios` put on the fork, for #/states. Not a file of the build.
  if (pathname === "/scenarios.json") {
    return fs.readFile(path.join(ROOT, ".scenarios", "scenarios.json")).then(
      (body) => send(200, body, "application/json; charset=utf-8"),
      () => send(404, "No scenarios yet: run npm run scenarios\n"),
    );
  }
  // The dev server also serves the files in brand/.
  const base = pathname.startsWith("/brand/") ? ROOT : OUT;
  const file = path.join(base, path.normalize(pathname));
  if (file !== base && !file.startsWith(base + path.sep)) return send(403, "Forbidden\n");

  fs.readFile(file)
    .then((body) => send(200, body, MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream"))
    .catch(async () => {
      // SPA fallback only for navigations without a file extension.
      if (path.extname(pathname) === "") {
        try {
          return send(200, await fs.readFile(path.join(OUT, "index.html")), MIME[".html"]);
        } catch {}
      }
      send(404, "Not found\n");
    });
}

async function dev() {
  const port = Number(process.env.PORT ?? 3130);
  const server = http.createServer(serve);
  try {
    await listen(server, port);
  } catch (err) {
    if (err.code === "EADDRINUSE") console.error(`Port ${port} is already in use. Stop the other process or set PORT.`);
    else console.error(err);
    process.exit(1);
  }

  await clean();
  await copyStatic();
  const assets = { js: "assets/app.js", css: "assets/app.css" };
  await writeDevIndex(assets);

  const log = (label) => ({
    name: "log",
    setup(build) {
      build.onEnd((r) => {
        const t = new Date().toLocaleTimeString();
        if (r.errors.length) console.log(`[${t}] ${label}: build failed (${r.errors.length} errors)`);
        else console.log(`[${t}] ${label}: built`);
      });
    },
  });
  const appCtx = await esbuild.context({
    ...appOptions(),
    entryPoints: [{ in: "src/main.tsx", out: "app" }],
    outdir: path.join(OUT, "assets"),
    plugins: [log("app")],
  });
  // Classic script (IIFE) so it runs before the module app script and keeps its globals private.
  const walletCtx = await esbuild.context({
    ...appOptions(),
    format: "iife",
    entryPoints: [{ in: "src/dev-wallet.ts", out: "dev-wallet" }],
    outdir: OUT,
    plugins: [log("dev-wallet")],
  });
  await Promise.all([appCtx.watch(), walletCtx.watch()]);

  const rerun = (what, fn) => () =>
    fn().then(
      () => console.log(`[${new Date().toLocaleTimeString()}] ${what} updated`),
      (e) => console.error(`${what}: ${e.message}`),
    );
  if (existsSync(STATIC)) fsWatch(STATIC, { recursive: true }, rerun("static", copyStatic));
  fsWatch(path.join(SRC, "index.html"), rerun("index.html", () => writeDevIndex(assets)));

  console.log(`Dev server: http://localhost:${port}/  (anvil wallet: ?account=0|1|2, scenarios: #/states)`);

  const stop = async () => {
    await Promise.all([appCtx.dispose(), walletCtx.dispose()]);
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

try {
  if (DEV) await dev();
  else await buildProd();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
