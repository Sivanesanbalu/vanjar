import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 5;

export class FilePolicyError extends Error {
  readonly code = 'FILE_NOT_ALLOWED';
  constructor(message: string) {
    super(message);
    this.name = 'FilePolicyError';
  }
}

/** Folders uploads may come from when VANJAR_UPLOAD_DIRS is not set. */
export function defaultUploadDirs(home = os.homedir()): string[] {
  return ['Downloads', 'Documents', 'Desktop'].map((d) => path.join(home, d));
}

// Never uploadable, even inside an allowed folder.
const SECRET_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.config',
  '.vanjar',
  'keychains',
]);
const SECRET_FILE_PATTERNS = [
  /^\.env(\..*)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keychain|keychain-db|kdbx)$/i,
  /^(credentials|\.netrc|\.npmrc|\.pypirc)$/i,
];

function realDir(dir: string): string | null {
  try {
    return fs.realpathSync(path.resolve(dir));
  } catch {
    return null;
  }
}

/**
 * Validates files an agent wants to upload to a website. Paths must resolve
 * (after following symlinks) to regular, non-hidden, non-secret files inside
 * an allowed folder, within size and count limits. Returns real paths.
 */
export function validateUploadPaths(rawPaths: string[], allowedDirs: string[]): string[] {
  if (rawPaths.length === 0) {
    throw new FilePolicyError('No files given to upload.');
  }
  if (rawPaths.length > MAX_UPLOAD_FILES) {
    throw new FilePolicyError(`At most ${MAX_UPLOAD_FILES} files can be uploaded at once.`);
  }
  const roots = allowedDirs.map(realDir).filter((d): d is string => d !== null);
  if (roots.length === 0) {
    throw new FilePolicyError(
      'No upload folders exist. Set VANJAR_UPLOAD_DIRS to the folders VANJAR may upload from.'
    );
  }

  return rawPaths.map((raw) => {
    const expanded = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
    if (!path.isAbsolute(expanded)) {
      throw new FilePolicyError(`Use an absolute file path: "${raw}".`);
    }
    let real: string;
    try {
      real = fs.realpathSync(expanded);
    } catch {
      throw new FilePolicyError(`File not found: "${raw}".`);
    }

    const root = roots.find((r) => real === r || real.startsWith(r + path.sep));
    if (!root) {
      throw new FilePolicyError(
        `"${raw}" is outside the allowed upload folders (${roots.join(', ')}). Move the file there or set VANJAR_UPLOAD_DIRS.`
      );
    }

    const segments = path.relative(root, real).split(path.sep);
    const fileName = segments[segments.length - 1] ?? '';
    if (
      segments.some((s) => s.startsWith('.') || SECRET_SEGMENTS.has(s.toLowerCase())) ||
      SECRET_FILE_PATTERNS.some((re) => re.test(fileName))
    ) {
      throw new FilePolicyError(`"${raw}" looks like a hidden or secret file and cannot be uploaded.`);
    }

    const stat = fs.statSync(real);
    if (!stat.isFile()) {
      throw new FilePolicyError(`"${raw}" is not a regular file.`);
    }
    if (stat.size > MAX_UPLOAD_BYTES) {
      throw new FilePolicyError(
        `"${raw}" is ${(stat.size / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`
      );
    }
    return real;
  });
}
