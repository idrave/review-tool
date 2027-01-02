import { spawn } from 'node:child_process';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BASE, Diffs } from './diffs';
import { git } from './git';
import { ChangeList, FileList } from './lists';
import { FromMap, ReviewMap } from './map';
import { Change, doubt, interfacesOf, isRest, itemsOf, needsTest, Note, notesPrompt, onlyUnitTested, Place, placeAt, placesFor, placesOf, startOf, stepItem, tick, toMarkdown } from './model';
import { NoteComment, Notes } from './notes';
import { FromPanel, Panel } from './panel';
import { Saved, sharedRoot, Store, WORKSPACE } from './store';

const setting = (name: string) => vscode.workspace.getConfiguration('reviewTool').get<string>(name, '').trim();

/** Runs review-tool. Its notes on stderr go to `onLine`, and it stops if the token is cancelled. */
function reviewTool(args: string[], options: { input?: string; onLine?: (line: string) => void; token?: vscode.CancellationToken } = {}): Promise<string> {
  const command = setting('command') || 'review-tool';
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => { out += s; });
    child.stderr.setEncoding('utf8').on('data', (s: string) => {
      err += s;
      s.split('\n').filter((l) => l.trim()).forEach((l) => options.onLine?.(l));
    });
    options.token?.onCancellationRequested(() => child.kill('SIGINT'));
    child.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT'
      ? new Error(`"${command}" was not found. Set its full path in the setting "Review Tool: Command".`) : e));
    child.on('close', (code) => {
      if (options.token?.isCancellationRequested) reject(new vscode.CancellationError());
      else if (code) reject(new Error(err.trim().split('\n').pop() || `${command} stopped with code ${code}`));
      else resolve(out);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
  });
}

async function openSaved(saved: Saved) {
  await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path.join(saved.dir, WORKSPACE)), { forceNewWindow: true });
}

async function pickRef(refs: vscode.QuickPickItem[], title: string, placeholder: string): Promise<string | undefined> {
  // Any ref or commit can be typed, not only a listed branch.
  return new Promise((resolve) => {
    const pick = vscode.window.createQuickPick();
    Object.assign(pick, { title, placeholder, items: refs, ignoreFocusOut: true });
    pick.onDidChangeValue((v) => {
      const typed = v.trim();
      pick.items = typed && !refs.some((r) => r.label === typed) ? [...refs, { label: typed, description: 'use as typed' }] : refs;
    });
    pick.onDidAccept(() => { resolve(pick.selectedItems[0]?.label); pick.hide(); });
    pick.onDidHide(() => { resolve(undefined); pick.dispose(); });
    pick.show();
  });
}

/** The repository that is open here, or undefined if the user has to open one first. */
async function openRepo(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const folder = folders.length > 1 ? await vscode.window.showWorkspaceFolderPick() : folders[0];
  if (!folder) {
    if (!folders.length) void vscode.window.showInformationMessage('Open the repository that has the change first.');
    return;
  }
  return (await git(folder.uri.fsPath, 'rev-parse', '--show-toplevel')).trim();
}

/** Has review-tool prepare a review, or find it if it has one already, and opens it. */
async function prepare(store: Store, repo: string | undefined, change: string[], name: string) {
  const saved = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Preparing the review of ${name}`, cancellable: true },
    async (progress, token) => {
      const model = setting('model');
      const args = ['prepare', '--json', ...(model ? [`--model=${model}`] : []), ...(repo ? ['-C', repo] : []), '--', ...change];
      const out = await reviewTool(args, { token, onLine: (message) => { if (/^(Asking|Fetching)/.test(message)) progress.report({ message }); } });
      return store.get(path.dirname(JSON.parse(out).workspace as string));
    });
  await openSaved(saved);
}

async function startPullRequest(store: Store) {
  const target = (await vscode.window.showInputBox({
    title: 'Review a pull request', prompt: 'Its link, or its number in the repository that is open here', ignoreFocusOut: true,
    validateInput: (v) => !v.trim() || /^(#?\d+|https?:\/\/\S+\/pull\/\d+\S*)$/.test(v.trim()) ? undefined : 'Enter a number, or a link with /pull/ in it.',
  }))?.trim();
  if (!target) return;
  const isLink = target.startsWith('http');
  if (!isLink) {
    const repo = await openRepo();
    if (repo) await prepare(store, repo, [target], `#${target.replace('#', '')}`);
    return;
  }
  const name = target.replace(/^.*?\/\/[^/]+\/(.+)\/pull\/(\d+).*$/, '$1#$2');
  try {
    // This is enough if it is prepared already, or if the open folder is a clone of its repository.
    await prepare(store, vscode.workspace.workspaceFolders?.[0]?.uri.fsPath, [target], name);
  } catch (error) {
    if (!/is not a clone of|not a git repository/.test((error as Error).message)) throw error;
    const clone = await vscode.window.showOpenDialog({
      title: `Choose your clone of ${name.split('#')[0]}`, openLabel: 'Use This Clone', canSelectFolders: true, canSelectFiles: false,
    });
    if (clone) await prepare(store, clone[0].fsPath, [target], name);
  }
}

async function start(store: Store) {
  const repo = await openRepo();
  if (!repo) return;
  const [names, current, main] = await Promise.all([
    git(repo, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'),
    git(repo, 'branch', '--show-current'),
    git(repo, 'rev-parse', '--abbrev-ref', 'origin/HEAD').catch(() => ''),
  ]);
  const branches = names.split('\n').filter((n) => n && n !== 'origin' && !n.endsWith('/HEAD'));
  const sorted = (first: string, note: string): vscode.QuickPickItem[] => {
    const rest = branches.filter((b) => b !== first).map((label) => ({ label }));
    return first ? [{ label: first, description: note }, ...rest] : rest;
  };
  const head = await pickRef(sorted(current.trim() || 'HEAD', 'current'), 'Review a change (1 of 2)', 'The branch or commit to review');
  if (!head) return;
  const base = await pickRef(sorted(main.trim(), 'default branch').filter((b) => b.label !== head), 'Review a change (2 of 2)', 'What to compare it with');
  if (!base) return;

  await prepare(store, repo, [base, head], head);
}

async function pickSaved(store: Store, title: string): Promise<Saved | undefined> {
  const all = await store.list();
  if (!all.length) { void vscode.window.showInformationMessage('There are no saved reviews yet.'); return; }
  const items = all.map((saved) => ({
    saved, label: saved.meta.title,
    description: saved.meta.pr ? `${saved.meta.pr.repo}#${saved.meta.pr.number} by ${saved.meta.pr.author}` : saved.meta.branch,
    detail: `${path.basename(saved.meta.repo)}, ${new Date(saved.meta.created).toLocaleString()}`,
  }));
  return (await vscode.window.showQuickPick(items, { title, matchOnDescription: true, matchOnDetail: true }))?.saved;
}

async function remove(store: Store) {
  const saved = await pickSaved(store, 'Delete a saved review');
  if (!saved) return;
  if (vscode.workspace.workspaceFolders?.some((f) => f.uri.fsPath === saved.tree)) {
    void vscode.window.showInformationMessage('This review is open here. Delete it from another window.');
    return;
  }
  const answer = await vscode.window.showWarningMessage(`Delete the review "${saved.meta.title}"?`,
    { modal: true, detail: 'This deletes its analysis, its notes and its checkout. Your repository is not changed.' }, 'Delete');
  if (answer === 'Delete') await store.delete(saved);
}

async function activateReview(context: vscode.ExtensionContext, store: Store, saved: Saved) {
  const review = await store.review(saved.dir);
  const done = new Set(await store.load<string[]>(saved.dir, 'done.json', []));
  const diffs = new Diffs(saved.tree, review, vscode.Uri.joinPath(context.extensionUri, 'media'));
  const notes = new Notes(await store.notes(saved.dir), diffs, (all) => store.save(saved.dir, 'notes.json', all));
  let current: Change | undefined;
  let at = ''; // the diff that is open
  let selected: number | undefined; // the open item of the panel
  let closed: number | undefined; // the one that was open, to go on from there
  const places = new Map(review.changes.map((c) => [c.id, placesOf(review, c)]));
  const all = [...places.values()].flat();
  for (const c of review.changes) if (done.has(c.id)) tick(done, all, c.id, true); // from before each diff had a box
  let asked = 0;

  const showTest = async (index: number, test: number) => {
    const t = current?.conditions[index]?.tests[test];
    if (t?.line) await diffs.showTest(t.path, t.line, t.lines.flatMap((l) => l.line ?? []));
  };

  const ask = async (change: Change, question: string, condition?: number) => {
    const id = `${change.id}/${++asked}`;
    panel.answer(id, question, '', 'waiting', condition);
    try {
      const model = setting('model');
      const text = await reviewTool(['ask', '-C', saved.tree, ...(model ? [`--model=${model}`] : []), path.join(saved.dir, 'review.json'), change.id], { input: question });
      panel.answer(id, question, text.trim(), 'done', condition);
    } catch (error) {
      panel.answer(id, question, (error as Error).message, 'failed', condition);
    }
  };

  const onPanel = guard(async (m: FromPanel) => {
    if (m.type === 'focus') await vscode.commands.executeCommand('setContext', 'reviewTool.conditionsFocus', m.on);
    if (!current) return;
    const c = 'index' in m && m.type !== 'problem' ? current.conditions[m.index] : undefined;
    if (m.type === 'item') await select(m.item, true);
    else if (m.type === 'toggle') await toggleItem(true);
    else if (m.type === 'next') await nextItem(m.by, true);
    else if (m.type === 'leave') await focusDiff();
    else if (m.type === 'reviewed') await toggleReviewed();
    else if (m.type === 'test') await showTest(m.index, m.test);
    else if (m.type === 'place') await showChange(current.id, m.key);
    else if (m.type === 'tick') await setDone([[m.key, m.on]]);
    else if (m.type === 'step') await step(m.by);
    else if (m.type === 'map') await openMap();
    else if (m.type === 'line') {
      // It can also be in code that did not change, which no diff in the map has.
      const place = places.get(current.id)!.some((p) => p.path === m.path) && placeAt(places.get(current.id)!, m.path, m.side, m.line);
      if (place) { at = place.key; mark(); }
      await diffs.show(m.path, m.side, m.line, { mark: true, peek: m.peek });
    }
    else if (m.type === 'note' && c) {
      const part = review.parts.find((p) => p.id === current!.parts[0]?.id);
      const at = c.line ? { path: c.path, side: c.side, line: c.line } : part && { path: part.path, ...startOf(part) };
      if (!at) return;
      await notes.add(at.side, at.path, at.line, at.line,
        `Please add a ${onlyUnitTested(c) ? 'component or integration test, which goes through the interface as a client does,' : 'test'} for this ${c.kind} of ${c.owner}: ${c.text}${needsTest(c) && c.missing ? `\nNot covered: ${c.missing}` : ''}`);
      await diffs.show(at.path, at.side, at.line);
    } else if (m.type === 'problem') {
      const p = current.problems?.[m.index];
      const part = review.parts.find((o) => o.id === current!.parts[0]?.id);
      const at = p?.line ? { path: p.path, side: 'new' as const, line: p.line } : part && { path: part.path, ...startOf(part) };
      if (!p || !at) return;
      await notes.add(at.side, at.path, at.line, at.line, `This looks like a bug. ${p.effect}\nHow it happens: ${p.trigger}`);
      await diffs.show(at.path, at.side, at.line);
    } else if (m.type === 'doubt' && c) await ask(current, doubt(c), m.index);
    else if (m.type === 'ask') {
      if (isRest(current.id)) panel.answer(`${current.id}/${++asked}`, m.question, 'Claude has no summary of this code to start from. Select one of the other changes to ask about it.', 'failed');
      else await ask(current, m.question);
    }
  });
  const panel = new Panel(vscode.Uri.joinPath(context.extensionUri, 'media'), onPanel);

  const map = new ReviewMap(vscode.Uri.joinPath(context.extensionUri, 'media'), diffs, guard(async (m: FromMap) => {
    if (m.type === 'focus') await vscode.commands.executeCommand('setContext', 'reviewTool.mapFocus', m.on);
    else if (m.type === 'place' && current) await showChange(current.id, m.key);
    else if (m.type === 'move' && current) await showChange(current.id, m.key, true);
    else if (m.type === 'leave') await focusDiff();
    else if (m.type === 'tick') await setDone([[m.key, m.on]]);
  }));

  const tree = new ChangeList(review, places, done);
  const list = vscode.window.createTreeView('reviewTool.changes', { treeDataProvider: tree, manageCheckboxStateManually: true });
  const progress = () => {
    const count = all.filter((p) => done.has(p.key)).length;
    list.message = review.changes.length ? `${count} of ${all.length} diffs reviewed. Every changed line and file is in this list.` : 'Nothing changed.';
  };
  progress();
  list.title = 'Changes';
  list.description = saved.meta.title;
  list.onDidChangeCheckboxState(guard(async ({ items }: vscode.TreeCheckboxChangeEvent<Change | Place>) => {
    await setDone(items.map(([s, state]) => ['id' in s ? s.id : s.key, state === vscode.TreeItemCheckboxState.Checked]));
  }));
  const mark = () => {
    panel.mark(at, [...done], selected);
    map.mark(at, [...done]);
    const place = all.find((p) => p.key === at);
    if (place && list.visible) void list.reveal(place, { select: true, focus: false }).then(undefined, () => undefined);
  };
  const setDone = async (changes: [string, boolean][]) => {
    for (const [id, on] of changes) tick(done, all, id, on);
    progress();
    tree.refresh();
    mark();
    await store.save(saved.dir, 'done.json', [...done]);
  };

  /** Makes a change the one that the panel and the map show. */
  const enter = (change: Change) => {
    if (current !== change) {
      const { id } = change;
      current = change;
      selected = closed = undefined;
      panel.show(change, places.get(id)!, interfacesOf(review, change));
      map.show(change, places.get(id)!);
      diffs.setFocus(change.parts.map((p) => p.id));
    }
  };
  /** Opens a diff of a change, or its first one. With `peek`, the keyboard stays where it is. */
  const showChange = async (id: string, key?: string, peek = false) => {
    const change = review.changes.find((c) => c.id === id);
    if (!change) return;
    enter(change);
    const place = places.get(id)!.find((p) => p.key === key) ?? places.get(id)![0];
    at = place?.key ?? '';
    mark();
    if (place) await diffs.show(place.path, startOf(place.parts[0]).side, startOf(place.parts[0]).line, { peek });
  };
  /** Opens an item of the panel, with its line in the diff and its diff in the map, or closes the open one. */
  const select = async (item: number | undefined, peek = false) => {
    if (!current) return;
    const { kind, index } = itemsOf(current)[item ?? -1] ?? {};
    closed = kind ? undefined : selected ?? closed;
    selected = kind && item;
    const own = places.get(current.id)!;
    const c = kind === 'condition' ? current.conditions[index!] : undefined;
    const keys = c && placesFor(own, c);
    const p = kind === 'problem' ? current.problems![index!] : undefined;
    const cited = c?.line ? { path: c.path, side: c.side, line: c.line } : p?.line ? { path: p.path, side: 'new' as const, line: p.line } : undefined;
    const place = cited ? placeAt(own, cited.path, cited.side, cited.line, keys) : own.find((o) => keys?.includes(o.key));
    if (place) at = place.key;
    map.dim(keys);
    mark();
    const first = c?.tests.findIndex((t) => t.line) ?? -1;
    // The test would open on top of the map.
    if (first >= 0 && !map.visible) await showTest(index!, first);
    if (cited) await diffs.show(cited.path, cited.side, cited.line, { mark: true, peek });
    else if (place) await diffs.show(place.path, startOf(place.parts[0]).side, startOf(place.parts[0]).line, { peek });
  };
  /** Goes to the next or previous condition or possible bug, also into the next change. */
  const nextItem = async (by: 1 | -1, peek = false) => {
    const next = current && stepItem(review.changes, current.id, selected ?? closed, by);
    if (!next) return;
    enter(review.changes.find((c) => c.id === next.change)!);
    await select(next.item, peek);
  };
  /** Closes the open item, or opens it again. */
  const toggleItem = async (peek = false) => { await select(selected === undefined ? closed : undefined, peek); };
  const nextChange = async (by: number) => {
    const next = review.changes[review.changes.indexOf(current!) + by];
    if (next) await showChange(next.id);
  };
  const toggleReviewed = async () => { if (at) await setDone([[at, !done.has(at)]]); };
  const focusDiff = () => vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
  const openMap = async () => {
    const open = map.visible;
    await map.open();
    if (!open) await diffs.again(); // the diff now has less room, so its lines may be out of view
  };
  /** Goes to the next or previous diff in reading order, also into the next change. */
  const step = async (by: number) => {
    const next = all[all.findIndex((p) => p.key === at) + by];
    if (next) await showChange(next.change, next.key);
  };

  const send = async () => {
    const drafts = notes.drafts;
    if (!drafts.length) return;
    if (!vscode.workspace.isTrusted) {
      const choice = await vscode.window.showWarningMessage('Trust this window before you send notes.',
        { modal: true, detail: 'Claude Code runs in a terminal, and VS Code only opens one in a trusted window. Your notes are still drafts.' }, 'Manage Trust');
      if (choice) await vscode.commands.executeCommand('workbench.trust.manage');
      return;
    }
    // Claude runs where the user can see it, with its usual permission prompts.
    const terminal = vscode.window.createTerminal({
      name: 'Claude: review notes', cwd: saved.meta.repo, location: vscode.TerminalLocation.Panel,
      isTransient: true, // restoring it after a restart would send the notes again
      shellPath: setting('claudeCommand') || 'claude', shellArgs: [notesPrompt(drafts, review.head, saved.meta.branch)],
    });
    terminal.show();
    // It does not start if Claude Code is missing.
    let closed: vscode.Disposable | undefined;
    const started = await Promise.race([
      terminal.processId,
      new Promise<undefined>((resolve) => {
        closed = vscode.window.onDidCloseTerminal((t) => { if (t === terminal) resolve(undefined); });
      }),
    ]);
    closed?.dispose();
    if (!started) throw new Error('Claude Code did not start, so the notes are still drafts.');
    await notes.setSent(drafts, true);
  };

  context.subscriptions.push(
    diffs, notes, list, map,
    vscode.workspace.registerTextDocumentContentProvider(BASE, diffs),
    vscode.window.registerWebviewViewProvider('reviewTool.conditions', panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerTreeDataProvider('reviewTool.files', new FileList(review)),
    vscode.window.registerTreeDataProvider('reviewTool.notes', notes),
    vscode.languages.registerHoverProvider({ scheme: 'file' }, {
      provideHover: (doc, position) => {
        const at = diffs.locate(doc.uri);
        const here = (h: { path: string; line: number | null }) => at?.side === 'new' && h.path === at.path && h.line === position.line + 1;
        const texts = new Set(review.changes.flatMap((c) => c.problems ?? []).filter(here).map((p) => `Possible bug: ${p.effect} ${p.trigger}`));
        return texts.size ? new vscode.Hover([...texts].map((t) => new vscode.MarkdownString(toMarkdown(t)))) : undefined;
      },
    }),
    command('reviewTool.showChange', showChange),
    command('reviewTool.nextDiff', () => step(1)),
    command('reviewTool.previousDiff', () => step(-1)),
    command('reviewTool.nextCondition', () => nextItem(1)),
    command('reviewTool.previousCondition', () => nextItem(-1)),
    command('reviewTool.toggleCondition', () => toggleItem()),
    command('reviewTool.nextChange', () => nextChange(1)),
    command('reviewTool.previousChange', () => nextChange(-1)),
    command('reviewTool.toggleReviewed', toggleReviewed),
    command('reviewTool.focusConditions', async () => {
      await vscode.commands.executeCommand('reviewTool.conditions.focus');
      panel.focus();
    }),
    command('reviewTool.focusDiff', focusDiff),
    command('reviewTool.openMap', openMap),
    command('reviewTool.showFile', (p: string) => diffs.show(p)),
    command('reviewTool.showNote', (n: Note) => diffs.show(n.path, n.side, n.start)),
    command('reviewTool.send', send),
    command('reviewTool.saveNote', (reply: vscode.CommentReply) => notes.saveNew(reply)),
    command('reviewTool.editNote', (c: NoteComment) => notes.edit(c)),
    command('reviewTool.saveEdit', (c: NoteComment) => notes.saveEdit(c)),
    command('reviewTool.cancelEdit', (c: NoteComment) => notes.cancel(c)),
    command('reviewTool.redraftNote', (c: NoteComment) => notes.setSent([c.note], false)),
    command('reviewTool.deleteNote', (c: NoteComment) => notes.remove(c)),
  );
  await vscode.commands.executeCommand('setContext', 'reviewTool.active', true);
  await vscode.commands.executeCommand('reviewTool.conditions.focus');
  await vscode.commands.executeCommand('reviewTool.changes.focus');
  if (review.changes[0]) await showChange(review.changes[0].id);
}

/** Reports a failure to the user, and says nothing when they cancelled. */
function guard<A extends unknown[]>(run: (...args: A) => unknown) {
  return async (...args: A) => {
    try { await run(...args); } catch (error) {
      if (!(error instanceof vscode.CancellationError)) void vscode.window.showErrorMessage(`Review Tool: ${(error as Error).message}`);
    }
  };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const command = (id: string, run: (...args: any[]) => unknown) => vscode.commands.registerCommand(id, guard(run));

export async function activate(context: vscode.ExtensionContext) {
  const store = new Store([sharedRoot(), path.join(context.globalStorageUri.fsPath, 'reviews')]);
  context.subscriptions.push(
    command('reviewTool.start', () => start(store)),
    command('reviewTool.startPullRequest', () => startPullRequest(store)),
    command('reviewTool.open', async () => { const s = await pickSaved(store, 'Open a saved review'); if (s) await openSaved(s); }),
    command('reviewTool.delete', () => remove(store)),
  );
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (folder?.uri.scheme !== 'file') return;
  await guard(async () => {
    const saved = await store.at(folder.uri.fsPath);
    if (saved) await activateReview(context, store, saved);
  })();
}
