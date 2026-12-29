import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { arrange, Condition, mapLine, Note, notesPrompt, parseReview, shortName } from '../src/model';
import { Store } from '../src/store';

const condition = (change: Condition['change'], coverage: Condition['coverage']): Condition => ({
  kind: 'postcondition', change, coverage, text: '', before: '', on_violation: '', missing: '', side: 'new', code: '', line: 1, tests: [],
});

test('changed and untested conditions come first, and the rest are set apart', () => {
  const all = [condition('unchanged', 'full'), condition('unchanged', 'none'), condition('changed', 'full'), condition('added', 'partial')];
  assert.deepEqual(arrange(all), { first: [3, 2, 1], rest: [0] });
  const ofMethod = { ...condition('changed', 'full'), method: 'expire' };
  assert.deepEqual(arrange([ofMethod, condition('changed', 'full')]).first, [1, 0]);
});

test('long C++ scopes are shortened', () => {
  assert.equal(shortName('a::b::c::table::lookup'), 'table::lookup');
  assert.equal(shortName('TTLCache._Link.insert'), 'TTLCache._Link.insert');
});

test('old lines map to where they are now', () => {
  const diff = '@@ -3,2 +2,0 @@\n-a\n-b\n@@ -10,0 +9,3 @@\n+x\n+y\n+z\n@@ -20 +21 @@\n-p\n+q\n';
  assert.equal(mapLine(diff, 1), 1);
  assert.equal(mapLine(diff, 4), 2); // removed
  assert.equal(mapLine(diff, 5), 3);
  assert.equal(mapLine(diff, 10), 8);
  assert.equal(mapLine(diff, 11), 12);
  assert.equal(mapLine(diff, 20), 21);
  assert.equal(mapLine(diff, 21), 22);
});

test('a file from another program is refused', () => {
  assert.throws(() => parseReview('{"version": 2}'));
});

test('the prompt has every note with its place and code', () => {
  const note: Note = { id: '1', side: 'old', path: 'a.py', start: 3, end: 4, code: 'x\ny', text: 'Why?', sent: false };
  const text = notesPrompt([note], 'abcdef0123456789', 'fix');
  assert.match(text, /branch fix, commit abcdef0123\./);
  assert.match(text, /1\. a\.py, lines 3 to 4, before the change:\n\n    x\n    y\n\nWhy\?/);
});

test('a review is saved with its own checkout, found again, and deleted without a trace', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-tool-')));
  const repo = path.join(tmp, 'repo');
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]).toString();
  fs.mkdirSync(repo);
  run('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  run('add', '.');
  run('commit', '-qm', 'First');
  const head = run('rev-parse', 'HEAD').trim();
  const store = new Store(path.join(tmp, 'storage'));

  await assert.rejects(store.create(repo, '', async () => { throw new Error('no'); }));
  assert.deepEqual(await store.list(), []);

  const saved = await store.create(repo, 'main', async (output) => {
    fs.writeFileSync(output, JSON.stringify({ version: 1, base: head, head, files: [], not_analysed: [], symbols: [] }));
  });
  assert.equal(saved.meta.title, 'First');
  assert.equal(fs.readFileSync(path.join(saved.tree, 'a.txt'), 'utf8'), 'one\n');
  assert.equal((await store.at(saved.tree))?.dir, saved.dir);
  assert.equal(await store.at(repo), undefined);

  await store.delete(saved);
  assert.deepEqual(await store.list(), []);
  assert.equal(run('worktree', 'list').trim().split('\n').length, 1);
  fs.rmSync(tmp, { recursive: true });
});
