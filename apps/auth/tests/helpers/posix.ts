// The platform differences the cutover suite has to cross (#517). The tests run
// the REAL scripts in apps/auth/scripts/cutover through bash, so they need a
// bash that can see this checkout, a path spelled the way that bash reads it,
// and a PATH/HOME it can use.
//
// On Windows there are two programs called `bash`: Git Bash, which works, and
// WSL, which cannot see `C:\` paths at all. A bare `bash` on a stock Windows
// PATH resolves to WSL (WindowsApps\bash.exe), so this module never looks bash
// up by name there — it resolves an explicit path and refuses a WSL one.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const isWindows = process.platform === 'win32';

/** Git for Windows' default install location: what makes a fresh clone work with no setup. */
const GIT_BASH_DEFAULT = 'C:\\Program Files\\Git\\bin\\bash.exe';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * `.codev/config.json`'s `windows.gitBashPath`, when the file exists. It is
 * gitignored, so this is an override for unusual installs, never a requirement.
 */
function configuredBash(): string | undefined {
  // apps/auth/tests/helpers -> the repo root.
  const file = resolve(here, '../../../..', '.codev', 'config.json');
  if (!existsSync(file)) return undefined;
  try {
    const config = JSON.parse(readFileSync(file, 'utf8')) as { windows?: { gitBashPath?: string } };
    return config.windows?.gitBashPath;
  } catch {
    // A malformed local config must not decide which bash runs the suite.
    return undefined;
  }
}

/** WSL's bash: it cannot see `C:\` paths, so it is never a usable answer here. */
function isWslBash(path: string): boolean {
  // WindowsApps\bash.exe is the Store alias; System32\bash.exe is the older one.
  return /[\\/](WindowsApps|System32)[\\/]bash\.exe$/i.test(path);
}

/**
 * The bash the cutover tests spawn. On POSIX, plain `bash`. On Windows, the
 * first of: `ANSARI_TEST_BASH`, `.codev/config.json`'s `windows.gitBashPath`,
 * Git for Windows' default install path. Throws rather than falling back to a
 * bare `bash`, which on a stock machine is WSL and fails confusingly. An
 * `ANSARI_TEST_BASH` that does not exist also throws: it is an explicit choice,
 * so moving on to the next candidate would hide a mistyped path.
 */
export function bashPath(): string {
  if (!isWindows) return 'bash';
  const candidates = [process.env.ANSARI_TEST_BASH, configuredBash(), GIT_BASH_DEFAULT].filter(
    (candidate): candidate is string => Boolean(candidate)
  );
  for (const candidate of candidates) {
    // Before the existence check: the WindowsApps alias is a 0-byte reparse
    // point that existsSync does not see, so a WSL bash named explicitly would
    // otherwise be skipped silently and Git Bash used instead.
    if (isWslBash(candidate)) {
      throw new Error(
        `apps/auth tests: ${candidate} is WSL, which cannot see this checkout's paths. ` +
          'Point ANSARI_TEST_BASH (or .codev/config.json windows.gitBashPath) at Git Bash, ' +
          `normally ${GIT_BASH_DEFAULT}.`
      );
    }
    if (existsSync(candidate)) return candidate;
    if (candidate === process.env.ANSARI_TEST_BASH) {
      throw new Error(
        `apps/auth tests: ANSARI_TEST_BASH is set to ${candidate}, which does not exist. ` +
          `Correct it, or unset it to use Git for Windows' default (${GIT_BASH_DEFAULT}).`
      );
    }
  }
  throw new Error(
    'apps/auth tests: no usable bash found. Install Git for Windows (which provides ' +
      `${GIT_BASH_DEFAULT}), or set ANSARI_TEST_BASH to a Git Bash. A bare \`bash\` on PATH is ` +
      'not used: on a stock Windows machine it is WSL, which cannot see C:\\ paths.'
  );
}

/** A path as bash reads it: forward slashes on Windows, unchanged elsewhere. */
export function toPosixPath(path: string): string {
  return isWindows ? path.split(sep).join('/') : path;
}

/**
 * A PATH for a bash child, with `prefix` first. Entries are joined with the
 * platform's delimiter and spelled as bash reads them, so bash's own lookup
 * finds a fake `psql` planted in a temp directory.
 */
export function posixPathEnv(prefix: string): string {
  const entries = [prefix, ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)];
  return entries.map(toPosixPath).join(delimiter);
}

/**
 * A HOME for a bash child. Windows sets USERPROFILE, not HOME, and an empty
 * HOME makes every bash spawn pay a ~6 s profile lookup (measured, #517).
 */
export function homeDir(): string {
  return process.env.HOME || process.env.USERPROFILE || homedir();
}
