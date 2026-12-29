import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { mapLine, Note, notesPrompt, parseReview, placesOf, REST, shortName } from '../src/model';
import { Store } from '../src/store';

test('parts are grouped by function, and code in no change gets an entry of its own', () => {
  const part = (id: string, symbol: string) => ({ id, symbol, path: 'a.py', old: null, new: [1, 2] });
  const review = parseReview(JSON.stringify({
    version: 2, unexplained: ['p4'], parts: [part('p1', 'f'), part('p2', 'g'), part('p3', 'f'), part('p4', '')],
    changes: [{ id: 'c1', parts: [{ id: 'p1', note: 'One.' }, { id: 'p2', note: '' }, { id: 'p3', note: 'Two.' }] }],
  }));
  const places = placesOf(review, review.changes[0]);
  assert.deepEqual(places.map((p) => [p.symbol, p.parts.length, p.notes]), [['f', 2, ['One.', 'Two.']], ['g', 1, []]]);
  assert.equal(review.changes[1].id, REST);
  assert.equal(placesOf(review, review.changes[1]).length, 1);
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
  assert.throws(() => parseReview('{"version": 3}'), /knows/);
  assert.throws(() => parseReview('{"version": 1}'), /older/);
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
    fs.writeFileSync(output, JSON.stringify({ version: 2, base: head, head, files: [], not_analysed: [], parts: [], changes: [], unexplained: [] }));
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
