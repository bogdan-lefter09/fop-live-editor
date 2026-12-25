import iconv from 'iconv-lite';

// Reads and writes XML files in their own encoding, so that opening and saving a file never changes
// characters. Anything that can't be converted back to the same bytes or text is an error.

interface FileFormat {
  // Name for iconv-lite
  encoding: string;
  bom: Buffer;
}

const NO_BOM = Buffer.alloc(0);
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const UTF16LE_BOM = Buffer.from([0xff, 0xfe]);
const UTF16BE_BOM = Buffer.from([0xfe, 0xff]);
const UTF8: FileFormat = { encoding: 'utf-8', bom: NO_BOM };

// iconv-lite also has these, but they aren't character encodings an XML parser would accept
const NOT_FOR_XML = /^(hex|base64|binary|utf-?7(-?imap)?|utf-?32(le|be)?|ucs-?4(le|be)?)$/i;

const startsWith = (data: Buffer, ...bytes: number[]) => bytes.every((byte, i) => data[i] === byte);

/** The encoding named in the XML declaration, or null */
export function declaredEncoding(text: string): string | null {
  return /^<\?xml\s[^>]*?\sencoding\s*=\s*(["'])([A-Za-z][\w.:-]*)\1/.exec(text)?.[2] ?? null;
}

function formatForDeclaration(declared: string | null): FileFormat {
  if (declared === null) return UTF8;
  if (/^utf-?16(le)?$/i.test(declared)) return { encoding: 'utf-16le', bom: UTF16LE_BOM };
  if (/^utf-?16be$/i.test(declared)) return { encoding: 'utf-16be', bom: UTF16BE_BOM };
  if (NOT_FOR_XML.test(declared) || !iconv.encodingExists(declared)) {
    throw new Error(`The encoding "${declared}" in the XML declaration isn't supported.`);
  }
  return { encoding: declared, bom: NO_BOM };
}

function detectFormat(data: Buffer): FileFormat {
  if (startsWith(data, 0xff, 0xfe, 0, 0) || startsWith(data, 0, 0, 0xfe, 0xff)) {
    throw new Error("The encoding UTF-32 isn't supported.");
  }
  if (startsWith(data, 0xef, 0xbb, 0xbf)) return { encoding: 'utf-8', bom: UTF8_BOM };
  if (startsWith(data, 0xff, 0xfe)) return { encoding: 'utf-16le', bom: UTF16LE_BOM };
  if (startsWith(data, 0xfe, 0xff)) return { encoding: 'utf-16be', bom: UTF16BE_BOM };
  // UTF-16 without a byte order mark: "<?"
  if (startsWith(data, 0x3c, 0, 0x3f, 0)) return { encoding: 'utf-16le', bom: NO_BOM };
  if (startsWith(data, 0, 0x3c, 0, 0x3f)) return { encoding: 'utf-16be', bom: NO_BOM };

  // Every other encoding has the declaration in ASCII
  const declared = declaredEncoding(data.toString('latin1', 0, 1024));
  // So this can't be UTF-16, whatever it says. Open it as UTF-8, so the declaration can be corrected.
  if (declared !== null && /^utf-?16/i.test(declared)) return UTF8;
  return formatForDeclaration(declared);
}

function decodeAs(data: Buffer, format: FileFormat): string {
  return iconv.decode(data.subarray(format.bom.length), format.encoding, { stripBOM: false });
}

function encodeAs(text: string, format: FileFormat): Buffer {
  return Buffer.concat([format.bom, iconv.encode(text, format.encoding, { addBOM: false })]);
}

/** Decodes a file's bytes. Throws if they aren't valid in the file's encoding, or it isn't supported. */
export function decodeXml(data: Buffer): string {
  const format = detectFormat(data);
  const text = decodeAs(data, format);
  if (!encodeAs(text, format).equals(data)) {
    throw new Error(
      `The file isn't valid ${format.encoding.toUpperCase()}, so opening it would damage some characters. ` +
      'Correct the encoding in its XML declaration, or convert the file.'
    );
  }
  return text;
}

/** The format to save `text` in. `previous` is the file's current content on disk, if it exists. */
function formatForSaving(text: string, previous: Buffer | null): FileFormat {
  const declared = declaredEncoding(text);
  if (previous && previous.length > 0) {
    let current: FileFormat | null = null;
    try {
      current = detectFormat(previous);
    } catch {
      // Replaced by something else since it was opened: the declaration decides
    }
    // The file changes its encoding only when the declaration changes
    if (current && declaredEncoding(decodeAs(previous, current)) === declared) return current;
  }
  return formatForDeclaration(declared);
}

/** Encodes text for saving over `previous`. Throws if the encoding can't hold one of the characters. */
export function encodeXml(text: string, previous: Buffer | null): Buffer {
  const format = formatForSaving(text, previous);
  const data = encodeAs(text, format);
  if (decodeAs(data, format) !== text) {
    let line = 1;
    for (const char of text) {
      if (char === '\n') line++;
      if (iconv.decode(iconv.encode(char, format.encoding), format.encoding, { stripBOM: false }) !== char) {
        throw new Error(
          `"${char}" on line ${line} can't be saved in ${format.encoding.toUpperCase()}. ` +
          `Write it as &#${char.codePointAt(0)}; or change the encoding in the XML declaration to UTF-8.`
        );
      }
    }
    throw new Error(`The text can't be saved in ${format.encoding.toUpperCase()}.`);
  }
  return data;
}
