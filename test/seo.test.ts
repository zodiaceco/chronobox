import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ALL_FAQ_ITEMS, OG_IMAGE_ALT, PAGE_META, PUBLIC_PAGES, SITE_ORIGIN, parsePublicPathname, structuredDataFor } from "../src/lib/seo.ts";

const OUT = path.resolve(import.meta.dirname, "../out");

test("public pathnames parse cleanly including aliases and subpath prefixes", () => {
  assert.equal(parsePublicPathname("/"), "start");
  assert.equal(parsePublicPathname("/index.html"), "start");
  assert.equal(parsePublicPathname("/how-it-is-built/"), "technical");
  assert.equal(parsePublicPathname("/how-it-is-built"), "technical");
  assert.equal(parsePublicPathname("/technical"), "technical");
  assert.equal(parsePublicPathname("/faq/"), "faq");
  assert.equal(parsePublicPathname("/open/"), "open");
  assert.equal(parsePublicPathname("/legal/"), "legal");
  assert.equal(parsePublicPathname("/privacy/"), "privacy");
  assert.equal(parsePublicPathname("/terms/"), "terms");
  assert.equal(parsePublicPathname("/imprint/"), "imprint");
  assert.equal(parsePublicPathname("/does-not-exist"), null);
});

test("structured data schemas are valid and cover homepage and FAQ", () => {
  const home = structuredDataFor("start");
  assert.ok(home.some((s) => s["@type"] === "SoftwareApplication"));
  assert.ok(home.some((s) => s["@type"] === "Organization"));
  assert.ok(home.some((s) => s["@type"] === "VideoObject"));

  const faq = structuredDataFor("faq");
  const faqSchema = faq.find((s) => s["@type"] === "FAQPage") as { mainEntity: unknown[] } | undefined;
  assert.ok(faqSchema);
  assert.equal(faqSchema.mainEntity.length, ALL_FAQ_ITEMS.length);
});

test("production out/ contains pre-rendered SEO pages, valid JSON-LD, robots.txt, and sitemap.xml", () => {
  if (!existsSync(path.join(OUT, "build.json"))) return;

  const robots = readFileSync(path.join(OUT, "robots.txt"), "utf8");
  assert.ok(robots.includes(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`), "robots.txt names the sitemap on the host of the site");

  const sitemap = readFileSync(path.join(OUT, "sitemap.xml"), "utf8");
  for (const page of PUBLIC_PAGES) {
    const meta = PAGE_META[page];
    const htmlPath = meta.dir ? path.join(OUT, meta.dir, "index.html") : path.join(OUT, "index.html");
    const html = readFileSync(htmlPath, "utf8");
    const expectedBase = meta.dir ? "../" : "./";

    assert.ok(html.includes(`<link rel="canonical" href="${SITE_ORIGIN}${meta.canonicalPath}">`), `${page}: canonical`);
    assert.ok(html.includes(`<meta name="chronobox-base" content="${expectedBase}">`), `${page}: base`);
    assert.ok(html.includes(`<meta property="og:image:alt" content="${OG_IMAGE_ALT}">`), `${page}: og:image:alt`);
    // The script that hides the drawn page on a link with its route in the hash must run before the first paint: in the head, before the style sheet.
    assert.match(html, new RegExp(`<script src="${expectedBase.replace(/\./g, "\\.")}hash-route\\.js"></script>\\s*<link rel="stylesheet"`), `${page}: hash-route script`);
    assert.ok(html.includes(`<link rel="stylesheet" href="${expectedBase}assets/app-`), `${page}: css relative path`);
    assert.ok(html.includes(`<meta property="og:image" content="${SITE_ORIGIN}/og-image.png">`), `${page}: og:image`);
    assert.ok(!html.includes("__BUILD_HASH__") && !html.includes("__BUILD_SHORT__"), `${page}: no build placeholders left`);
    assert.ok(!html.includes('<div id="app"></div>'), `${page}: pre-rendered HTML must not be empty`);
    assert.match(html, /<h1[^>]*>.+<\/h1>/, `${page}: has h1`);

    if (meta.inSitemap) {
      assert.ok(sitemap.includes(`<loc>${SITE_ORIGIN}${meta.canonicalPath}</loc>`), `${page}: in sitemap`);
    } else {
      assert.ok(!sitemap.includes(`<loc>${SITE_ORIGIN}${meta.canonicalPath}</loc>`), `${page}: excluded from sitemap`);
    }
  }
});
