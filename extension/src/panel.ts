import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { Change, Interface, itemsOf, onlyUnitTested, Place, placesFor, shortName, sizeOf, startOf } from './model';

export type FromPanel =
  | { type: 'ready' }
  | { type: 'item'; item?: number } // none closes the open one
  | { type: 'next'; by: 1 | -1 }
  | { type: 'toggle' } // closes the open item, or opens it again
  | { type: 'leave' }
  | { type: 'focus'; on: boolean }
  | { type: 'reviewed' }
  | { type: 'test'; index: number; test: number }
  | { type: 'place'; key: string }
  | { type: 'tick'; key: string; on: boolean }
  | { type: 'step'; by: 1 | -1 }
  | { type: 'map' }
  | { type: 'line'; path: string; side: 'new' | 'old'; line: number; peek?: boolean }
  | { type: 'note'; index: number }
  | { type: 'problem'; index: number }
  | { type: 'doubt'; index: number }
  | { type: 'ask'; question: string };

/** What a list of diffs or the map says about a place. */
export const summary = (p: Place) => ({
  key: p.key, parent: p.parent?.key, link: p.link, depth: p.depth, ...sizeOf(p),
  name: p.symbol ? shortName(p.symbol) : p.path.split('/').pop()!, notes: p.notes, what: p.parts[0].what,
  at: `${p.path.split('/').pop()}${p.parts[0].what ? '' : `:${startOf(p.parts[0]).line}`}`, path: p.path,
});

/** The conditions, code and tests of the selected change. */
export class Panel implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private shown?: { change: Change; places: Place[]; interfaces: Interface[] };
  private marked = { current: '', done: [] as string[], item: undefined as number | undefined };
  constructor(private readonly media: vscode.Uri, private readonly handle: (message: FromPanel) => unknown) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    const { webview } = view;
    webview.options = { enableScripts: true, localResourceRoots: [this.media] };
    const nonce = randomBytes(16).toString('hex');
    const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name));
    webview.onDidReceiveMessage((m: FromPanel) => m.type === 'ready' ? this.draw() : this.handle(m));
    view.onDidDispose(() => { this.view = undefined; void this.handle({ type: 'focus', on: false }); });
    webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${uri('panel.css')}"></head><body><main id="main"></main>
<script nonce="${nonce}" src="${uri('panel.js')}"></script></body></html>`;
  }

  show(change: Change, places: Place[], interfaces: Interface[]) { this.shown = { change, places, interfaces }; this.marked.item = undefined; this.draw(); }

  /** Gives the panel the keyboard. */
  focus() { this.view?.show(false); }

  /** Shows which diff is open, which are reviewed, and which item is selected. */
  mark(current: string, done: string[], item?: number) {
    this.marked = { current, done, item };
    void this.view?.webview.postMessage({ type: 'mark', ...this.marked });
  }

  answer(id: string, question: string, text: string, state: 'waiting' | 'done' | 'failed', condition?: number) {
    void this.view?.webview.postMessage({ type: 'answer', id, question, text, state, condition });
  }

  private draw() {
    if (!this.shown) return;
    const { change, places, interfaces } = this.shown;
    void this.view?.webview.postMessage({
      type: 'change', change, interfaces, items: itemsOf(change), unitOnly: change.conditions.map(onlyUnitTested),
      places: places.map(summary), read: change.conditions.map((c) => placesFor(places, c)), ...this.marked,
    });
  }
}
