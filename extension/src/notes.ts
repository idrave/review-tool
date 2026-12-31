import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { Diffs } from './diffs';
import { Note } from './model';

class NoteComment implements vscode.Comment {
  mode = vscode.CommentMode.Preview;
  author: vscode.CommentAuthorInformation = { name: 'You' };
  thread?: vscode.CommentThread;
  body: string | vscode.MarkdownString;
  constructor(readonly note: Note) { this.body = plain(note.text); }
  get label() { return this.note.sent ? 'Sent to Claude' : 'Draft'; }
  get contextValue() { return this.note.sent ? 'sent' : 'draft'; }
}

/** Shows a note as it was typed. */
function plain(text: string) { return new vscode.MarkdownString().appendText(text); }

/** Draft notes on lines of the change, kept with the review. */
export class Notes implements vscode.TreeDataProvider<Note> {
  private readonly controller = vscode.comments.createCommentController('reviewTool', 'Review notes');
  private readonly comments = new Map<string, NoteComment>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private saving: Promise<void> = Promise.resolve();

  constructor(readonly all: Note[], private readonly diffs: Diffs, private readonly write: (notes: Note[]) => Promise<void>) {
    this.controller.options = { placeHolder: 'What should change here?', prompt: 'Add a note' };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (doc) => diffs.locate(doc.uri) ? [new vscode.Range(0, 0, doc.lineCount - 1, 0)] : [],
    };
    all.forEach((n) => this.attach(n));
    this.refresh();
  }

  get drafts() { return this.all.filter((n) => !n.sent); }

  private refresh() {
    void vscode.commands.executeCommand('setContext', 'reviewTool.hasDrafts', this.drafts.length > 0);
    this.changed.fire();
  }

  private store(): Promise<void> {
    this.refresh();
    const copy = structuredClone(this.all);
    this.saving = this.saving.catch(() => undefined).then(() => this.write(copy));
    return this.saving;
  }

  private attach(note: Note, thread?: vscode.CommentThread) {
    const comment = new NoteComment(note);
    thread ??= this.controller.createCommentThread(
      this.diffs.uri(note.side, note.path), new vscode.Range(note.start - 1, 0, note.end - 1, 0), []);
    thread.canReply = false;
    thread.label = 'Note';
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    comment.thread = thread;
    thread.comments = [comment];
    this.comments.set(note.id, comment);
  }

  async add(side: 'new' | 'old', path: string, start: number, end: number, text: string, thread?: vscode.CommentThread) {
    const doc = await vscode.workspace.openTextDocument(this.diffs.uri(side, path));
    const code = doc.getText(new vscode.Range(start - 1, 0, end - 1, Number.MAX_SAFE_INTEGER));
    const note: Note = { id: randomUUID(), side, path, start, end, code, text, sent: false };
    this.all.push(note);
    this.attach(note, thread);
    await this.store();
  }

  async saveNew(reply: vscode.CommentReply) {
    const at = this.diffs.locate(reply.thread.uri);
    const range = reply.thread.range;
    if (!at || !range || !reply.text.trim()) return;
    await this.add(at.side, at.path, range.start.line + 1, range.end.line + 1, reply.text.trim(), reply.thread);
  }

  edit(comment: NoteComment) { this.setMode(comment, comment.note.text, vscode.CommentMode.Editing); }
  cancel(comment: NoteComment) { this.setMode(comment, plain(comment.note.text), vscode.CommentMode.Preview); }

  async saveEdit(comment: NoteComment) {
    const text = (typeof comment.body === 'string' ? comment.body : comment.body.value).trim();
    if (text) comment.note.text = text;
    this.cancel(comment);
    await this.store();
  }

  private setMode(comment: NoteComment, body: string | vscode.MarkdownString, mode: vscode.CommentMode) {
    comment.body = body;
    comment.mode = mode;
    if (comment.thread) comment.thread.comments = [comment];
  }

  async remove(comment: NoteComment) {
    comment.thread?.dispose();
    this.comments.delete(comment.note.id);
    this.all.splice(this.all.findIndex((n) => n.id === comment.note.id), 1);
    await this.store();
  }

  async setSent(notes: Note[], sent: boolean) {
    for (const note of notes) {
      note.sent = sent;
      const comment = this.comments.get(note.id);
      if (comment) this.cancel(comment);
    }
    await this.store();
  }

  getChildren(note?: Note) { return note ? [] : [...this.all].sort((a, b) => Number(a.sent) - Number(b.sent)); }

  getTreeItem(note: Note): vscode.TreeItem {
    const item = new vscode.TreeItem(note.text.split('\n')[0]);
    item.description = `${note.path.split('/').pop()}:${note.start}`;
    item.tooltip = note.text;
    item.iconPath = new vscode.ThemeIcon(note.sent ? 'check' : 'comment-draft');
    item.command = { command: 'reviewTool.showNote', title: 'Show Note', arguments: [note] };
    return item;
  }

  dispose() { this.controller.dispose(); this.changed.dispose(); }
}
export type { NoteComment };
