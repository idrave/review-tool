import * as vscode from 'vscode';
import { Change, describe, FileChange, isRest, needsTest, onlyUnitTested, Place, placesOf, Review, shortName, startOf } from './model';

/** The changes to review, each with the code it is in and a checkbox. */
export class ChangeList implements vscode.TreeDataProvider<Change | Place> {
  private readonly places: Map<string, Place[]>;
  constructor(private readonly review: Review, private readonly done: Set<string>) {
    this.places = new Map(review.changes.map((c) => [c.id, placesOf(review, c)]));
  }
  getChildren(item?: Change | Place): (Change | Place)[] {
    if (!item) return this.review.changes;
    return 'id' in item ? this.places.get(item.id)! : [];
  }
  getParent(item: Change | Place) { return 'id' in item ? undefined : this.review.changes.find((c) => c.id === item.change); }
  getTreeItem(item: Change | Place): vscode.TreeItem {
    return 'id' in item ? this.changeItem(item) : this.placeItem(item);
  }
  private changeItem(change: Change) {
    const item = new vscode.TreeItem(change.title, vscode.TreeItemCollapsibleState.Expanded);
    item.id = change.id;
    item.description = describe(change);
    item.tooltip = change.summary;
    item.iconPath = isRest(change.id) ? new vscode.ThemeIcon('question')
      : change.problems?.length ? new vscode.ThemeIcon('bug', new vscode.ThemeColor('list.errorForeground'))
      : !change.conditions.length ? new vscode.ThemeIcon('wrench')
        : change.conditions.some((c) => needsTest(c) || onlyUnitTested(c))
          ? new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'))
          : new vscode.ThemeIcon('symbol-event');
    item.checkboxState = {
      state: this.done.has(change.id) ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked,
      tooltip: 'Reviewed',
    };
    item.command = { command: 'reviewTool.showChange', title: 'Show', arguments: [change.id] };
    return item;
  }
  private placeItem(place: Place) {
    const item = new vscode.TreeItem(place.symbol ? shortName(place.symbol) : place.path.split('/').pop()!);
    const { side, line } = startOf(place.parts[0]);
    item.id = `${place.change}/${place.path}/${place.symbol}`;
    const more = place.parts.length - 1;
    const at = `line ${line}${more ? ` and ${more} more place${more > 1 ? 's' : ''}` : ''}`;
    item.description = place.parts[0].what || (place.parts.every((p) => !p.new) ? 'removed' : at);
    item.tooltip = [`${place.path}:${line}`, ...place.notes].join('\n');
    item.command = { command: 'reviewTool.showChange', title: 'Show', arguments: [place.change, place.path, side, line] };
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
