import { describe, expect, it } from 'vitest';
// @ts-expect-error A plain script without types
import { releaseNotes } from '../../scripts/release-notes.mjs';

const changelog = [
  '# Changelog', '', 'Headings look like `## 9.9.9`.', '',
  '## 1.10.0 - 2026-03-01', '', '### New', '', '- Ten', '',
  '## 1.1.0', '', '- One', '',
  '## 1.0.0 - 2026-01-01', '',
].join('\r\n');

describe('releaseNotes', () => {
  it("returns only the version's own section, without the heading", () => {
    expect(releaseNotes(changelog, '1.10.0')).toBe('### New\n\n- Ten');
    expect(releaseNotes(changelog, '1.1.0')).toBe('- One');
  });

  it('refuses a missing or empty section and other kinds of versions', () => {
    expect(() => releaseNotes(changelog, '1.1.1')).toThrow('no "## 1.1.1" section');
    expect(() => releaseNotes(changelog, '9.9.9')).toThrow('no "## 9.9.9" section');
    expect(() => releaseNotes(changelog, '1.0.0')).toThrow('is empty');
    expect(() => releaseNotes(changelog, '1.0.0-beta.1')).toThrow("isn't a version like 1.2.3");
  });
});
