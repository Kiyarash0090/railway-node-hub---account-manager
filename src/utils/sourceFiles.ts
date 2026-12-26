/**
 * Turns what the user picked in the browser (a folder or a .zip) into the flat
 * entry list `buildSourceTarball` packages for Railway's /up endpoint.
 *
 * A folder comes in as `File` objects carrying `webkitRelativePath`; a .zip is
 * parsed here because there is no filesystem to shell out to. Only stored and
 * deflated entries are supported — anything else is reported, not guessed at.
 */
import { IgnoreMatcher, type SourceEntry } from './sourceBundle';
import { listZipEntryPaths, readZipEntries } from './zipArchive';

export type { SourceEntry };

/** The server forwards raw bytes with a 250MB cap, so anything near it must be
 *  refused early rather than read into memory and then rejected. */
export const MAX_SOURCE_BYTES = 200 * 1024 * 1024;

/** Files whose contents normally hold local secrets, surfaced as a warning. */
const SENSITIVE_NAMES = /^(\.env(\..+)?|\.npmrc|\.netrc|id_(rsa|ed25519)|.*\.pem|.*\.p12)$/i;

/**
 * Variables Railway injects into every service itself ("added by Railway" in
 * the dashboard). They are read-only for us: writing them back either fails or
 * duplicates what Railway already manages, so they are never shown, counted or
 * sent.
 */
export function isRailwayManagedVariable(key: string): boolean {
  return /^RAILWAY_/i.test(key.trim());
}

/** Drops Railway's own variables from a variable map. */
export function withoutRailwayVariables(vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (!isRailwayManagedVariable(key)) out[key] = value;
  }
  return out;
}

export function isSensitiveFile(path: string): boolean {
  return SENSITIVE_NAMES.test(path.split('/').pop() || '');
}

/** Path components the bundler always drops — never worth reading into memory. */
const NEVER_UPLOADED = new Set(['.git', 'node_modules']);

/** Files read even when an ignore rule matches them, because the UI needs
 *  their contents before bundling: the ignore files themselves, `.env*`
 *  (variable auto-fill) and Dockerfiles (build/start detection). Everything
 *  else that is ignored is never read into memory at all (Phase 5) — it
 *  stays in the entry list as a `data: null` placeholder so listings and
 *  sensitive-file warnings still see the path. */
function mustReadDespiteIgnore(strippedPath: string): boolean {
  const name = strippedPath.split('/').pop() || '';
  if (name === '.gitignore' || name === '.railwayignore') return true;
  if (/^\.env(\.[A-Za-z0-9_-]+)?$/.test(name)) return true;
  const lower = strippedPath.toLowerCase();
  return lower === 'dockerfile' || lower.endsWith('/dockerfile') || /dockerfile\.[a-z]+$/.test(lower);
}

function isIgnoreFile(strippedPath: string): boolean {
  const name = strippedPath.split('/').pop() || '';
  return name === '.gitignore' || name === '.railwayignore';
}

/** The prefix stripCommonRoot will remove later, computed from paths alone
 *  so ignore matching here sees exactly the paths the bundler will see. */
function commonRootPrefix(paths: string[]): string {
  if (paths.length === 0) return '';
  const roots = new Set(paths.map((p) => p.split('/')[0]));
  if (roots.size !== 1) return '';
  const root = [...roots][0];
  if (paths.some((p) => p === root)) return '';
  return `${root}/`;
}

/** Reads a folder picked with `<input webkitdirectory>`. */
export async function readDirectoryFiles(files: FileList | File[]): Promise<SourceEntry[]> {
  const picked: { file: File; relPath: string }[] = [];
  for (const file of Array.from(files)) {
    const relPath = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name)
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    if (file.name === '.DS_Store') continue;
    // Skipped here, not just in the bundler: a project with dependencies
    // installed is mostly node_modules, and reading it would blow the limit
    // (and the tab's memory) for files that would be dropped anyway.
    if (relPath.split('/').some((part) => NEVER_UPLOADED.has(part))) continue;
    picked.push({ file, relPath });
  }

  // Ignore rules are applied BEFORE reading file contents: first the ignore
  // files themselves (small), then everything they don't exclude. The
  // folder's own .gitignore / .railwayignore protect the upload without
  // extra input, and a 300MB ignored dist/ no longer blocks a 10MB source.
  const prefix = commonRootPrefix(picked.map((p) => p.relPath));
  const stripped = (relPath: string) =>
    prefix && relPath.startsWith(prefix) ? relPath.slice(prefix.length) : relPath;

  const ignoreEntries: SourceEntry[] = [];
  for (const { file, relPath } of picked) {
    if (isIgnoreFile(stripped(relPath))) {
      ignoreEntries.push({
        path: relPath,
        data: new Uint8Array(await file.arrayBuffer()),
        directory: false,
      });
    }
  }
  const matcher = new IgnoreMatcher(collectIgnorePatterns(ignoreEntries));

  const entries: SourceEntry[] = [];
  let total = 0;
  for (const { file, relPath } of picked) {
    const path = stripped(relPath);
    if (matcher.ignores(path, false) && !mustReadDespiteIgnore(path)) {
      entries.push({ path: relPath, data: null, directory: false });
      continue;
    }
    total += file.size;
    if (total > MAX_SOURCE_BYTES) {
      throw new Error(
        `حجم سورس انتخابی (${Math.round(total / 1024 / 1024)} مگابایت) بیش از حد مجاز است. پوشه‌های سنگین مثل dist یا build را قبل از انتخاب حذف کنید.`
      );
    }
    entries.push({
      path: relPath,
      data: new Uint8Array(await file.arrayBuffer()),
      directory: false,
    });
  }

  return entries;
}

/** Extracts the ignore files' contents from an entry list. */
export function collectIgnorePatterns(entries: SourceEntry[]): string[] {
  const patterns: string[] = [];
  for (const entry of entries) {
    const name = entry.path.split('/').pop() || '';
    if ((name === '.gitignore' || name === '.railwayignore') && entry.data) {
      patterns.push(...new TextDecoder().decode(entry.data).split(/\r?\n/));
    }
  }
  return patterns;
}

/**
 * Reads the picked `.env` files into Railway variables.
 *
 * Supports what dotenv files actually contain in the wild: `KEY=value`,
 * `export KEY=value`, `#` comments, single/double quotes (with `\n` escapes in
 * double quotes), and multi-line quoted values. Keys already set by the user
 * are left alone — an explicit edit always wins over the file.
 */
export function parseDotEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.replace(/\r\n?/g, '\n').split('\n');

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    line = line.trim().replace(/^export\s+/, '');

    const eq = line.indexOf('=');
    if (eq <= 0) continue;

    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(key)) continue;

    let value = line.slice(eq + 1).trim();

    // A quoted value may continue onto following lines.
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      let body = value.slice(1);
      while (!body.includes(quote) && i + 1 < lines.length) {
        body += '\n' + lines[++i];
      }
      const end = body.indexOf(quote);
      value = end >= 0 ? body.slice(0, end) : body;
      if (quote === '"') {
        value = value
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, '\r')
          .replace(/\\t/g, '\t')
          .replace(/\\"/g, '"');
      }
      out[key] = value;
      continue;
    }

    // Unquoted: drop an inline comment that follows whitespace.
    const hash = value.search(/\s#/);
    if (hash >= 0) value = value.slice(0, hash).trim();
    out[key] = value;
  }

  return out;
}

/** Picks the `.env` file belonging to the selected source and parses it. */
export function extractEnvFromEntries(entries: SourceEntry[]): {
  vars: Record<string, string>;
  fileName: string | null;
} {
  const candidates = entries.filter((e) => {
    if (e.directory || !e.data) return false;
    const parts = e.path.split('/');
    const name = parts[parts.length - 1];
    // `.env` at the project root wins; `.env.example` holds placeholders only.
    return /^\.env(\.[A-Za-z0-9_-]+)?$/.test(name);
  });
  if (candidates.length === 0) return { vars: {}, fileName: null };

  const rootEnv = candidates.find((e) => e.path === '.env');
  const chosen = rootEnv || candidates[0];
  return {
    // A .env can also carry RAILWAY_* keys; those belong to Railway.
    vars: withoutRailwayVariables(parseDotEnv(new TextDecoder().decode(chosen.data as Uint8Array))),
    fileName: chosen.path,
  };
}

/** Parses a .zip into source entries, dropping the common top-level folder.
 *  Ignore rules apply before inflating (Phase 5): pass one inflates only the
 *  ignore files, pass two inflates everything they don't exclude — a zip
 *  full of node_modules no longer expands into tab memory just to be
 *  dropped by the bundler. */
export async function readZipArchive(file: File): Promise<SourceEntry[]> {
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('حجم فایل zip بیش از حد مجاز است.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const prefix = commonRootPrefix(listZipEntryPaths(bytes));
  const stripped = (path: string) =>
    prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;

  const ignorePass = await readZipEntries(bytes, MAX_SOURCE_BYTES, (path) =>
    isIgnoreFile(stripped(path))
  );
  const matcher = new IgnoreMatcher(collectIgnorePatterns(ignorePass));

  return readZipEntries(bytes, MAX_SOURCE_BYTES, (path) => {
    if (path.split('/').some((part) => NEVER_UPLOADED.has(part))) return false;
    const strippedPath = stripped(path);
    return !matcher.ignores(strippedPath, false) || mustReadDespiteIgnore(strippedPath);
  });
}

export { parseDockerfile, findAndParseDockerfile, type DockerfileConfig } from './dockerfileParser';

/** Reads any supported selection into source entries. */
export async function readSourceSelection(selection: {
  kind: 'directory' | 'zip';
  files?: FileList | File[];
  zip?: File;
}): Promise<SourceEntry[]> {
  if (selection.kind === 'zip') {
    if (!selection.zip) throw new Error('فایل zip انتخاب نشده است.');
    return readZipArchive(selection.zip);
  }
  if (!selection.files || selection.files.length === 0) {
    throw new Error('پوشه‌ای انتخاب نشده است.');
  }
  return readDirectoryFiles(selection.files);
}