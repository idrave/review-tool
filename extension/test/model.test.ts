import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { Condition, describe, doubt, hardLines, interfacesOf, itemsOf, mapLine, Note, notesPrompt, onlyUnitTested, parseReview, placeAt, placesFor, placesOf, shortName, stepItem, tick, toMarkdown } from '../src/model';
import { Store } from '../src/store';

test('parts are grouped by function, and code in no change gets an entry of its own', () => {
  const part = (id: string, symbol: string) => ({ id, symbol, path: 'a.py', old: null, new: [1, 2] });
  const review = parseReview(JSON.stringify({
    version: 2, files: [], unexplained: ['p4'], parts: [part('p1', 'f'), part('p2', 'g'), part('p3', 'f'), part('p4', '')],
    changes: [{ id: 'c1', parts: [{ id: 'p1', note: 'One.' }, { id: 'p2', note: '' }, { id: 'p3', note: 'Two.' }] }],
  }));
  const places = placesOf(review, review.changes[0]);
  assert.deepEqual(places.map((p) => [p.symbol, p.parts.length, p.notes]), [['f', 2, ['One.', 'Two.']], ['g', 1, []]]);
  assert.equal(review.changes[1].id, 'rest-code');
  assert.equal(placesOf(review, review.changes[1]).length, 1);
});

test('every changed file is in the list, also in a review from before they all had parts', () => {
  const file = (path: string) => ({ status: 'M', old_path: path, new_path: path });
  const part = (id: string, path: string, kind?: string) => ({ id, path, kind, symbol: '', old: null, new: [1, 1] });
  const review = parseReview(JSON.stringify({
    version: 2, unexplained: [], files: ['a.py', 'doc.md', 'test_a.py', 'old.png'].map(file),
    parts: [part('p1', 'a.py', 'code'), part('p2', 'doc.md', 'other'), part('p3', 'test_a.py', 'test')],
    changes: [{ id: 'c1', parts: [{ id: 'p1', note: '' }] }],
  }));
  assert.deepEqual(review.changes.map((c) => c.id), ['c1', 'rest-test', 'rest-other']);
  const listed = review.changes.flatMap((c) => placesOf(review, c).map((p) => p.path));
  assert.deepEqual(listed.sort(), review.files.map((f) => f.new_path).sort());
});

test('generated code has an entry, and a definition is shown with the change that it is in', () => {
  const row = (name: string, line: number) => ({ kind: 'field', name, change: 'added', before: '', after: name, side: 'new', line, risk: '' });
  const part = (id: string, path: string, at: number, kind = 'code') => ({ id, path, kind, symbol: '', old: null, new: [at, at] });
  const review = parseReview(JSON.stringify({
    version: 4, files: [], unexplained: ['p3'],
    parts: [part('p1', 'a.proto', 3), part('p2', 'a.proto', 9), part('p3', 'a_pb2.py', 1, 'generated')],
    interfaces: [{ path: 'a.proto', kind: 'grpc', effect: '', elements: [row('A.x', 3), row('B.y', 9)] }],
    changes: [{ id: 'c1', parts: [{ id: 'p1', note: '' }] }, { id: 'c2', parts: [{ id: 'p2', note: '' }] }],
  }));
  assert.deepEqual(review.changes.map((c) => interfacesOf(review, c).flatMap((i) => i.elements.map((e) => e.name))), [['A.x'], ['B.y'], []]);
  assert.equal(review.changes[2].id, 'rest-generated');
});

test('a promise of a process needs a test that goes through its interface', () => {
  const given = (level: string, test?: string, found = true) => ({
    level, change: 'added', coverage: 'full', tests: test ? [{ level: test, found }] : [] }) as unknown as Condition;
  assert.equal(onlyUnitTested(given('process', 'unit')), true);
  assert.equal(onlyUnitTested(given('process', 'component')), false);
  assert.equal(onlyUnitTested(given('process', 'component', false)), true);
  assert.equal(onlyUnitTested(given('code', 'unit')), false);
  const change = { id: 'c1', title: '', summary: '', untested: '', parts: [], hard_parts: [], conditions: [given('process', 'unit')] };
  assert.equal(describe(change), '1 only unit tested');
  const problem = { condition: 0, path: 'a.cpp', line: 1, code: '', trigger: '', effect: '' };
  assert.equal(describe({ ...change, problems: [problem] }), '1 possible bug, 1 only unit tested');
});

test('the question about a condition names it and what happens otherwise', () => {
  const c = { kind: 'precondition', owner: 'half', text: 'n is even.', on_violation: 'Raises ValueError.' } as unknown as Condition;
  assert.match(doubt(c), /the precondition of half: n is even\. Otherwise: Raises ValueError\.\n/);
});

test('long C++ scopes are shortened', () => {
  assert.equal(shortName('a::b::c::table::lookup'), 'table::lookup');
  assert.equal(shortName('a::b::has<T, std::void_t<int>>'), 'b::has<T, std::void_t<int>>');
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

test('saved reviews are found in each place, and deleted without a trace', async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'review-tool-')));
  const repo = path.join(tmp, 'repo');
  const run = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]).toString();
  fs.mkdirSync(repo);
  run('init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  run('add', '.');
  run('commit', '-qm', 'First');
  const roots = [path.join(tmp, 'new'), path.join(tmp, 'old')];
  const add = (root: string, created: string) => {
    const dir = path.join(root, 'r-1');
    fs.mkdirSync(dir, { recursive: true });
    run('worktree', 'add', '-q', '--detach', path.join(dir, 'tree'));
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ repo, title: created, branch: '', created }));
  };
  add(roots[0], '2026-01-02T00:00:00.000+00:00');
  add(roots[1], '2026-01-01T00:00:00.000Z');
  fs.mkdirSync(path.join(roots[0], 'r-2')); // still being prepared
  const store = new Store(roots);

  const all = await store.list();
  assert.deepEqual(all.map((s) => path.dirname(s.dir)), roots);
  assert.equal((await store.at(all[1].tree))?.dir, all[1].dir);
  assert.equal(await store.at(repo), undefined);
  for (const saved of all) await store.delete(saved);
  assert.deepEqual(await store.list(), []);
  assert.equal(run('worktree', 'list').trim().split('\n').length, 1);
  fs.rmSync(tmp, { recursive: true });
});

const changeOf = (parts: object[], extra: object = {}) => parseReview(JSON.stringify({
  version: 5, files: [], unexplained: [], changes: [{ id: 'c1', parts, conditions: [] }],
  parts: ['f', 'g', 'h', 'f'].map((symbol, i) => ({ id: `p${i + 1}`, symbol, path: 'a.py', kind: 'code', old: null, new: [i * 10 + 1, i * 10 + 2] })), ...extra,
}));

test('places are in reading order, each after what leads to it', () => {
  const review = changeOf([{ id: 'p2', note: '' }, { id: 'p1', note: '', after: 'p2', link: 'calls' },
    { id: 'p3', note: '', after: 'p2', link: 'tested by' }, { id: 'p4', note: '', after: 'p1', link: '' }]);
  assert.deepEqual(placesOf(review, review.changes[0]).map((p) => [p.symbol, p.depth, p.link, p.parts.length]),
    [['g', 0, '', 1], ['f', 1, 'calls', 2], ['h', 1, 'tested by', 1]]);
  // f leads to g, and a later part of f is reached from g.
  const loop = changeOf([{ id: 'p1', note: '' }, { id: 'p2', note: '', after: 'p1', link: 'calls' }, { id: 'p4', note: '', after: 'p2', link: 'calls' }]);
  assert.deepEqual(placesOf(loop, loop.changes[0]).map((p) => [p.symbol, p.depth]), [['f', 0], ['g', 1]]);
  // A review from before there was an order is a flat list.
  const flat = changeOf([{ id: 'p3', note: '' }, { id: 'p1', note: '' }]);
  assert.deepEqual(placesOf(flat, flat.changes[0]).map((p) => [p.symbol, p.depth]), [['h', 0], ['f', 0]]);
  assert.deepEqual(placesFor(placesOf(review, review.changes[0]), { parts: ['p4', 'p9'] } as Condition), ['c1/a.py/f']);
  assert.equal(placesFor([], {} as Condition), undefined);
});

test('what is hard to follow is found by file and line, each explanation once', () => {
  const hard = (path: string, line: number, explanation: string) => ({ path, line, code: '', explanation });
  const review = parseReview(JSON.stringify({
    version: 5, files: [], unexplained: [], parts: [], changes: [
      { id: 'c1', parts: [], hard_parts: [hard('a.py', 3, 'One.'), hard('b.py', 3, 'Other.')] },
      { id: 'c2', parts: [], hard_parts: [hard('a.py', 3, 'One.'), hard('a.py', 3, 'Two.'), hard('a.py', 9, 'Three.')] }],
  }));
  assert.deepEqual([...hardLines(review, 'a.py')], [[3, ['One.', 'Two.']], [9, ['Three.']]]);
  assert.equal(hardLines(review, 'c.py').size, 0);
});

test('what Claude says keeps its code, and nothing else in it is Markdown', () => {
  assert.equal(toMarkdown('`a*b*` is *not*\n[x](y) <b>'), '`a*b*` is \\*not\\* \\[x\\]\\(y\\) \\<b\\>');
  assert.equal(toMarkdown('a ` b'), 'a \\` b');
});

test('a change is reviewed when all of its diffs are', () => {
  const review = changeOf([{ id: 'p1', note: '' }, { id: 'p2', note: '' }]);
  const places = placesOf(review, review.changes[0]);
  const done = new Set<string>();
  tick(done, places, places[0].key, true);
  assert.equal(done.has('c1'), false);
  tick(done, places, places[1].key, true);
  assert.equal(done.has('c1'), true);
  tick(done, places, places[0].key, false);
  assert.deepEqual([...done], [places[1].key]);
  tick(done, places, 'c1', true);
  assert.equal(done.size, 3);
  tick(done, places, 'c1', false);
  assert.equal(done.size, 0);
});

test('a condition leads to the diff with its line, or else to the closest one that it rests on', () => {
  const review = changeOf([{ id: 'p1', note: '' }, { id: 'p2', note: '' }, { id: 'p3', note: '' }]); // lines 1-2, 11-12 and 21-22
  const places = placesOf(review, review.changes[0]);
  const at = (line: number, among?: string[], path = 'a.py') => placeAt(places, path, 'new', line, among)?.symbol;
  const [f, , h] = places.map((p) => p.key);
  assert.equal(at(12, [h]), 'g');
  assert.equal(at(14), 'g');
  assert.equal(at(14, [f, h]), 'h');
  assert.equal(at(14, [h], 'b.py'), 'h');
  assert.equal(at(14, undefined, 'b.py'), undefined);
});

test('conditions and bugs are gone through as the panel shows them, also into the next change', () => {
  const condition = (coverage: string, follows = false) => ({ kind: 'postcondition', change: 'added', coverage, follows, tests: [] });
  const bug = (condition: number | null) => ({ condition });
  const review = changeOf([], { changes: [
    { id: 'c1', parts: [], conditions: [condition('full', true), condition('none', true), condition('full', true), condition('full')], problems: [bug(2), bug(null)] },
    { id: 'c2', parts: [], conditions: [] },
    { id: 'c3', parts: [], conditions: [condition('full')] },
  ] });
  const { changes } = review;
  assert.deepEqual(itemsOf(changes[0]).map((i) => `${i.kind} ${i.index}${i.folded ? ' folded' : ''}`),
    ['problem 1', 'condition 1', 'condition 2', 'condition 3', 'condition 0 folded']);
  assert.deepEqual(stepItem(changes, 'c1', undefined, 1), { change: 'c1', item: 0 });
  assert.deepEqual(stepItem(changes, 'c1', 0, 1), { change: 'c1', item: 1 });
  assert.deepEqual(stepItem(changes, 'c1', 4, 1), { change: 'c3', item: 0 });
  assert.deepEqual(stepItem(changes, 'c2', undefined, -1), { change: 'c1', item: 4 });
  assert.deepEqual(stepItem(changes, 'c2', undefined, 1), { change: 'c3', item: 0 });
  assert.equal(stepItem(changes, 'c1', 0, -1), undefined);
  assert.equal(stepItem(changes, 'c3', 0, 1), undefined);
});
