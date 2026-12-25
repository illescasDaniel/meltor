/** A small XML reader and writer: enough for MLT projects (elements, attributes, text, comments, CDATA). */
import { MeltorError } from "./errors.ts";

export interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (Element | string)[];
}

export const escapeXml = (s: string): string =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
    .replace(/[\n\r\t]/g, (c) => `&#${c.charCodeAt(0)};`);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const unescapeXml = (s: string): string =>
  s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : (NAMED[e] ?? all));

export function parseXml(text: string, name = "XML"): Element {
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^>[]|\[[\s\S]*?\])*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/y;
  const top: Element = { tag: "", attrs: {}, children: [] }, stack = [top];
  const fail = (why: string, at: number): never => {
    throw new MeltorError(`${name}, line ${text.slice(0, at).split("\n").length}: ${why}`);
  };
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (at < text.length) {
    token.lastIndex = at;
    const m = token.exec(text), here = stack.at(-1)!;
    if (!m) return fail("not well-formed XML", at);
    if (m[1] !== undefined) here.children.push(m[1]);
    else if (m[2] !== undefined) {
      if (stack.length === 1 || here.tag !== m[2]) fail(`</${m[2]}> closes <${here.tag}>`, at);
      stack.pop();
    } else if (m[3] !== undefined) {
      const attrs: Record<string, string> = {};
      for (const a of m[4]!.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!] = unescapeXml(a[2] ?? a[3] ?? "");
      const el: Element = { tag: m[3], attrs, children: [] };
      here.children.push(el);
      if (!m[5]) stack.push(el);
    } else if (m[6] !== undefined && (stack.length > 1 || m[6].trim())) {
      if (stack.length === 1) fail("text outside the root element", at);
      here.children.push(unescapeXml(m[6]));
    }
    at = token.lastIndex;
  }
  if (stack.length > 1) fail(`<${stack.at(-1)!.tag}> is never closed`, text.length);
  const roots = top.children.filter((c) => typeof c !== "string");
  if (roots.length !== 1) fail("expected one root element", 0);
  return roots[0]!;
}

export const elements = (e: Element, tag?: string): Element[] =>
  e.children.filter((c): c is Element => typeof c !== "string" && (tag === undefined || c.tag === tag));

/** The element and everything below it, in document order. */
export function* walk(e: Element): Generator<Element> {
  yield e;
  for (const c of e.children) if (typeof c !== "string") yield* walk(c);
}

export const textOf = (e: Element): string => e.children.filter((c) => typeof c === "string").join("");

/** An MLT element's <property> children as an object. */
export const properties = (e: Element): Record<string, string> =>
  Object.fromEntries(elements(e, "property").map((p) => [p.attrs["name"] ?? "", textOf(p)]));

export const element = (tag: string, attrs: Record<string, string> = {}, children: (Element | string)[] = []): Element => ({ tag, attrs, children });
export const property = (name: string, value: string): Element => element("property", { name }, [value]);

/** Set a property, or add it before the element's other children. */
export function setProperty(e: Element, name: string, value: string): void {
  const old = elements(e, "property").find((p) => p.attrs["name"] === name);
  if (old) old.children = [value];
  else e.children.unshift(property(name, value));
}

export function formatXml(root: Element): string {
  const open = (e: Element) => `<${e.tag}${Object.entries(e.attrs).map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join("")}`;
  const write = (e: Element, pad: string): string => {
    const kids = elements(e), text = textOf(e);
    if (!kids.length) return `${pad}${open(e)}${text ? `>${escapeXml(text)}</${e.tag}>` : "/>"}\n`;
    return `${pad}${open(e)}>\n${text.trim() ? `${pad}  ${escapeXml(text.trim())}\n` : ""}${kids.map((k) => write(k, pad + "  ")).join("")}${pad}</${e.tag}>\n`;
  };
  return `<?xml version="1.0" encoding="utf-8"?>\n${write(root, "")}`;
}
