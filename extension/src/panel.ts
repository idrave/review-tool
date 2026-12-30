import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { Change, Interface, onlyUnitTested, Place, shortName, startOf } from './model';

export type FromPanel =
  | { type: 'ready' }
  | { type: 'condition'; index: number }
  | { type: 'test'; index: number; test: number }
  | { type: 'line'; path: string; side: 'new' | 'old'; line: number }
  | { type: 'note'; index: number }
  | { type: 'problem'; index: number }
  | { type: 'doubt'; index: number }
  | { type: 'ask'; question: string };

/** The conditions, code and tests of the selected change. */
export class Panel implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private shown?: { change: Change; places: Place[]; interfaces: Interface[] };
  constructor(private readonly media: vscode.Uri, private readonly handle: (message: FromPanel) => unknown) {}

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    const { webview } = view;
    webview.options = { enableScripts: true, localResourceRoots: [this.media] };
    const nonce = randomBytes(16).toString('hex');
    const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name));
    webview.onDidReceiveMessage((m: FromPanel) => m.type === 'ready' ? this.draw() : this.handle(m));
    view.onDidDispose(() => { this.view = undefined; });
    webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${uri('panel.css')}"></head><body><main id="main"></main>
<script nonce="${nonce}" src="${uri('panel.js')}"></script></body></html>`;
  }

  show(change: Change, places: Place[], interfaces: Interface[]) { this.shown = { change, places, interfaces }; this.draw(); }

  answer(id: string, question: string, text: string, state: 'waiting' | 'done' | 'failed', condition?: number) {
    void this.view?.webview.postMessage({ type: 'answer', id, question, text, state, condition });
  }

  private draw() {
    if (!this.shown) return;
    const { change, places, interfaces } = this.shown;
    void this.view?.webview.postMessage({
      type: 'change', change, interfaces, unitOnly: change.conditions.map(onlyUnitTested),
      places: places.map((p) => ({ name: p.symbol ? shortName(p.symbol) : p.path, path: p.path, notes: p.notes, ...startOf(p.parts[0]) })),
    });
  }
}
