import { describe, expect, it } from 'vitest';
import iconv from 'iconv-lite';
import { declaredEncoding, decodeXml, encodeXml } from '../../src/main/xmlEncoding';

const xml = (encoding: string | null, text: string) =>
  `<?xml version="1.0"${encoding ? ` encoding="${encoding}"` : ''}?>\r\n<a>${text}</a>\n`;
const bom = (...bytes: number[]) => Buffer.from(bytes);
const BE = bom(0xfe, 0xff);
const LE = bom(0xff, 0xfe);
const UTF8 = bom(0xef, 0xbb, 0xbf);

// Files as they are on disk, and the text the editor must show for them
const files: [string, Buffer, string][] = [
  ['UTF-8', Buffer.from(xml('UTF-8', 'Müller € 😀')), xml('UTF-8', 'Müller € 😀')],
  ['no declaration', Buffer.from('<a>Müller</a>'), '<a>Müller</a>'],
  ['UTF-8 with a BOM', Buffer.concat([UTF8, Buffer.from(xml('UTF-8', 'Müller'))]), xml('UTF-8', 'Müller')],
  ['ISO-8859-1', Buffer.from(xml('ISO-8859-1', 'Müller'), 'latin1'), xml('ISO-8859-1', 'Müller')],
  ['ISO-8859-2', iconv.encode(xml('ISO-8859-2', 'Ştefan ţară'), 'iso-8859-2'), xml('ISO-8859-2', 'Ştefan ţară')],
  ['windows-1252', iconv.encode(xml('windows-1252', '€ “Müller”'), 'windows-1252'), xml('windows-1252', '€ “Müller”')],
  ['Shift_JIS', iconv.encode(xml('Shift_JIS', '請求書'), 'shift_jis'), xml('Shift_JIS', '請求書')],
  ['UTF-16 LE with a BOM', Buffer.concat([LE, iconv.encode(xml('UTF-16', 'Müller €'), 'utf-16le')]), xml('UTF-16', 'Müller €')],
  ['UTF-16 BE with a BOM', Buffer.concat([BE, iconv.encode(xml('UTF-16', 'Müller €'), 'utf-16be')]), xml('UTF-16', 'Müller €')],
  ['UTF-16 LE without a BOM', iconv.encode(xml('UTF-16LE', 'Müller'), 'utf-16le'), xml('UTF-16LE', 'Müller')],
  // .NET's StringWriter declares UTF-16 even when the text is then saved as UTF-8
  ['UTF-8 declared as UTF-16', Buffer.from(xml('utf-16', 'Müller')), xml('utf-16', 'Müller')],
  ['an empty file', Buffer.alloc(0), ''],
];

describe('reading and saving', () => {
  it.each(files)('%s: shows the text, and saving it unchanged keeps the bytes', (_name, data, text) => {
    expect(decodeXml(data)).toBe(text);
    expect(encodeXml(text, data)).toEqual(data);
  });

  it.each(files.filter(([name]) => name !== 'an empty file'))('%s: an edit keeps the encoding', (_name, data, text) => {
    const edited = text.replace('</a>', '!</a>');
    const saved = encodeXml(edited, data);
    expect(decodeXml(saved)).toBe(edited);
    expect(saved.subarray(0, 8)).toEqual(data.subarray(0, 8));
  });
});

describe('decodeXml', () => {
  it('refuses bytes that are not valid in the encoding', () => {
    expect(() => decodeXml(Buffer.from(xml('UTF-8', 'Müller'), 'latin1'))).toThrow("isn't valid UTF-8");
    expect(() => decodeXml(Buffer.from('<a>Müller</a>', 'latin1'))).toThrow("isn't valid UTF-8");
  });

  it.each(['no-such-encoding', 'hex', 'base64', 'UTF-7', 'UTF-32'])('refuses the encoding %s', name => {
    expect(() => decodeXml(Buffer.from(xml(name, 'x')))).toThrow(`"${name}" in the XML declaration isn't supported`);
  });
});

describe('encodeXml', () => {
  const latin1 = Buffer.from(xml('ISO-8859-1', 'Müller'), 'latin1');

  it('uses the new encoding when the declaration changes', () => {
    const utf8 = xml('UTF-8', 'Müller €');
    expect(encodeXml(utf8, latin1)).toEqual(Buffer.from(utf8));
    expect(encodeXml('<a>ü</a>', latin1)).toEqual(Buffer.from('<a>ü</a>'));
    expect(encodeXml(xml('ISO-8859-1', 'Müller'), Buffer.from(utf8))).toEqual(latin1);
    expect(encodeXml(xml('UTF-16', 'x'), latin1).subarray(0, 2)).toEqual(LE);
  });

  it('uses the declaration for a new or empty file', () => {
    expect(encodeXml(xml('ISO-8859-1', 'Müller'), null)).toEqual(latin1);
    expect(encodeXml(xml('ISO-8859-1', 'Müller'), Buffer.alloc(0))).toEqual(latin1);
  });

  it('refuses a character that the encoding does not have, and says where it is', () => {
    expect(() => encodeXml(xml('ISO-8859-1', '5 €'), latin1)).toThrow('"€" on line 2 can\'t be saved in ISO-8859-1. Write it as &#8364;');
    expect(() => encodeXml(xml('ISO-8859-1', '😀'), latin1)).toThrow('&#128512;');
  });

  it('refuses an encoding it does not know', () => {
    expect(() => encodeXml(xml('ISO-88', 'x'), latin1)).toThrow('"ISO-88"');
  });
});

describe('declaredEncoding', () => {
  it('reads only the XML declaration', () => {
    expect(declaredEncoding("<?xml version='1.0' encoding = 'latin1' standalone='yes'?><a/>")).toBe('latin1');
    expect(declaredEncoding('<?xml version="1.0"?><a encoding="latin1"/>')).toBeNull();
    expect(declaredEncoding('<?xml-stylesheet encoding="latin1"?><a/>')).toBeNull();
    expect(declaredEncoding('<a/>')).toBeNull();
  });
});
