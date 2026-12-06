// XML editing support for the editor: well-formedness checking, formatting, and the tag lookups behind
// auto-closing and linked renaming of tags. Pure functions on the text, so they can be unit tested;
// xmlLanguage.ts connects them to Monaco.
import { SaxesParser } from 'saxes';

// ---------------------------------------------------------------------------------------------------
// Tokens

export type XmlToken =
  // name: the tag name; nameStart: its offset. selfClosing: <x/>
  | { kind: 'start'; start: number; end: number; name: string; nameStart: number; selfClosing: boolean }
  | { kind: 'end'; start: number; end: number; name: string; nameStart: number }
  // incomplete: a construct that isn't terminated before the end of the text
  | { kind: 'text' | 'comment' | 'cdata' | 'pi' | 'doctype' | 'incomplete'; start: number; end: number };

const NAME = /[^\s/>"'=<]+/y;

const readName = (text: string, at: number): string => {
  NAME.lastIndex = at;
  const m = NAME.exec(text);
  return m ? m[0] : '';
};

/** Offset just after the '>' that ends the tag starting at `from` (quotes respected), or -1 */
const tagEnd = (text: string, from: number): number => {
  let quote = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i + 1;
    } else if (c === '<') {
      // A tag can't contain '<' outside quotes: it's unterminated
      return -1;
    }
  }
  return -1;
};

/** Splits XML into tags, text and the other constructs. Tolerates broken XML: what it can't read becomes 'incomplete' or text. */
export function tokenize(text: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  let i = 0;
  const n = text.length;
  const until = (start: number, close: string, kind: 'comment' | 'cdata' | 'pi', from: number): boolean => {
    const j = text.indexOf(close, from);
    if (j < 0) {
      tokens.push({ kind: 'incomplete', start, end: n });
      return false;
    }
    tokens.push({ kind, start, end: j + close.length });
    i = j + close.length;
    return true;
  };
  while (i < n) {
    if (text[i] !== '<') {
      const j = text.indexOf('<', i);
      const end = j < 0 ? n : j;
      tokens.push({ kind: 'text', start: i, end });
      i = end;
      continue;
    }
    const start = i;
    if (text.startsWith('<!--', i)) {
      if (!until(start, '-->', 'comment', i + 4)) break;
    } else if (text.startsWith('<![CDATA[', i)) {
      if (!until(start, ']]>', 'cdata', i + 9)) break;
    } else if (text.startsWith('<?', i)) {
      if (!until(start, '?>', 'pi', i + 2)) break;
    } else if (text.startsWith('<!', i)) {
      // DOCTYPE, possibly with an internal subset in [...]
      let depth = 0;
      let quote = '';
      let j = i + 2;
      for (; j < n; j++) {
        const c = text[j];
        if (quote) { if (c === quote) quote = ''; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      if (j >= n) { tokens.push({ kind: 'incomplete', start, end: n }); break; }
      tokens.push({ kind: 'doctype', start, end: j + 1 });
      i = j + 1;
    } else if (text[i + 1] === '/') {
      const name = readName(text, i + 2);
      const end = tagEnd(text, i + 2 + name.length);
      if (end < 0) { tokens.push({ kind: 'incomplete', start, end: n }); break; }
      tokens.push({ kind: 'end', start, end, name, nameStart: i + 2 });
      i = end;
    } else {
      const name = readName(text, i + 1);
      if (!name) {
        // A lone '<': not a tag
        tokens.push({ kind: 'text', start, end: i + 1 });
        i++;
        continue;
      }
      const end = tagEnd(text, i + 1 + name.length);
      if (end < 0) { tokens.push({ kind: 'incomplete', start, end: n }); break; }
      tokens.push({ kind: 'start', start, end, name, nameStart: i + 1, selfClosing: text[end - 2] === '/' });
      i = end;
    }
  }
  return tokens;
}

// ---------------------------------------------------------------------------------------------------
// Well-formedness

export interface XmlProblem {
  message: string;
  // Offsets of the text to mark
  start: number;
  end: number;
}

const ENTITY_REFERENCE = /&(?:#[0-9]+|#x[0-9a-fA-F]+|[^\s&;<>"'=/]+);/y;

/** The first '&' that doesn't start an entity or character reference, in text or in attribute values */
function findBareAmpersand(text: string, tokens: XmlToken[]): number {
  for (const token of tokens) {
    if (token.kind !== 'text' && token.kind !== 'start') continue;
    for (let i = text.indexOf('&', token.start); i >= 0 && i < token.end; i = text.indexOf('&', i + 1)) {
      ENTITY_REFERENCE.lastIndex = i;
      if (!ENTITY_REFERENCE.test(text)) return i;
    }
  }
  return -1;
}

const lineStart = (text: string, offset: number) => text.lastIndexOf('\n', offset - 1) + 1;

/** Text to mark for an error that the parser reports just after offset: from the last '<' on that line */
function spanBefore(text: string, offset: number): { start: number; end: number } {
  const end = Math.max(0, Math.min(offset, text.length));
  const lt = text.lastIndexOf('<', end - 1);
  if (lt >= lineStart(text, end) && lt < end) return { start: lt, end };
  return { start: Math.max(0, end - 1), end: Math.max(end, 1) };
}

const sentence = (message: string) => {
  const m = message.replace(/^\d+:\d+: /, '').replace(/\.$/, '');
  return m.charAt(0).toUpperCase() + m.slice(1);
};

const lineOf = (text: string, offset: number) => {
  let line = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) line++;
  return line;
};

/**
 * The first well-formedness error in an XML document (including namespace errors, such as an
 * undeclared prefix), or null if there is none.
 */
export function checkWellFormed(text: string): XmlProblem | null {
  const parser = new SaxesParser({ xmlns: true, position: true });
  // Elements that are open, with the offset of their '<'
  const open: { name: string; start: number }[] = [];
  let problem: XmlProblem | null = null;
  // Where the parser was when it found the problem, which can be well after the text it marks
  let detectedAt = Infinity;
  // With an external DTD or parameter entities, entities can be defined where this can't see them
  let unknownEntitiesAllowed = false;
  const report = (p: XmlProblem) => {
    if (problem) return;
    problem = p;
    detectedAt = parser.position;
  };

  parser.on('doctype', doctype => {
    const declaration = /<!ENTITY\s+([^\s%]+)\s+(["'])([\s\S]*?)\2\s*>/g;
    for (let m = declaration.exec(doctype); m; m = declaration.exec(doctype)) {
      parser.ENTITIES[m[1]] = m[3];
    }
    if (/\b(SYSTEM|PUBLIC)\b|%/.test(doctype)) unknownEntitiesAllowed = true;
  });
  parser.on('opentagstart', tag => {
    open.push({ name: tag.name, start: text.lastIndexOf(`<${tag.name}`, parser.position) });
  });
  parser.on('closetag', tag => {
    const element = open.pop();
    if (tag.isSelfClosing || !element) return;
    // The parser closes the element even if the end tag has another name; it reports that after this event
    const endTag = text.lastIndexOf('</', parser.position - 1);
    const found = endTag >= 0 ? readName(text, endTag + 2) : '';
    if (endTag >= 0 && found !== element.name) {
      report({
        message: `Expected </${element.name}> to close <${element.name}> from line ${lineOf(text, element.start)}, found </${found}>`,
        start: endTag,
        end: parser.position,
      });
    }
  });
  parser.on('error', error => {
    const message = error.message;
    if (unknownEntitiesAllowed && /undefined entity/.test(message)) return;
    const unclosed = /unclosed tag: (\S+)/.exec(message);
    if (unclosed && open.length) {
      // At the end of the document: mark the start tag of the outermost element still open
      const element = open[0];
      report({ message: `<${element.name}> is never closed`, start: element.start, end: element.start + element.name.length + 1 });
      return;
    }
    report({ message: sentence(message), ...spanBefore(text, parser.position) });
  });
  try {
    parser.write(text).close();
  } catch (e) {
    report({ message: sentence(String((e as Error)?.message ?? e)), ...spanBefore(text, text.length) });
  }

  const ampersand = findBareAmpersand(text, tokenize(text));
  // The parser takes a bare '&' as the start of an entity name and only notices something is wrong later
  if (ampersand >= 0 && ampersand < detectedAt) {
    return { message: "'&' must start an entity reference such as &amp;", start: ampersand, end: ampersand + 1 };
  }
  return problem;
}

// ---------------------------------------------------------------------------------------------------
// Formatting

interface ElementNode {
  kind: 'element';
  name: string;
  start: XmlToken;
  end: XmlToken | null;
  children: Node[];
}
type Node = ElementNode | { kind: 'text' | 'comment' | 'cdata' | 'pi' | 'doctype'; start: number; end: number };

const XSLT_NAMESPACE = 'http://www.w3.org/1999/XSL/Transform';

/**
 * Re-indents a well-formed XML document. Returns null if it isn't well-formed.
 *
 * Only whitespace between tags changes, and only where it can't matter:
 * - An element that contains text (mixed content), CDATA, or nothing but whitespace is kept as it is,
 *   and so is xsl:text and anything with xml:space="preserve".
 * - In an XSLT stylesheet, where whitespace-only text is ignored, every child element goes on its own line.
 * - In other XML, whitespace-only text is data the stylesheet may copy, so line breaks are neither added
 *   nor removed: only the indentation after an existing line break changes.
 */
export function formatXml(text: string, indentUnit = '  '): string | null {
  if (checkWellFormed(text)) return null;
  const tokens = tokenize(text);
  const root: ElementNode = { kind: 'element', name: '', start: tokens[0], end: null, children: [] };
  const stack: ElementNode[] = [root];
  for (const token of tokens) {
    const parent = stack[stack.length - 1];
    if (token.kind === 'start') {
      const element: ElementNode = { kind: 'element', name: token.name, start: token, end: null, children: [] };
      parent.children.push(element);
      if (!token.selfClosing) stack.push(element);
    } else if (token.kind === 'end') {
      parent.end = token;
      stack.pop();
    } else if (token.kind !== 'incomplete') {
      parent.children.push({ kind: token.kind, start: token.start, end: token.end });
    }
  }

  const raw = (from: number, to: number) => text.slice(from, to);
  const isWhitespace = (node: Node) => node.kind === 'text' && raw(node.start, node.end).trim() === '';
  const documentElement = root.children.find((c): c is ElementNode => c.kind === 'element');
  const isStylesheet = !!documentElement &&
    /^(?:[^:]+:)?(stylesheet|transform)$/.test(documentElement.name) &&
    raw(documentElement.start.start, documentElement.start.end).includes(XSLT_NAMESPACE);

  const keepAsIs = (element: ElementNode): boolean => {
    const startTag = raw(element.start.start, element.start.end);
    return element.name === 'xsl:text' ||
      /\sxml:space\s*=\s*["']preserve["']/.test(startTag) ||
      element.children.every(isWhitespace) ||
      element.children.some(c => c.kind === 'cdata' || (c.kind === 'text' && !isWhitespace(c)));
  };

  // Whitespace that goes before a child at the given depth, replacing the whitespace `gap` that was there
  const separator = (gap: string, depth: number): string => {
    if (!isStylesheet) {
      // The whitespace is data: keep every line break and anything before the last one, and replace
      // only the indentation after it
      const lastNewline = gap.lastIndexOf('\n');
      return lastNewline < 0 ? gap : gap.slice(0, lastNewline + 1) + indentUnit.repeat(depth);
    }
    // In a stylesheet whitespace-only text is ignored: one child per line, and at most one blank line
    const newlines = (gap.match(/\n/g) ?? []).length;
    return '\n'.repeat(Math.min(Math.max(newlines, 1), 2)) + indentUnit.repeat(depth);
  };

  const formatElement = (element: ElementNode, depth: number): string => {
    const startTag = raw(element.start.start, element.start.end);
    if (!element.end) return startTag;
    const endTag = raw(element.end.start, element.end.end);
    if (keepAsIs(element)) return raw(element.start.start, element.end.end);
    let out = startTag;
    let gap = '';
    for (const child of element.children) {
      if (child.kind === 'text') { gap += raw(child.start, child.end); continue; }
      out += separator(gap, depth + 1) + formatNode(child, depth + 1);
      gap = '';
    }
    return out + separator(gap, depth) + endTag;
  };

  const formatNode = (node: Node, depth: number): string =>
    node.kind === 'element' ? formatElement(node, depth) : raw(node.start, node.end);

  // Outside the document element whitespace never matters: one construct per line
  const top = root.children.filter(c => !isWhitespace(c)).map(c => formatNode(c, 0));
  return top.join('\n') + (/\n\s*$/.test(text) ? '\n' : '');
}

// ---------------------------------------------------------------------------------------------------
// Tags

/**
 * The name to close when the user has just typed the '>' at the end of `before` (the text up to the
 * cursor), or null if that '>' doesn't end a start tag that needs closing. `after` is the text after the
 * cursor: nothing is inserted if the end tag already follows.
 */
export function tagToClose(before: string, after: string): string | null {
  if (!before.endsWith('>')) return null;
  const tokens = tokenize(before);
  const last = tokens[tokens.length - 1];
  if (!last || last.kind !== 'start' || last.selfClosing || last.end !== before.length) return null;
  return after.startsWith(`</${last.name}`) ? null : last.name;
}

/**
 * The name ranges (offsets) of a start tag and its end tag when the offset is in one of the two names,
 * for renaming both at once. Null if the offset isn't in a tag name or the tag has no partner.
 */
export function matchingTagNames(text: string, offset: number): { start: number; end: number }[] | null {
  const tokens = tokenize(text);
  const index = tokens.findIndex(t =>
    (t.kind === 'start' || t.kind === 'end') && offset >= t.nameStart && offset <= t.nameStart + t.name.length);
  if (index < 0) return null;
  const tag = tokens[index] as Extract<XmlToken, { kind: 'start' | 'end' }>;
  if (tag.kind === 'start' && tag.selfClosing) return null;
  const forward = tag.kind === 'start';
  let depth = 0;
  for (let i = index + (forward ? 1 : -1); i >= 0 && i < tokens.length; i += forward ? 1 : -1) {
    const t = tokens[i];
    if (t.kind !== 'start' && t.kind !== 'end') continue;
    if (t.kind === 'start' && t.selfClosing) continue;
    const opens = (t.kind === 'start') === forward;
    if (opens) { depth++; continue; }
    if (depth > 0) { depth--; continue; }
    // The partner: only if the names agree, otherwise renaming would pair the wrong tags
    if (t.name !== tag.name) return null;
    const ranges = [
      { start: tag.nameStart, end: tag.nameStart + tag.name.length },
      { start: t.nameStart, end: t.nameStart + t.name.length },
    ];
    return forward ? ranges : ranges.reverse();
  }
  return null;
}
