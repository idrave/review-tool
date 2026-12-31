import * as path from 'node:path';
import * as vscode from 'vscode';
import { git } from './git';
import { FileChange, hardLines, mapLine, Part, Review, toMarkdown } from './model';

export const BASE = 'review-tool-base';

/** Opens the change's files as diffs, and marks lines in them. */
export class Diffs implements vscode.TextDocumentContentProvider {
  private readonly cited = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid', borderWidth: '1px', borderColor: new vscode.ThemeColor('focusBorder'),
    overviewRulerColor: new vscode.ThemeColor('focusBorder'),
  });
  private readonly asserted = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.findMatchForeground'),
  });

  private readonly faded = vscode.window.createTextEditorDecorationType({ isWholeLine: true, opacity: '0.35' });
  private readonly focused = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: 'solid', borderWidth: '0 0 0 4px', borderColor: new vscode.ThemeColor('focusBorder'),
  });
  private readonly hover = vscode.window.createTextEditorDecorationType({});
  private readonly hard: vscode.TextEditorDecorationType;
  private focus = new Set<string>();
  private readonly onEditors = vscode.window.onDidChangeVisibleTextEditors(() => this.draw());

  private readonly onClick = vscode.window.onDidChangeTextEditorSelection((e) => this.explain(e));

  constructor(private readonly tree: string, private readonly review: Review, media: vscode.Uri) {
    this.hard = vscode.window.createTextEditorDecorationType({
      backgroundColor: 'rgba(160, 100, 255, 0.35)', borderRadius: '3px',
      overviewRulerColor: new vscode.ThemeColor('charts.purple'), overviewRulerLane: vscode.OverviewRulerLane.Center,
      // Not in the margin, as VS Code gives an icon there no hover and no click.
      before: { contentIconPath: vscode.Uri.joinPath(media, 'hard.svg'), width: '1.1em', height: '1.1em' },
    });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    // A file that the change adds has no old version, and one it removes has no new one.
    if (uri.query === 'none') return '';
    return git(this.tree, 'cat-file', 'blob', `${this.review.base}:${uri.path.slice(1)}`);
  }

  /** The lines of a changed file before or after the change. They come from git, as a link in the checkout could lead anywhere. */
  async lines(side: 'new' | 'old', p: string): Promise<string[]> {
    const file = this.file(p);
    const own = side === 'new' ? file?.new_path : file?.old_path;
    if (!own) return [];
    const text = await git(this.tree, 'cat-file', 'blob', `${side === 'new' ? this.review.head : this.review.base}:${own}`).catch(() => '');
    return text.replace(/\n$/, '').split('\n');
  }

  private file(p: string): FileChange | undefined {
    return this.review.files.find((f) => f.new_path === p || f.old_path === p);
  }

  uri(side: 'new' | 'old', p: string): vscode.Uri {
    const file = this.file(p);
    const own = side === 'new' ? file?.new_path : file?.old_path;
    if (side === 'new' && (own || !file)) return vscode.Uri.file(path.join(this.tree, own ?? p));
    return vscode.Uri.from({ scheme: BASE, path: `/${own ?? p}`, query: own ? '' : 'none' });
  }

  /** Which side and file of the change a document is, if any. */
  locate(uri: vscode.Uri): { side: 'new' | 'old'; path: string } | undefined {
    if (uri.scheme === BASE) return uri.query === 'none' ? undefined : { side: 'old', path: uri.path.slice(1) };
    if (uri.scheme !== 'file') return undefined;
    const relative = path.relative(this.tree, uri.fsPath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
    return { side: 'new', path: relative.split(path.sep).join('/') };
  }

  /** Makes the parts of one change stand out, and fades those of the others. */
  setFocus(ids: string[]) {
    this.focus = new Set(ids);
    this.draw();
  }

  private draw() {
    for (const editor of vscode.window.visibleTextEditors) {
      const at = this.locate(editor.document.uri);
      if (!at) continue;
      const file = this.file(at.path);
      const path = file?.new_path ?? file?.old_path;
      const parts = this.review.parts.filter((p) => p.path === path && p[at.side]);
      const ranges = (list: Part[]) => list.map((p) => new vscode.Range(p[at.side]![0] - 1, 0, p[at.side]![1] - 1, 0));
      editor.setDecorations(this.focused, ranges(parts.filter((p) => this.focus.has(p.id))));
      editor.setDecorations(this.faded, ranges(parts.filter((p) => !this.focus.has(p.id))));
      if (at.side !== 'new') continue;
      const hard = this.explained(editor.document, at.path);
      editor.setDecorations(this.hover, hard);
      editor.setDecorations(this.hard, hard.map(({ range }) => {
        const start = editor.document.lineAt(range.start.line).firstNonWhitespaceCharacterIndex;
        // The icon goes in the space before the code, so that the code stays where it is.
        const margin = start ? '0 0.2em 0 -1.3em' : '0 0.2em 0 0';
        return { range: range.with(range.start.with({ character: start })), renderOptions: { before: { margin } } };
      }));
    }
  }

  /** The lines that are hard to follow, each with its explanation to read on hover. */
  private explained(doc: vscode.TextDocument, path: string): vscode.DecorationOptions[] {
    return [...hardLines(this.review, path)].filter(([line]) => line <= doc.lineCount).map(([line, texts]) => (
      { range: doc.lineAt(line - 1).range, hoverMessage: texts.map((t) => new vscode.MarkdownString(toMarkdown(t))) }));
  }

  /** Shows the explanation when a marked line, its icon or its number is clicked. */
  private async explain({ textEditor: editor, selections: [selection], kind }: vscode.TextEditorSelectionChangeEvent) {
    const at = kind === vscode.TextEditorSelectionChangeKind.Mouse && this.locate(editor.document.uri);
    if (!at || at.side !== 'new') return;
    const { start, end } = selection;
    // A click on its number selects all of it. Any other selection is for something else, such as a note.
    const whole = start.character === 0 && end.isEqual(editor.document.lineAt(start.line).rangeIncludingLineBreak.end);
    const line = this.explained(editor.document, at.path).find(({ range }) => range.start.line === start.line);
    if (!line || !(selection.isEmpty || whole)) return;
    // A click can also be the start of a double click, or of dragging over the code.
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (!editor.selection.isEqual(selection) || vscode.window.activeTextEditor !== editor) return;
    if (whole) editor.selection = new vscode.Selection(line.range.start, line.range.start); // the hover opens at the cursor
    await vscode.commands.executeCommand('editor.action.showHover', { focus: 'noAutoFocus' });
  }

  async show(p: string, side: 'new' | 'old' = 'new', line = 1, mark = false): Promise<void> {
    // One at a time, and only the last one asked for, or a slow one could end up on top.
    const turn = ++this.asked;
    this.showing = this.showing.catch(() => undefined).then(() => turn === this.asked ? this.open(p, side, line, mark) : undefined);
    await this.showing;
  }

  private asked = 0;
  private showing: Promise<void> = Promise.resolve();
  private async open(p: string, side: 'new' | 'old', line: number, mark: boolean): Promise<void> {
    const file = this.file(p);
    if (this.review.parts.some((part) => part.path === p && part.what?.startsWith('binary'))) {
      // Its old version cannot be shown as text, so show the new one alone, such as an image.
      if (file?.new_path) await vscode.commands.executeCommand('vscode.open', this.uri('new', p), { viewColumn: vscode.ViewColumn.One, preview: true });
      else void vscode.window.showInformationMessage(`${p} is a binary file that this change removes.`);
      return;
    }
    const [left, right] = [this.uri('old', p), this.uri('new', p)];
    let target = line;
    if (side === 'old' && file?.new_path && file.old_path) {
      const diff = await git(this.tree, 'diff', '-U0', '-M', '--no-ext-diff', '--no-textconv',
        this.review.base, this.review.head, '--', file.old_path, file.new_path);
      target = mapLine(diff, line);
    }
    const at = new vscode.Range(target - 1, 0, target - 1, 0);
    const options: vscode.TextDocumentShowOptions = {
      viewColumn: vscode.ViewColumn.One, selection: at, preview: true, preserveFocus: false,
    };
    if (file) await vscode.commands.executeCommand('vscode.diff', left, right, `${path.posix.basename(p)} (review)`, options);
    else await vscode.window.showTextDocument(right, options);
    const editors = vscode.window.visibleTextEditors;
    const same = (uri: vscode.Uri) => editors.filter((e) => e.document.uri.toString() === uri.toString());
    for (const e of [...same(left), ...same(right)]) e.setDecorations(this.cited, []);
    for (const e of same(right)) e.revealRange(at, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    this.draw();
    if (mark) {
      const range = new vscode.Range(line - 1, 0, line - 1, 0);
      for (const e of same(side === 'old' ? left : right)) e.setDecorations(this.cited, [range]);
    }
  }

  /** Makes room under the diff, if there is no second group of editors yet. */
  async makeRoom(size: number): Promise<void> {
    if (vscode.window.tabGroups.all.length < 2) {
      await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 1, groups: [{ size: 1 - size }, { size }] });
    }
  }

  /** Opens a test under the diff, with the lines that check the condition marked. */
  async showTest(p: string, line: number, lines: number[]): Promise<void> {
    await this.makeRoom(0.38);
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(this.tree, p)), {
      viewColumn: vscode.ViewColumn.Two, preview: true, preserveFocus: true,
    });
    editor.setDecorations(this.asserted, lines.map((n) => new vscode.Range(n - 1, 0, n - 1, 0)));
    editor.revealRange(new vscode.Range(line - 1, 0, line - 1, 0), vscode.TextEditorRevealType.AtTop);
  }

  dispose() { for (const d of [this.cited, this.asserted, this.faded, this.focused, this.hard, this.hover, this.onEditors, this.onClick]) d.dispose(); }
}
