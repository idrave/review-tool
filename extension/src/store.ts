import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { git } from './git';
import { Note, parseReview, Review } from './model';

export interface Meta { repo: string; title: string; branch: string; created: string }
export interface Saved { dir: string; tree: string; meta: Meta }

export const WORKSPACE = 'review.code-workspace';

/** Saved reviews. Each has a folder with its analysis, its notes and a checkout of the change. */
export class Store {
  readonly root: string;
  constructor(storage: string) { this.root = path.join(storage, 'reviews'); }

  async list(): Promise<Saved[]> {
    const names = await fs.readdir(this.root).catch(() => [] as string[]);
    const all = await Promise.all(names.map((n) => this.get(path.join(this.root, n)).catch(() => undefined)));
    return all.filter((s): s is Saved => !!s).sort((a, b) => b.meta.created.localeCompare(a.meta.created));
  }

  private async get(dir: string): Promise<Saved> {
    return { dir, tree: path.join(dir, 'tree'), meta: JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8')) };
  }

  /** The review whose checkout is this folder, if it is one. */
  async at(folder: string): Promise<Saved | undefined> {
    const [real, root] = await Promise.all([folder, this.root].map((p) => fs.realpath(p).catch(() => p)));
    if (path.dirname(path.dirname(real)) !== root || path.basename(real) !== 'tree') return undefined;
    return this.get(path.dirname(real));
  }

  async create(repo: string, branch: string, analyse: (output: string) => Promise<void>): Promise<Saved> {
    await fs.mkdir(this.root, { recursive: true });
    const dir = await fs.mkdtemp(path.join(this.root, 'r-'));
    try {
      await analyse(path.join(dir, 'review.json'));
      const review = await this.review(dir);
      const title = (await git(repo, 'log', '-1', '--format=%s', review.head)).trim();
      const meta: Meta = { repo, title, branch, created: new Date().toISOString() };
      await git(repo, 'worktree', 'add', '--detach', '--quiet', path.join(dir, 'tree'), review.head);
      // The settings are for this review's window only. The notes have their own list, so
      // VS Code's comments panel need not open for them.
      await fs.writeFile(path.join(dir, WORKSPACE), JSON.stringify({
        folders: [{ path: 'tree', name: path.basename(repo) }],
        settings: { 'comments.openView': 'never' },
      }, null, 2));
      await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
      return { dir, tree: path.join(dir, 'tree'), meta };
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true });
      await git(repo, 'worktree', 'prune').catch(() => undefined);
      throw error;
    }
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
