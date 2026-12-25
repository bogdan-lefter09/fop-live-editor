// Prints a version's section of CHANGELOG.md, without its heading. Used by .github/workflows/release.yml.
// Usage: node scripts/release-notes.mjs <version>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The text under "## <version>" (a date may follow the version), up to the next "## " heading */
export function releaseNotes(changelog, version) {
  // The auto-updater reads latest.yml, which electron-builder names differently for versions like 1.0.0-beta.1
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" isn't a version like 1.2.3.`);
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => /^## /.test(line) && line.split(/\s+/)[1] === version);
  if (start === -1) throw new Error(`CHANGELOG.md has no "## ${version}" section.`);
  const length = lines.slice(start + 1).findIndex((line) => /^## /.test(line));
  const notes = lines.slice(start + 1, length === -1 ? undefined : start + 1 + length).join('\n').trim();
  if (!notes) throw new Error(`The "## ${version}" section of CHANGELOG.md is empty.`);
  return notes;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'CHANGELOG.md');
  try {
    console.log(releaseNotes(fs.readFileSync(file, 'utf8'), process.argv[2] ?? ''));
  } catch (error) {
    console.error(`release-notes: ${error.message}`);
    process.exit(1);
  }
}
