import { InkadeError } from "@inkade/core";
import { XMLValidator } from "fast-xml-parser";
import { DOCX_XML_PARSER, textDecoder } from "./constants.ts";

export type OrderedXmlEntry = Record<string, unknown>;

export interface XmlElementView {
  readonly tag: string;
  readonly localName: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly OrderedXmlEntry[];
}

/**
 * Wraps one `preserveOrder` entry as an element view: `fast-xml-parser` puts the tag in a single
 * key, `:@` holds attributes and the value is the child list.
 */
export function toXmlElementView(entry: OrderedXmlEntry): XmlElementView | null {
  for (const key of Object.keys(entry)) {
    if (key === ":@" || key === "#text" || key.startsWith("?")) continue;
    const rawChildren = entry[key];
    const children = Array.isArray(rawChildren) ? (rawChildren as OrderedXmlEntry[]) : [];
    const colonIdx = key.indexOf(":");
    const localName = colonIdx >= 0 ? key.slice(colonIdx + 1) : key;
    const rawAttrs = entry[":@"];
    const attrs: Record<string, string> = {};
    if (rawAttrs && typeof rawAttrs === "object") {
      for (const [attrKey, attrVal] of Object.entries(rawAttrs as Record<string, unknown>)) {
        attrs[attrKey] =
          typeof attrVal === "string" || typeof attrVal === "number" || typeof attrVal === "boolean"
            ? String(attrVal)
            : "";
      }
    }
    return { tag: key, localName, attrs, children };
  }
  return null;
}

export function getXmlAttr(el: XmlElementView, localAttrName: string): string | undefined {
  const direct = el.attrs[`@_${localAttrName}`];
  if (direct !== undefined) return direct;
  const suffix = `:${localAttrName}`;
  for (const [key, val] of Object.entries(el.attrs)) {
    if (key.startsWith("@_") && key.endsWith(suffix)) {
      return val;
    }
  }
  return undefined;
}

export function getElementChildren(el: XmlElementView, localName?: string): XmlElementView[] {
  const res: XmlElementView[] = [];
  for (const raw of el.children) {
    const view = toXmlElementView(raw);
    if (!view) continue;
    if (!localName || view.localName === localName) {
      res.push(view);
    }
  }
  return res;
}

export function findFirstChild(el: XmlElementView, localName: string): XmlElementView | null {
  for (const raw of el.children) {
    const view = toXmlElementView(raw);
    if (view && view.localName === localName) {
      return view;
    }
  }
  return null;
}

export function findFirstDescendant(el: XmlElementView, localName: string): XmlElementView | null {
  for (const raw of el.children) {
    const view = toXmlElementView(raw);
    if (!view) continue;
    if (view.localName === localName) return view;
    const nested = findFirstDescendant(view, localName);
    if (nested) return nested;
  }
  return null;
}

export function getXmlElementText(el: XmlElementView): string {
  let out = "";
  for (const raw of el.children) {
    if (typeof raw["#text"] === "string" || typeof raw["#text"] === "number") {
      out += String(raw["#text"]);
      continue;
    }
    const view = toXmlElementView(raw);
    if (view) {
      out += getXmlElementText(view);
    }
  }
  return out;
}

/**
 * Validates and parses an OOXML part. Required parts (word/document.xml) throw VALIDATION_ERROR on
 * malformed XML; optional parts (styles, numbering, rels, core props) degrade to `null`.
 */
export function parseOrderedXmlRoot(xmlBytes: Uint8Array, required = false): XmlElementView | null {
  const xml = textDecoder.decode(xmlBytes);
  if (XMLValidator.validate(xml) !== true) {
    if (required) {
      throw new InkadeError("VALIDATION_ERROR", "Malformed XML in word/document.xml");
    }
    return null;
  }
  const parsed = DOCX_XML_PARSER.parse(xml) as OrderedXmlEntry[];
  for (const entry of parsed) {
    const view = toXmlElementView(entry);
    if (view) return view;
  }
  if (required) {
    throw new InkadeError("VALIDATION_ERROR", "Malformed XML in word/document.xml");
  }
  return null;
}
