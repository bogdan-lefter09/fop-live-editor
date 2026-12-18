// Compiles assets/bundled/fop/server/FopServer.java for Java 8, the bundled JRE's version.
// Downloads gson into the same folder (checksum verified) if it's missing.
// Usage: npm run build:fop-server. Needs a JDK: FOP_JAVA_HOME, JAVA_HOME or javac on PATH.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fopDir = path.join(root, 'assets', 'bundled', 'fop');
const serverDir = path.join(fopDir, 'server');
const source = path.join(serverDir, 'FopServer.java');

const GSON_FILE = 'gson-2.10.1.jar';
const GSON_URL = 'https://repo1.maven.org/maven2/com/google/code/gson/gson/2.10.1/gson-2.10.1.jar';
const GSON_SHA256 = '4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593';

function fail(message) {
  console.error(`build-fop-server: ${message}`);
  process.exit(1);
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

const jarsIn = (dir) =>
  fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jar')).map((f) => path.join(dir, f)) : [];

function findJavac() {
  const exe = process.platform === 'win32' ? 'javac.exe' : 'javac';
  for (const name of ['FOP_JAVA_HOME', 'JAVA_HOME']) {
    const home = process.env[name];
    if (!home) continue;
    const javac = path.join(home, 'bin', exe);
    if (fs.existsSync(javac)) return javac;
    console.warn(`build-fop-server: ${name} is set to ${home}, but it has no bin/${exe} (a JRE instead of a JDK?)`);
  }
  try {
    execFileSync('javac', ['-version'], { stdio: 'ignore' });
    return 'javac';
  } catch {
    return null;
  }
}

// `javac -version` prints "javac 1.8.0_471" or "javac 21.0.2" (on stderr for Java 8)
function javacMajorVersion(javac) {
  const { stdout, stderr } = spawnSync(javac, ['-version'], { encoding: 'utf8' });
  const out = `${stdout ?? ''}${stderr ?? ''}`;
  const match = /javac (\d+)(?:\.(\d+))?/.exec(out);
  if (!match) return null;
  const major = Number(match[1]);
  return major === 1 ? Number(match[2]) : major;
}

async function ensureGson() {
  const target = path.join(serverDir, GSON_FILE);
  if (fs.existsSync(target)) {
    if (sha256(fs.readFileSync(target)) !== GSON_SHA256) {
      fail(`${target} doesn't match the expected SHA-256. Delete it and run this script again to download it.`);
    }
    return target;
  }
  console.log(`Downloading ${GSON_FILE} from Maven Central...`);
  let response;
  try {
    response = await fetch(GSON_URL);
  } catch (err) {
    fail(`couldn't download ${GSON_URL}: ${err.message}`);
  }
  if (!response.ok) fail(`couldn't download ${GSON_URL}: HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (sha256(data) !== GSON_SHA256) fail(`the downloaded ${GSON_FILE} doesn't match the expected SHA-256; not saving it.`);
  fs.writeFileSync(target, data);
  return target;
}

async function main() {
  if (!fs.existsSync(source)) fail(`${source} not found.`);
  const fopJars = [...jarsIn(path.join(fopDir, 'build')), ...jarsIn(path.join(fopDir, 'lib'))];
  if (!fopJars.some((jar) => path.basename(jar).startsWith('fop'))) {
    fail(`Apache FOP not found in ${fopDir} (expected build/fop-*.jar and lib/). See "Prerequisites" in the README.`);
  }

  const javac = findJavac();
  if (!javac) fail('no JDK found. Set JAVA_HOME (or FOP_JAVA_HOME) to a JDK 8 or newer, or put javac on PATH.');
  const major = javacMajorVersion(javac);
  if (major === null) fail(`couldn't read the version of ${javac}.`);
  if (major < 8) fail(`${javac} is Java ${major}; a JDK 8 or newer is needed.`);

  const gson = await ensureGson();

  // Remove old classes so renamed or deleted inner classes don't linger
  for (const file of fs.readdirSync(serverDir)) {
    if (/^FopServer(\$.*)?\.class$/.test(file)) fs.rmSync(path.join(serverDir, file));
  }

  // JDK 9+ has --release, which also checks against the Java 8 API. JDK 8 itself has no --release.
  const target = major >= 9 ? ['--release', '8', '-Xlint:-options'] : ['-source', '8', '-target', '8'];
  const classpath = [...fopJars, gson].join(path.delimiter);
  console.log(`Compiling FopServer.java with ${javac} (Java ${major}), target Java 8...`);
  try {
    execFileSync(javac, [...target, '-encoding', 'UTF-8', '-cp', classpath, '-d', serverDir, source], { stdio: 'inherit' });
  } catch {
    fail('javac failed (see the errors above).');
  }
  console.log(`FopServer built in ${path.relative(root, serverDir)}`);
}

await main();
