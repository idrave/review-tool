// What review-tool writes, and the parts of a review that do not need VS Code.

export interface TestLine { text: string; line: number | null }
export interface TestRef {
  path: string; name: string; line: number | null; lines: TestLine[]; found: boolean;
  level?: 'unit' | 'component' | 'integration' | 'unconfirmed'; through?: string;
}
/** One thing that a test would have to check for a condition to be safe. */
export interface Case { text: string; weak: string; checked: Condition['coverage']; tests: TestRef[] }
export interface Condition {
  kind: 'precondition' | 'postcondition' | 'invariant' | 'guarantee'; // a guarantee is what a topic or stream promises
  level?: 'code' | 'process'; clients?: string; // what clients that are not updated notice
  owner: string; follows?: boolean; change: 'added' | 'removed' | 'changed';
  text: string; before: string; on_violation: string; missing: string;
  parts?: string[]; // what to read to check it, absent in older reviews
  path: string; side: 'new' | 'old'; code: string; line: number | null;
  cases?: Case[]; // absent in older reviews, where Claude judged the coverage itself
  tests: TestRef[]; coverage: 'full' | 'partial' | 'none' | 'unconfirmed';
}
export interface HardPart { path: string; line: number; code: string; explanation: string }
/** A possible bug. `condition` is the place of the condition that it breaks, if it breaks one. */
export interface Problem {
  condition: number | null; path: string; line: number | null; code: string; trigger: string; effect: string;
}
/** Changed lines with no unchanged ones between them. The numbers are the first and last line. */
export interface Part {
  id: string; path: string; symbol: string;
  old: [number, number] | null; new: [number, number] | null;
  kind?: 'code' | 'test' | 'generated' | 'other';
  what?: string; // how a file changed that has no changed lines, such as a binary one
}
/** A part in a change. They are in reading order, and `after` is the part that leads to it. */
export interface PartOf { id: string; note: string; after?: string; link?: string }
/** One thing to review: a change in behaviour with all that follows from it, or an internal change. */
export interface Change {
  id: string; title: string; summary: string; untested: string;
  conditions: Condition[]; parts: PartOf[]; hard_parts: HardPart[];
  problems?: Problem[]; // absent in older reviews
}
/** The parts of a change that are in one function, or in one file outside any function. */
export interface Place {
  key: string; change: string; symbol: string; path: string; parts: Part[]; notes: string[];
  parent?: Place; link: string; depth: number; // the place that leads here in reading order, and how
}
/** What differs in a .proto file or ROS interface, and what that does to its users. */
export interface InterfaceRow {
  kind: string; name: string; change: 'added' | 'removed' | 'changed';
  before: string; after: string; side: 'new' | 'old'; line: number; risk: string;
}
export interface Interface { path: string; kind: 'grpc' | 'ros'; effect: string; elements: InterfaceRow[] }
export interface FileChange { status: string; old_path: string | null; new_path: string | null }
export interface Review {
  version: number; base: string; head: string;
  interfaces?: Interface[];
  files: FileChange[]; not_analysed: string[]; parts: Part[]; changes: Change[]; unexplained: string[];
}
export interface Note {
  id: string; side: 'new' | 'old'; path: string; start: number; end: number;
  code: string; text: string; sent: boolean;
}

/** Entries for what Claude put in no change, so that the list always has everything. */
const REST = [
  { kind: 'code', title: 'Not explained', summary: 'Claude put this changed code in none of the changes above. Review it from the diff.' },
  { kind: 'test', title: 'Other test changes', summary: 'Claude tied these changes to tests to none of the changes above.' },
  { kind: 'generated', title: 'Generated code', summary: 'Other tools wrote these files, by what they say at the top. Claude did not read them.' },
  { kind: 'other', title: 'Other files', summary: 'These files are not part of any change above, or are too long to analyse. Review them from the diff.' },
];
export const isRest = (id: string) => id.startsWith('rest-');

export function parseReview(text: string): Review {
  const review = JSON.parse(text) as Review;
  if (review?.version === 1) {
    throw new Error('An older review-tool made this review. Update review-tool, then review the change again.');
  }
  if (![2, 3, 4, 5].includes(review?.version) || !Array.isArray(review.changes)) {
    throw new Error('This file was not written by a version of review-tool that this extension knows. Update the extension.');
  }
  // Reviews from before every file had a part are missing some of them.
  for (const file of review.files) {
    const path = (file.new_path ?? file.old_path)!;
    if (review.parts.some((p) => p.path === path)) continue;
    review.parts.push({ id: `file-${path}`, path, symbol: '', old: null, new: null, kind: 'other', what: 'not analysed' });
  }
  const placed = new Set(review.changes.flatMap((c) => c.parts.map((p) => p.id)));
  const left = review.parts.filter((p) => !placed.has(p.id));
  for (const { kind, title, summary } of REST) {
    const parts = left.filter((p) => (p.kind ?? 'code') === kind).map((p) => ({ id: p.id, note: '' }));
    if (parts.length) review.changes.push({ id: `rest-${kind}`, title, summary, parts, conditions: [], hard_parts: [], untested: '' });
  }
  return review;
}

export const needsTest = (c: Condition) => c.coverage !== 'full' && c.change !== 'removed';

/** Whether tests check what a process promises, but none of them does so as one of its clients. */
export const onlyUnitTested = (c: Condition) => c.level === 'process' && c.change !== 'removed'
  && (c.coverage === 'full' || c.coverage === 'partial')
  && !c.tests.some((t) => t.found && (t.level === 'component' || t.level === 'integration'));

/** Asks Claude to look for cases that break one condition, which a whole review does not do for each. */
export const doubt = (c: Condition) => `Is there any case in which this condition does not hold? It is the ${c.kind} of ${c.owner}: ${c.text}${c.on_violation ? ` Otherwise: ${c.on_violation}` : ''}

Follow the calls that it rests on, also into code that did not change. Consider unusual input, a step that fails, a repeated call, and what another thread or process can do in between.

Give at most three cases, the most serious first, and only ones that could happen to someone who uses this as intended. Leave out arguments of the wrong type, deliberate misconfiguration, a process that has ended, what the condition already excludes, and what is already listed as a possible bug. For each, write two or three short sentences: what has to happen, what the caller then sees, and how likely it is. Name code by file name and line, without the folders. If there is no such case, say so in one or two sentences. Do not add what does hold, what the tests cover or how to fix it.`;

/** What changed in the interface definitions that are part of a change. */
export function interfacesOf(review: Review, change: Change): Interface[] {
  const parts = change.parts.flatMap(({ id }) => review.parts.find((p) => p.id === id) ?? []);
  const has = (path: string, row: InterfaceRow) => parts.some((p) => {
    const range = p[row.side];
    return p.path === path && range && row.line >= range[0] && row.line <= range[1];
  });
  return (review.interfaces ?? []).filter((i) => parts.some((p) => p.path === i.path))
    .map((i) => ({ ...i, elements: i.elements.filter((row) => has(i.path, row)) }))
    .filter((i) => i.elements.length || i.effect);
}

/** What Claude says as Markdown, with its code in code spans and the rest as it is. */
export function toMarkdown(text: string): string {
  return text.replace(/\s+/g, ' ').split(/(`[^`]+`)/)
    .map((t) => /^`.+`$/.test(t) ? t : t.replace(/[\\`*_{}[\]()#+\-.!<>|~&]/g, '\\$&')).join('');
}

/** What to know at each line of a file that is hard to follow. Two changes can each say something about one line. */
export function hardLines(review: Review, path: string): Map<number, string[]> {
  const lines = new Map<number, string[]>();
  for (const h of review.changes.flatMap((c) => c.hard_parts)) {
    if (h.path !== path) continue;
    const texts = lines.get(h.line) ?? [];
    if (!texts.includes(h.explanation)) lines.set(h.line, [...texts, h.explanation]);
  }
  return lines;
}

/** The name without the scopes around its class, which can be long in C++. */
export function shortName(name: string): string {
  const at = name.search(/<|$/); // what is between < and > can have names of its own
  const parts = name.slice(0, at).split('::');
  return parts.slice(-2).join('::') + name.slice(at);
}

export function describe(change: Change): string {
  if (isRest(change.id)) return '';
  const missing = change.conditions.filter(needsTest).length + (change.untested ? 1 : 0);
  const unit = change.conditions.filter((c) => !needsTest(c) && onlyUnitTested(c)).length;
  const bugs = change.problems?.length ?? 0;
  return [bugs ? `${bugs} possible bug${bugs > 1 ? 's' : ''}` : '', missing ? `${missing} to test` : '', unit ? `${unit} only unit tested` : '', change.conditions.length ? '' : 'internal'].filter(Boolean).join(', ');
}

/** The diffs of a change in reading order, each after the one that leads to it. */
export function placesOf(review: Review, change: Change): Place[] {
  const places: Place[] = [];
  const by = new Map<string, Place>();
  for (const { id, note, after, link } of change.parts) {
    const part = review.parts.find((p) => p.id === id);
    if (!part) continue;
    let place = places.find((p) => p.path === part.path && p.symbol === part.symbol);
    if (!place) {
      place = { key: `${change.id}/${part.path}/${part.symbol}`, change: change.id, symbol: part.symbol, path: part.path, parts: [], notes: [], link: '', depth: 0 };
      places.push(place);
    }
    by.set(id, place);
    place.parts.push(part);
    if (note) place.notes.push(note);
    // Two functions can lead to each other through different parts. The first to lead stays the parent.
    const from = by.get(after ?? '');
    if (from && from !== place && !place.parent && !leadsTo(place, from)) {
      place.parent = from;
      place.link = link ?? '';
    }
  }
  const ordered: Place[] = [];
  const add = (parent: Place | undefined, depth: number) => {
    for (const place of places.filter((p) => p.parent === parent)) {
      place.depth = depth;
      ordered.push(place);
      add(place, depth + 1);
    }
  };
  add(undefined, 0);
  return ordered;
}

function leadsTo(place: Place, other: Place): boolean {
  for (let p: Place | undefined = other; p; p = p.parent) if (p === place) return true;
  return false;
}

/** The places that a condition rests on, or undefined if the review does not say. */
export function placesFor(places: Place[], condition: Condition): string[] | undefined {
  const keys = places.filter((p) => p.parts.some((part) => condition.parts?.includes(part.id))).map((p) => p.key);
  return keys.length ? keys : undefined;
}

/** The place with a line, or else the closest one in that file. Those in `among` go first. */
export function placeAt(places: Place[], path: string, side: 'new' | 'old', line: number, among?: string[]): Place | undefined {
  const distance = (place: Place) => Math.min(...place.parts.map((p) => {
    const range = p[side];
    return range ? Math.max(range[0] - line, line - range[1], 0) : Infinity;
  }));
  const closest = (list: Place[]) => list.filter((p) => p.path === path).sort((a, b) => distance(a) - distance(b))[0];
  const best = closest(places);
  if (best && distance(best) === 0) return best;
  const own = places.filter((p) => among?.includes(p.key));
  return closest(own) ?? own[0] ?? best;
}

/** A line in the panel that opens when it is selected: a condition, or a possible bug that breaks none of them. */
export interface Item { kind: 'condition' | 'problem'; index: number; folded: boolean }

/** The items of a change in the order in which the panel shows them. */
export function itemsOf(change: Change): Item[] {
  const problems = change.problems ?? [];
  // What has no test, or a possible bug, stays in view.
  const folded = (c: Condition, index: number) => !!c.follows && !problems.some((p) => p.condition === index)
    && !onlyUnitTested(c) && (c.coverage === 'full' || c.coverage === 'partial');
  const conditions = change.conditions.map((c, index): Item => ({ kind: 'condition', index, folded: folded(c, index) }));
  return [
    ...problems.flatMap((p, index): Item[] => p.condition === null ? [{ kind: 'problem', index, folded: false }] : []),
    ...conditions.filter((i) => !i.folded), ...conditions.filter((i) => i.folded),
  ];
}

/** The item `by` steps from the selected one, also in another change. With none selected, it is counted from the start of the change. */
export function stepItem(changes: Change[], change: string, item: number | undefined, by: 1 | -1): { change: string; item: number } | undefined {
  const at = changes.findIndex((c) => c.id === change);
  const all = changes.flatMap((c, i) => itemsOf(c).map((_, n) => ({ change: c.id, item: n, i })));
  const before = all.filter((o) => o.i < at || (o.i === at && item !== undefined && o.item < item)).length;
  const next = all[by < 0 ? before - 1 : item === undefined ? before : before + 1];
  return next && { change: next.change, item: next.item };
}

/** How many lines a place adds and removes. */
export function sizeOf(place: Place): { added: number; removed: number } {
  const count = (side: 'new' | 'old') => place.parts.reduce((n, p) => n + (p[side] ? p[side]![1] - p[side]![0] + 1 : 0), 0);
  return { added: count('new'), removed: count('old') };
}

/** Marks a change, or one place in it, as reviewed or not. A change is reviewed when all of its places are. */
export function tick(done: Set<string>, places: Place[], id: string, on: boolean) {
  const change = places.find((p) => p.key === id)?.change ?? id;
  const own = places.filter((p) => p.change === change);
  const keys = id === change ? [change, ...own.map((p) => p.key)] : [id];
  for (const key of keys) if (on) done.add(key); else done.delete(key);
  if (own.length && own.every((p) => done.has(p.key))) done.add(change); else if (own.length) done.delete(change);
}

/** Where to go first to see a part. */
export function startOf(part: Part): { side: 'new' | 'old'; line: number } {
  if (part.new) return { side: 'new', line: part.new[0] };
  return part.old ? { side: 'old', line: part.old[0] } : { side: 'new', line: 1 };
}

/** Where a line of the old file is in the new one, from a diff made with no context lines. */
export function mapLine(diff: string, line: number): number {
  let shift = 0;
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [oldStart, oldCount, newStart, newCount] = [+m[1], +(m[2] ?? 1), +m[3], +(m[4] ?? 1)];
    const first = oldCount ? oldStart : oldStart + 1;
    if (line < first) break;
    if (line < first + oldCount) return Math.max(1, newStart);
    shift = (newCount ? newStart + newCount : newStart + 1) - (first + oldCount);
  }
  return line + shift;
}

export function notesPrompt(notes: Note[], head: string, branch: string): string {
  const where = branch ? `branch ${branch}, commit ${head.slice(0, 10)}` : `commit ${head.slice(0, 10)}`;
  const list = notes.map((n, i) => {
    const lines = n.start === n.end ? `line ${n.start}` : `lines ${n.start} to ${n.end}`;
    const old = n.side === 'old' ? ', before the change' : '';
    const code = n.code.split('\n').map((l) => `    ${l}`).join('\n');
    return `${i + 1}. ${n.path}, ${lines}${old}:\n\n${code}\n\n${n.text}`;
  });
  return `Here are my review notes on ${where}. Line numbers are as of that commit.

First check that this repository is on that code. If it is not, tell me before you change or switch anything. Then work through the notes. Fix what they ask for, answer any that are questions, and tell me if you disagree with one. Do not commit or push.

${list.join('\n\n')}`;
}
