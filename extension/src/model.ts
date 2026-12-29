// What review-tool writes, and the parts of a review that do not need VS Code.

export interface TestLine { text: string; line: number | null }
export interface TestRef { path: string; name: string; line: number | null; lines: TestLine[]; found: boolean }
export interface Condition {
  kind: 'precondition' | 'postcondition' | 'invariant';
  change: 'added' | 'removed' | 'changed' | 'unchanged';
  method?: string; // for a condition under a class that belongs to one of its methods
  text: string; before: string; on_violation: string; missing: string;
  side: 'new' | 'old'; code: string; line: number | null;
  tests: TestRef[]; coverage: 'full' | 'partial' | 'none' | 'unconfirmed';
}
export interface HardPart { line: number; code: string; explanation: string }
export interface ReviewSymbol {
  id: string; name: string; kind: 'function' | 'class'; change: 'added' | 'removed' | 'modified';
  internal: boolean;
  path: string; language: string; start: number; end: number;
  signature: string; old_signature: string | null; old_start: number | null; old_end: number | null;
  changed_methods: string[]; constructor_changed: boolean;
  answered: boolean; summary: string; conditions: Condition[]; hard_parts: HardPart[];
}
export interface FileChange { status: string; old_path: string | null; new_path: string | null }
export interface Review {
  version: number; base: string; head: string;
  files: FileChange[]; not_analysed: string[]; symbols: ReviewSymbol[];
}
export interface Note {
  id: string; side: 'new' | 'old'; path: string; start: number; end: number;
  code: string; text: string; sent: boolean;
}

export function parseReview(text: string): Review {
  const review = JSON.parse(text) as Review;
  if (review?.version !== 1 || !Array.isArray(review.symbols)) {
    throw new Error('This file was not written by a version of review-tool that this extension knows.');
  }
  return review;
}

export const needsTest = (c: Condition) => c.coverage !== 'full' && c.change !== 'removed';

/** Changed conditions first, then those that need a test; the rest can wait. */
export function arrange(conditions: Condition[]): { first: number[]; rest: number[] } {
  const rank = (c: Condition) => (c.change === 'unchanged' ? 2 : 0) + (needsTest(c) ? 0 : 1);
  const order = conditions.map((_, i) => i).sort((a, b) => rank(conditions[a]) - rank(conditions[b])
    || Number(!!conditions[a].method) - Number(!!conditions[b].method) || a - b);
  return {
    first: order.filter((i) => rank(conditions[i]) < 3),
    rest: order.filter((i) => rank(conditions[i]) === 3),
  };
}

/** The name without the scopes around its class, which can be long in C++. */
export function shortName(name: string): string {
  const parts = name.split('::');
  return parts.length > 2 ? parts.slice(-2).join('::') : name;
}

export function describe(symbol: ReviewSymbol): string {
  const missing = symbol.conditions.filter(needsTest).length;
  const changed = symbol.conditions.filter((c) => c.change !== 'unchanged').length;
  return [
    missing ? `${missing} to test` : '',
    symbol.internal ? 'internal' : '',
    symbol.change === 'modified' ? '' : symbol.change,
    changed ? `${changed} changed` : symbol.change === 'modified' && !symbol.internal && symbol.answered ? 'conditions unchanged' : '',
  ].filter(Boolean).join(', ');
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
