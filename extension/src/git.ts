import { execFile } from 'node:child_process';

/** Hooks stay off: opening someone's change must not run anything. */
export function git(cwd: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], { maxBuffer: 1 << 28 }, (error, out, err) =>
      error ? reject(new Error(err.trim() || error.message)) : resolve(out));
  });
}
