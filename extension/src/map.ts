import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { Diffs } from './diffs';
import { Change, Place, Review, rowsOf } from './model';
import { summary } from './panel';

export type FromMap = { type: 'ready' } | { type: 'place'; key: string } | { type: 'tick'; key: string; on: boolean };

/** The most lines of a diff that its box shows. The rest is in the diff editor. */
const MOST_ROWS = 18;

/** The diffs of the selected change as boxes, with an arrow from each to those that it leads to. */
export class ReviewMap {
  private panel?: vscode.WebviewPanel;
  private shown?: { change: Change; places: Place[] };
  private marked = { current: '', done: [] as string[] };
  private keys?: string[];
  constructor(private readonly media: vscode.Uri, private readonly diffs: Diffs, private readonly review: Review,
    private readonly handle: (message: FromMap) => unknown) {}

  get visible() { return !!this.panel?.visible; }

  async open() {
    if (this.panel) { this.panel.reveal(undefined, true); return; }
    await this.diffs.makeRoom(0.5);
    const panel = this.panel = vscode.window.createWebviewPanel('reviewTool.map', 'Map', { viewColumn: vscode.ViewColumn.Two, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [this.media] });
    panel.onDidDispose(() => { this.panel = undefined; });
    const { webview } = panel;
    const nonce = randomBytes(16).toString('hex');
    const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name));
    webview.onDidReceiveMessage((m: FromMap) => m.type === 'ready' ? this.draw() : this.handle(m));
    webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${uri('map.css')}"></head><body>
<script nonce="${nonce}" src="${uri('map.js')}"></script></body></html>`;
  }

  show(change: Change, places: Place[]) {
    this.shown = { change, places };
    this.keys = undefined;
    void this.draw();
  }

  /** Fades all diffs but these, or none. */
  dim(keys?: string[]) {
    this.keys = keys;
    void this.panel?.webview.postMessage({ type: 'dim', keys });
  }

  mark(current: string, done: string[]) {
    this.marked = { current, done };
    void this.panel?.webview.postMessage({ type: 'mark', ...this.marked });
  }

  private async draw() {
    if (!this.panel || !this.shown) return;
    const { change, places } = this.shown;
    const boxes = await Promise.all(places.map(async (place) => {
      const parts = this.review.parts.filter((p) => p.path === place.path);
      const [old, now] = await Promise.all([this.diffs.lines('old', place.path), this.diffs.lines('new', place.path)]);
      const rows = place.parts[0].what ? [] : rowsOf(place, parts, old, now, 1);
      return { ...summary(place), rows: rows.slice(0, MOST_ROWS), more: Math.max(0, rows.length - MOST_ROWS) };
    }));
    if (this.shown.change !== change) return; // another one was selected meanwhile
    void this.panel?.webview.postMessage({ type: 'map', title: change.title, boxes, keys: this.keys, ...this.marked });
  }

  dispose() { this.panel?.dispose(); }
}
