/**
 * Build-time static HTML pre-renderer for public Chronobox pages.
 * Bundled and invoked by build.mjs with zero external dependencies.
 */
import { Fragment, type ComponentChildren, type VNode } from "preact";
import { App } from "./app.tsx";
import { PAGE_META, PUBLIC_PAGES, type PublicPage, setSsrBase, structuredDataFor } from "./lib/seo.ts";

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const BOOLEAN_ATTRS = new Set([
  "allowfullscreen",
  "async",
  "autofocus",
  "autoplay",
  "checked",
  "controls",
  "default",
  "defer",
  "disabled",
  "formnovalidate",
  "hidden",
  "inert",
  "ismap",
  "itemscope",
  "loop",
  "multiple",
  "muted",
  "nomodule",
  "novalidate",
  "open",
  "playsinline",
  "readonly",
  "required",
  "reversed",
  "selected",
]);

function escHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escAttr(text: string): string {
  return escHtml(text).replace(/"/g, "&quot;");
}

function renderNode(node: ComponentChildren): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string") return escHtml(node);
  if (typeof node === "number" || typeof node === "bigint") return String(node);
  if (Array.isArray(node)) return node.map(renderNode).join("");

  const vnode = node as VNode<Record<string, unknown>>;
  const type = vnode.type;
  const props = vnode.props ?? {};

  if (type === Fragment) {
    return renderNode(props.children as ComponentChildren);
  }
  if (typeof type === "function") {
    const fn = type as (p: Record<string, unknown>) => ComponentChildren;
    return renderNode(fn(props));
  }
  if (typeof type !== "string") return "";

  let attrs = "";
  let innerHtml: string | null = null;
  for (const [rawKey, value] of Object.entries(props)) {
    if (rawKey === "children" || rawKey === "key" || rawKey === "ref") continue;
    if (rawKey === "dangerouslySetInnerHTML" && value && typeof value === "object" && "__html" in value) {
      innerHtml = String((value as { __html: unknown }).__html ?? "");
      continue;
    }
    if (rawKey.startsWith("on") && rawKey.length > 2 && rawKey[2] === rawKey[2].toUpperCase()) continue;
    if (rawKey === "style") continue;
    if (value === null || value === undefined || value === false) continue;

    const key = rawKey === "className" ? "class" : rawKey === "htmlFor" ? "for" : rawKey;
    if (BOOLEAN_ATTRS.has(key.toLowerCase())) {
      if (value === true) attrs += ` ${key}`;
      continue;
    }
    if (value === true) {
      attrs += ` ${key}="true"`;
      continue;
    }
    attrs += ` ${key}="${escAttr(String(value))}"`;
  }

  if (VOID_TAGS.has(type)) return `<${type}${attrs}>`;
  const body = innerHtml !== null ? innerHtml : renderNode(props.children as ComponentChildren);
  return `<${type}${attrs}>${body}</${type}>`;
}

export function renderPublicPage(page: PublicPage, base: string, buildPlaceholder: string): string {
  setSsrBase(base);
  try {
    return renderNode(<App initialPage={page} buildHash={buildPlaceholder} />);
  } finally {
    setSsrBase(null);
  }
}

export { PAGE_META, PUBLIC_PAGES, structuredDataFor };
