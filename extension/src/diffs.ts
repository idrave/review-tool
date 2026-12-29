import * as path from 'node:path';
import * as vscode from 'vscode';
import { git } from './git';
import { FileChange, mapLine, Review } from './model';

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

  constructor(private readonly tree: string, private readonly review: Review) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    // A file that the change adds has no old version, and one it removes has no new one.
    if (uri.query === 'none') return '';
    return git(this.tree, 'cat-file', 'blob', `${this.review.base}:${uri.path.slice(1)}`);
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

  async show(p: string, side: 'new' | 'old' = 'new', line = 1, mark = false): Promise<void> {
    const file = this.file(p);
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
    if (mark) {
      const range = new vscode.Range(line - 1, 0, line - 1, 0);
      for (const e of same(side === 'old' ? left : right)) e.setDecorations(this.cited, [range]);
    }
  }

  /** Opens a test under the diff, with the lines that check the condition marked. */
  async showTest(p: string, line: number, lines: number[]): Promise<void> {
    if (vscode.window.tabGroups.all.length < 2) {
      await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 1, groups: [{ size: 0.62 }, { size: 0.38 }] });
    }
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(this.tree, p)), {
      viewColumn: vscode.ViewColumn.Two, preview: true, preserveFocus: true,
    });
    editor.setDecorations(this.asserted, lines.map((n) => new vscode.Range(n - 1, 0, n - 1, 0)));
    editor.revealRange(new vscode.Range(line - 1, 0, line - 1, 0), vscode.TextEditorRevealType.AtTop);
  }

  dispose() { this.cited.dispose(); this.asserted.dispose(); }
}
