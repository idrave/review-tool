import * as vscode from 'vscode';
import { describe, FileChange, needsTest, Review, ReviewSymbol, shortName } from './model';

/** The changed functions and classes, with a checkbox for each one reviewed. */
export class SymbolList implements vscode.TreeDataProvider<ReviewSymbol> {
  constructor(private readonly review: Review, private readonly done: Set<string>) {}
  getChildren(symbol?: ReviewSymbol) { return symbol ? [] : [...this.review.symbols].sort((a, b) => Number(a.internal) - Number(b.internal)); }
  getParent() { return undefined; }
  getTreeItem(symbol: ReviewSymbol): vscode.TreeItem {
    const item = new vscode.TreeItem(shortName(symbol.name));
    item.id = symbol.id;
    item.description = describe(symbol);
    item.tooltip = `${symbol.signature}\n${symbol.path}:${symbol.start}`;
    item.iconPath = symbol.conditions.some(needsTest)
      ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
      : new vscode.ThemeIcon(symbol.kind === 'class' ? 'symbol-class' : 'symbol-method');
    item.checkboxState = {
      state: this.done.has(symbol.id) ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked,
      tooltip: 'Reviewed',
    };
    item.command = { command: 'reviewTool.showSymbol', title: 'Show', arguments: [symbol.id] };
    return item;
  }
}

export class FileList implements vscode.TreeDataProvider<FileChange> {
  constructor(private readonly review: Review) {}
  getChildren(file?: FileChange) { return file ? [] : this.review.files; }
  getTreeItem(file: FileChange): vscode.TreeItem {
    const path = (file.new_path ?? file.old_path)!;
    const item = new vscode.TreeItem(path);
    const status = { A: 'added', D: 'removed', R: 'renamed', C: 'copied' }[file.status];
    item.description = [status, this.review.not_analysed.includes(path) ? 'not analysed' : ''].filter(Boolean).join(', ');
    item.iconPath = vscode.ThemeIcon.File;
    item.command = { command: 'reviewTool.showFile', title: 'Show', arguments: [path] };
    return item;
  }
}
