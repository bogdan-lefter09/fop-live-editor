import { describe, expect, it } from 'vitest';
import { checkWellFormed, formatXml, matchingTagNames, tagToClose, tokenize } from '../../src/renderer/xmlEditing';

// The marked text of a problem
const marked = (text: string) => {
  const p = checkWellFormed(text);
  return p && { message: p.message, text: text.slice(p.start, p.end) };
};

describe('tokenize', () => {
  it('splits tags, text and the other constructs', () => {
    const xml = '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><a b="1>2"><!-- c --><![CDATA[<d>]]>t<e/></a>';
    expect(tokenize(xml).map(t => [t.kind, xml.slice(t.start, t.end)])).toEqual([
      ['pi', '<?xml version="1.0"?>'],
      ['doctype', '<!DOCTYPE a [<!ENTITY x "y">]>'],
      ['start', '<a b="1>2">'],
      ['comment', '<!-- c -->'],
      ['cdata', '<![CDATA[<d>]]>'],
      ['text', 't'],
      ['start', '<e/>'],
      ['end', '</a>'],
    ]);
  });

  it('marks an unterminated construct as incomplete', () => {
    expect(tokenize('<a><b x="1').map(t => t.kind)).toEqual(['start', 'incomplete']);
    expect(tokenize('<a><!-- x').map(t => t.kind)).toEqual(['start', 'incomplete']);
  });
});

describe('checkWellFormed', () => {
  it('accepts well-formed XML and XSL', () => {
    expect(checkWellFormed('<?xml version="1.0"?>\n<a x="1">&amp;&#160;&#xA0;<b/></a>\n')).toBeNull();
    expect(checkWellFormed(
      '<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">' +
      '<xsl:template match="/"><fo:block/></xsl:template></xsl:stylesheet>')).toBeNull();
  });

  it('reports a missing end tag at the end tag that was found, naming the open element and its line', () => {
    const xml = '<a>\n  <b>\n</a>';
    expect(marked(xml)).toEqual({ message: 'Expected </b> to close <b> from line 2, found </a>', text: '</a>' });
  });

  it('reports an element that is never closed at its start tag', () => {
    expect(marked('<a>\n  <b></b>\n')).toEqual({ message: '<a> is never closed', text: '<a' });
  });

  it('reports a bare ampersand', () => {
    expect(marked('<a><b>Tom & Jerry</b></a>')).toEqual({ message: "'&' must start an entity reference such as &amp;", text: '&' });
    expect(marked('<a x="&"/>')?.text).toBe('&');
  });

  it('reports namespace errors', () => {
    expect(marked('<fo:block/>')?.message).toMatch(/unbound namespace prefix/i);
  });

  it('reports duplicate attributes and more than one root', () => {
    expect(checkWellFormed('<a x="1" x="2"/>')?.message).toMatch(/duplicate attribute/i);
    expect(checkWellFormed('<a/><b/>')?.message).toMatch(/only one root/i);
  });

  it('accepts entities declared in the internal DTD subset', () => {
    expect(checkWellFormed('<!DOCTYPE x [<!ENTITY nbsp "&#160;">]><x>&nbsp;</x>')).toBeNull();
    expect(checkWellFormed('<x>&nbsp;</x>')?.message).toMatch(/undefined entity/i);
  });

  it('accepts unknown entities when a DTD outside the file may declare them', () => {
    expect(checkWellFormed('<!DOCTYPE x SYSTEM "x.dtd"><x>&nbsp;</x>')).toBeNull();
  });

  it('reports an empty document', () => {
    expect(checkWellFormed('')).not.toBeNull();
  });
});

describe('formatXml', () => {
  const XSL = 'xmlns:xsl="http://www.w3.org/1999/XSL/Transform"';

  it('returns null for XML that is not well-formed', () => {
    expect(formatXml('<a><b></a>')).toBeNull();
  });

  it('puts each child element of a stylesheet on its own, indented line', () => {
    const xsl = `<xsl:stylesheet version="1.0" ${XSL}><xsl:template match="/"><root><child/></root></xsl:template></xsl:stylesheet>`;
    expect(formatXml(xsl)).toBe(
      `<xsl:stylesheet version="1.0" ${XSL}>\n` +
      '  <xsl:template match="/">\n' +
      '    <root>\n' +
      '      <child/>\n' +
      '    </root>\n' +
      '  </xsl:template>\n' +
      '</xsl:stylesheet>');
  });

  it('re-indents existing line breaks', () => {
    expect(formatXml('<a>\n<b>\n        <c/>\n</b>\n</a>\n', '\t')).toBe('<a>\n\t<b>\n\t\t<c/>\n\t</b>\n</a>\n');
  });

  it('keeps one blank line at most in a stylesheet', () => {
    const open = `<xsl:stylesheet version="1.0" ${XSL}>`;
    expect(formatXml(`${open}\n\n\n\n<xsl:template/>\n</xsl:stylesheet>`)).toBe(`${open}\n\n  <xsl:template/>\n</xsl:stylesheet>`);
  });

  it('in other XML, keeps every line break and the whitespace before it, and only re-indents', () => {
    // The whitespace may reach the PDF, e.g. in a block with linefeed-treatment="preserve"
    expect(formatXml('<a>\n\n\n\n<b/>\n</a>')).toBe('<a>\n\n\n\n  <b/>\n</a>');
    expect(formatXml('<a>  \n<b/> \t\n</a>')).toBe('<a>  \n  <b/> \t\n</a>');
  });

  it('in XML other than a stylesheet, neither adds nor removes line breaks', () => {
    // The space between the two elements, or its absence, may be copied to the output
    expect(formatXml('<name><first>A</first> <last>B</last></name>')).toBe('<name><first>A</first> <last>B</last></name>');
    expect(formatXml('<name><first>A</first><last>B</last></name>')).toBe('<name><first>A</first><last>B</last></name>');
  });

  it('keeps mixed content, CDATA, xsl:text and xml:space="preserve" exactly as they are', () => {
    const body = [
      '<fo:block>Total:   <xsl:value-of select="t"/>\n      EUR</fo:block>',
      '<xsl:text>  a\n b  </xsl:text>',
      '<pre xml:space="preserve">\n   <b/>\n</pre>',
      '<c><![CDATA[ x ]]></c>',
      '<d>   </d>',
    ];
    const xsl = `<xsl:stylesheet version="1.0" ${XSL} xmlns:fo="http://www.w3.org/1999/XSL/Format"><xsl:template match="/">${body.join('')}</xsl:template></xsl:stylesheet>`;
    const formatted = formatXml(xsl)!;
    for (const part of body) expect(formatted).toContain(part);
  });

  it('keeps comments, processing instructions and the DOCTYPE, one per line before the root', () => {
    expect(formatXml('<?xml version="1.0"?><!DOCTYPE a><!-- c --><a>\n<!-- d -->\n</a>'))
      .toBe('<?xml version="1.0"?>\n<!DOCTYPE a>\n<!-- c -->\n<a>\n  <!-- d -->\n</a>');
  });

  it('keeps the text unchanged apart from whitespace between tags', () => {
    const xml = '<a>\n<b x="1"\n   y="2">t</b>\n      <c>\n<d/></c>\n</a>';
    const strip = (s: string) => s.replace(/>\s+</g, '><');
    expect(strip(formatXml(xml)!)).toBe(strip(xml));
    // Formatting twice changes nothing more
    expect(formatXml(formatXml(xml)!)).toBe(formatXml(xml));
  });
});

describe('tagToClose', () => {
  it('names the element whose start tag was just completed', () => {
    expect(tagToClose('<a><fo:block>', '')).toBe('fo:block');
    expect(tagToClose('<a><b x="1>2">', '\n</a>')).toBe('b');
  });

  it('closes nothing after an end tag, an empty element, a comment, a PI, or in text', () => {
    expect(tagToClose('<a></a>', '')).toBeNull();
    expect(tagToClose('<a><b/>', '')).toBeNull();
    expect(tagToClose('<a><!-- <b> -->', '')).toBeNull();
    expect(tagToClose('<?xml version="1.0"?>', '')).toBeNull();
    expect(tagToClose('<a>x > y', '')).toBeNull();
    expect(tagToClose('<a><b x="1>', '')).toBeNull();
  });

  it('closes nothing when the end tag is already there', () => {
    expect(tagToClose('<a><b>', '</b></a>')).toBeNull();
  });
});

describe('matchingTagNames', () => {
  const ranges = (xml: string, at: string, nth = 0) => {
    let offset = -1;
    for (let i = 0; i <= nth; i++) offset = xml.indexOf(at, offset + 1);
    // Just after `at`, which ends inside the tag name
    return matchingTagNames(xml, offset + at.length)?.map(r => xml.slice(r.start, r.end) + '@' + r.start);
  };

  it('pairs a start tag with its end tag, from either one, across nested elements of the same name', () => {
    const xml = '<a><b><b></b></b></a>';
    expect(ranges(xml, '<b')).toEqual(['b@4', 'b@15']);
    expect(ranges(xml, '</b', 1)).toEqual(['b@4', 'b@15']);
    expect(ranges(xml, '<b', 1)).toEqual(['b@7', 'b@11']);
  });

  it('pairs nothing for an empty element, outside a tag name, or when the names differ', () => {
    expect(ranges('<a><b/></a>', '<b')).toBeUndefined();
    expect(matchingTagNames('<a>text</a>', 4)).toBeNull();
    expect(ranges('<a><b></c></a>', '<b')).toBeUndefined();
  });
});
