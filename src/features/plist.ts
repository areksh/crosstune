/**
 * A reader for XML property lists (the format of Apple Music / iTunes library
 * files), written by hand: a single pass over the text, no regular expression
 * over the whole document, nesting counted and bounded. A file is untrusted
 * input: nothing in it is executed, fetched or expanded (a DOCTYPE and its
 * entity declarations are skipped, never read; only the five predefined
 * entities and numeric references are decoded).
 *
 * Pure and import-free: the page bundles it.
 */

/** The deepest nesting of dictionaries and arrays a file may have. */
export const MAX_XML_DEPTH = 64;

class LibraryError extends Error {
  constructor(what: string) {
    super(`This is not a music library file: ${what}`);
  }
}

/** What to keep of a value: which keys of a dictionary, and the items of an array. */
export interface Shape {
  key?: (key: string) => Shape | undefined;
  item?: Shape;
}

export type Value = string | boolean | Value[] | Map<string, Value>;

export const LEAF: Shape = {};

class XmlReader {
  pos = 0;

  constructor(private readonly text: string) {}

  /** Skip whitespace, comments, processing instructions, the declaration and a DOCTYPE. */
  skipMisc(): void {
    const t = this.text;
    for (;;) {
      while (this.pos < t.length && " \t\r\n".includes(t[this.pos]!)) this.pos += 1;
      if (t.startsWith("<!--", this.pos)) {
        this.pos = this.after("-->", this.pos + 4, "a comment that is never closed");
      } else if (t.startsWith("<?", this.pos)) {
        this.pos = this.after("?>", this.pos + 2, "a processing instruction that is never closed");
      } else if (t.startsWith("<!DOCTYPE", this.pos)) {
        this.skipDoctype();
      } else {
        return;
      }
    }
  }

  private after(token: string, from: number, what: string): number {
    const at = this.text.indexOf(token, from);
    if (at === -1) throw new LibraryError(what);
    return at + token.length;
  }

  /** A DOCTYPE, its internal subset in square brackets included: skipped, never read. */
  private skipDoctype(): void {
    const t = this.text;
    let i = this.pos + 9;
    let inSubset = false;
    while (i < t.length) {
      const ch = t[i]!;
      if (ch === '"' || ch === "'") {
        const end = t.indexOf(ch, i + 1);
        if (end === -1) break;
        i = end + 1;
        continue;
      }
      if (inSubset && t.startsWith("<!--", i)) {
        const end = t.indexOf("-->", i + 4);
        if (end === -1) break;
        i = end + 3;
        continue;
      }
      if (ch === "[") inSubset = true;
      else if (ch === "]") inSubset = false;
      else if (ch === ">" && !inSubset) {
        this.pos = i + 1;
        return;
      }
      i += 1;
    }
    throw new LibraryError("a DOCTYPE that is never closed");
  }

  /** The whole document: `<plist>` holding one `<dict>`, keeping what `shape` asks for. */
  readDocument(shape: Shape): Map<string, Value> {
    this.skipMisc();
    const root = this.openTag();
    if (root === undefined || root.name !== "plist") {
      throw new LibraryError("its root is not a property list (<plist>)");
    }
    if (root.selfClosing) throw new LibraryError("the property list is empty");
    this.skipMisc();
    const value = this.readValue(shape, 1);
    if (!(value instanceof Map)) {
      throw new LibraryError("the property list does not hold a dictionary");
    }
    this.skipMisc();
    this.closeTag("plist");
    this.skipMisc();
    if (this.pos < this.text.length) {
      throw new LibraryError("there is text after the end of the property list");
    }
    return value;
  }

  /** Read `<name ...>` or `<name .../>` at the cursor; undefined when there is none. */
  private openTag(): { name: string; selfClosing: boolean } | undefined {
    const t = this.text;
    if (t[this.pos] !== "<" || t[this.pos + 1] === "/" || t[this.pos + 1] === "!") {
      return undefined;
    }
    let i = this.pos + 1;
    const start = i;
    while (i < t.length && /[A-Za-z0-9_:.-]/.test(t[i]!)) i += 1;
    const name = t.slice(start, i);
    if (name.length === 0) return undefined;
    // Attributes are never used: skip to the closing ">" past quoted values.
    let selfClosing = false;
    for (;;) {
      if (i >= t.length) throw new LibraryError(`the tag <${name}> is never finished`);
      const ch = t[i]!;
      if (ch === '"' || ch === "'") {
        const end = t.indexOf(ch, i + 1);
        if (end === -1) throw new LibraryError(`the tag <${name}> is never finished`);
        i = end + 1;
        continue;
      }
      if (ch === ">") {
        selfClosing = t[i - 1] === "/";
        i += 1;
        break;
      }
      i += 1;
    }
    this.pos = i;
    return { name, selfClosing };
  }

  private closeTag(name: string): void {
    const t = this.text;
    if (!t.startsWith("</", this.pos)) {
      throw new LibraryError(
        this.pos >= t.length ? `<${name}> is never closed` : `expected </${name}>`,
      );
    }
    const end = t.indexOf(">", this.pos);
    if (end === -1) throw new LibraryError(`</${name}> is never finished`);
    const found = t.slice(this.pos + 2, end).trim();
    if (found !== name) {
      throw new LibraryError(`</${found}> closes <${name}>`);
    }
    this.pos = end + 1;
  }

  /** The text up to the next tag, decoded; CDATA sections are taken literally. */
  private readText(build: boolean): string {
    const t = this.text;
    let out = "";
    for (;;) {
      const lt = t.indexOf("<", this.pos);
      if (lt === -1) throw new LibraryError("the file ends inside an element");
      if (build) out += decodeEntities(t.slice(this.pos, lt));
      this.pos = lt;
      if (t.startsWith("<![CDATA[", lt)) {
        const end = t.indexOf("]]>", lt + 9);
        if (end === -1) throw new LibraryError("a CDATA section is never closed");
        if (build) out += t.slice(lt + 9, end);
        this.pos = end + 3;
        continue;
      }
      if (t.startsWith("<!--", lt)) {
        this.pos = this.after("-->", lt + 4, "a comment that is never closed");
        continue;
      }
      return out;
    }
  }

  private readValue(shape: Shape | undefined, depth: number): Value | undefined {
    const build = shape !== undefined;
    const tag = this.openTag();
    if (tag === undefined) {
      throw new LibraryError(
        this.pos >= this.text.length ? "the file ends where a value was expected" : "a value was expected",
      );
    }
    const { name, selfClosing } = tag;
    switch (name) {
      case "dict":
      case "array": {
        if (depth > MAX_XML_DEPTH) {
          throw new Error("This file is nested too deeply to be a music library.");
        }
        const dict = name === "dict" ? new Map<string, Value>() : undefined;
        const list: Value[] = [];
        if (selfClosing) return dict ?? list;
        for (;;) {
          this.skipMisc();
          if (this.text.startsWith("</", this.pos)) break;
          if (this.pos >= this.text.length) throw new LibraryError(`<${name}> is never closed`);
          if (dict !== undefined) {
            const keyTag = this.openTag();
            if (keyTag === undefined || keyTag.name !== "key") {
              throw new LibraryError("a dictionary has a value without a key");
            }
            const key = keyTag.selfClosing ? "" : this.readText(true).trim();
            if (!keyTag.selfClosing) this.closeTag("key");
            this.skipMisc();
            const childShape = shape?.key?.(key);
            const value = this.readValue(childShape, depth + 1);
            if (childShape !== undefined && value !== undefined) dict.set(key, value);
          } else {
            const value = this.readValue(shape?.item, depth + 1);
            if (value !== undefined) list.push(value);
          }
        }
        this.closeTag(name);
        return build ? (dict ?? list) : undefined;
      }
      case "true":
      case "false":
        if (!selfClosing) {
          this.skipMisc();
          this.closeTag(name);
        }
        return build ? name === "true" : undefined;
      case "string":
      case "integer":
      case "real":
      case "date":
      case "data":
      case "key": {
        if (selfClosing) return build ? "" : undefined;
        const text = this.readText(build);
        this.closeTag(name);
        return build ? text : undefined;
      }
      default:
        throw new LibraryError(`<${name}> is not a property list value`);
    }
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** The five predefined entities and numeric references; any other `&name;` stays as it is. */
function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (whole, body: string) => {
    if (body[0] !== "#") return ENTITIES[body] ?? whole;
    const code = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    const valid =
      Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : "�";
  });
}

/** Whether `text` starts (after whitespace, comments, a declaration and a DOCTYPE) with a `<plist` root. */
export function looksLikePlist(text: string): boolean {
  try {
    const reader = new XmlReader(text);
    reader.skipMisc();
    return text.startsWith("<plist", reader.pos);
  } catch {
    return false;
  }
}

/**
 * Read a property list whose root holds a dictionary, keeping only what
 * `shape` asks for (dictionaries become Maps, so the file's order is kept).
 *
 * @throws {Error} saying what is wrong when the text is not such a list, or is
 *   nested deeper than {@link MAX_XML_DEPTH}.
 */
export function readPlist(text: string, shape: Shape): Map<string, Value> {
  return new XmlReader(text).readDocument(shape);
}
