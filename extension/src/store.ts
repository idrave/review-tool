import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { git } from './git';
import { Note, parseReview, Review } from './model';

export interface PullRequest { url: string; number: number; repo: string; author: string }
export interface Meta { repo: string; title: string; branch: string; created: string; pr?: PullRequest | null }
export interface Saved { dir: string; tree: string; meta: Meta }

export const WORKSPACE = 'review.code-workspace';

/** Where review-tool saves reviews. It works this out in the same way, so keep the two in step. */
export function sharedRoot(): string {
  return path.join(process.env.REVIEW_TOOL_HOME || path.join(os.homedir(), '.local/share/review-tool'), 'reviews');
}

/**
 * Saved reviews. Each has a folder with its analysis, its notes and a checkout of the change.
 * review-tool makes them, so that they can also be prepared while VS Code is closed.
 */
export class Store {
  constructor(private readonly roots: string[]) {}

  async list(): Promise<Saved[]> {
    const all = await Promise.all(this.roots.map(async (root) => {
      const names = await fs.readdir(root).catch(() => [] as string[]);
      return Promise.all(names.map((n) => this.get(path.join(root, n)).catch(() => undefined)));
    }));
    return all.flat().filter((s): s is Saved => !!s)
      .sort((a, b) => Date.parse(b.meta.created) - Date.parse(a.meta.created));
  }

  async get(dir: string): Promise<Saved> {
    return { dir, tree: path.join(dir, 'tree'), meta: JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8')) };
  }

  /** The review whose checkout is this folder, if it is one. */
  async at(folder: string): Promise<Saved | undefined> {
    const [real, ...roots] = await Promise.all([folder, ...this.roots].map((p) => fs.realpath(p).catch(() => p)));
    if (!roots.includes(path.dirname(path.dirname(real))) || path.basename(real) !== 'tree') return undefined;
    return this.get(path.dirname(real));
  }

  async delete(saved: Saved): Promise<void> {
    await git(saved.meta.repo, 'worktree', 'remove', '--force', saved.tree).catch(() => undefined);
    await fs.rm(saved.dir, { recursive: true, force: true });
  }

  async review(dir: string): Promise<Review> {
    return parseReview(await fs.readFile(path.join(dir, 'review.json'), 'utf8'));
  }

  async load<T>(dir: string, name: string, empty: T): Promise<T> {
    try {
      return JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
    } catch (error) {
      // Only a missing file is empty. Anything else would be overwritten at the next save.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty;
      throw error;
    }
  }

  async save(dir: string, name: string, value: unknown): Promise<void> {
    const file = path.join(dir, name);
    await fs.writeFile(`${file}.new`, JSON.stringify(value, null, 2));
    await fs.rename(`${file}.new`, file);
  }

  notes(dir: string): Promise<Note[]> { return this.load<Note[]>(dir, 'notes.json', []); }
}
