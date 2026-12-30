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
/** One thing to review: a change in behaviour with all that follows from it, or an internal change. */
export interface Change {
  id: string; title: string; summary: string; untested: string;
  conditions: Condition[]; parts: { id: string; note: string }[]; hard_parts: HardPart[];
  problems?: Problem[]; // absent in older reviews
}
/** The parts of a change that are in one function, or in one file outside any function. */
export interface Place { change: string; symbol: string; path: string; parts: Part[]; notes: string[] }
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

/** The name without the scopes around its class, which can be long in C++. */
export function shortName(name: string): string {
  const parts = name.split('::');
  return parts.length > 2 ? parts.slice(-2).join('::') : name;
}

export function describe(change: Change): string {
  if (isRest(change.id)) return '';
  const missing = change.conditions.filter(needsTest).length + (change.untested ? 1 : 0);
  const unit = change.conditions.filter((c) => !needsTest(c) && onlyUnitTested(c)).length;
  const bugs = change.problems?.length ?? 0;
  return [bugs ? `${bugs} possible bug${bugs > 1 ? 's' : ''}` : '', missing ? `${missing} to test` : '', unit ? `${unit} only unit tested` : '', change.conditions.length ? '' : 'internal'].filter(Boolean).join(', ');
}

export function placesOf(review: Review, change: Change): Place[] {
  const places: Place[] = [];
  for (const { id, note } of change.parts) {
    const part = review.parts.find((p) => p.id === id);
    if (!part) continue;
    let place = places.find((p) => p.path === part.path && p.symbol === part.symbol);
    if (!place) places.push(place = { change: change.id, symbol: part.symbol, path: part.path, parts: [], notes: [] });
    place.parts.push(part);
    if (note) place.notes.push(note);
  }
  return places;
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
