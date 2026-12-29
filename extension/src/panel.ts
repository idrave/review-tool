import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { arrange, ReviewSymbol, shortName } from './model';

export type FromPanel =
  | { type: 'ready' }
  | { type: 'condition'; index: number }
  | { type: 'test'; index: number; test: number }
  | { type: 'line'; line: number }
  | { type: 'note'; index: number }
  | { type: 'ask'; question: string };

/** The conditions of the selected function or class. */
export class Panel implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private symbol?: ReviewSymbol;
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

  show(symbol: ReviewSymbol) { this.symbol = symbol; this.draw(); }

  answer(id: string, question: string, text: string, state: 'waiting' | 'done' | 'failed') {
    void this.view?.webview.postMessage({ type: 'answer', id, question, text, state });
  }

  private draw() {
    if (!this.symbol) return;
    void this.view?.webview.postMessage({
      type: 'symbol', symbol: this.symbol, name: shortName(this.symbol.name), ...arrange(this.symbol.conditions),
    });
  }
}
