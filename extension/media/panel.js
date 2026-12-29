// Draws the panel. What Claude and the code say is always added as text, never as HTML.
{
  const vscode = acquireVsCodeApi();
  const main = document.getElementById('main');
  const answers = new Map(); // by symbol
  let current;

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  };
  const send = (message) => () => vscode.postMessage(message);
  const coverage = { full: 'Tested', partial: 'Partly tested', none: 'No test', unconfirmed: 'Test not found' };
  const title = (s) => s[0].toUpperCase() + s.slice(1);

  const card = (c, index) => {
    const gap = c.coverage !== 'full' && c.change !== 'removed';
    const box = el('section', { className: 'card' });
    box.append(
      el('button', { className: 'head', onclick: () => {
        document.querySelectorAll('.card').forEach((n) => n.classList.toggle('on', n === box));
        vscode.postMessage({ type: 'condition', index });
      } },
        el('span', { className: 'row' },
          el('span', {}, `${title(c.kind)}${c.method ? ` of ${c.method}` : ''}, `, el('span', { className: c.change === 'unchanged' ? 'dim' : 'changed' }, c.change)),
          el('span', { className: gap ? 'gap' : 'ok' }, c.change === 'removed' ? '' : coverage[c.coverage])),
        el('span', { className: 'text' }, c.text)),
      c.before ? el('p', { className: 'dim' }, `Before: ${c.before}`) : '',
      c.on_violation ? el('p', { className: 'dim' }, `Otherwise: ${c.on_violation}`) : '',
      c.line ? '' : el('p', { className: 'gap' }, 'The line that Claude cited for this was not found in the code.'),
      ...c.tests.map((t, test) => el('button', { className: 'test', disabled: !t.line, onclick: send({ type: 'test', index, test }) },
        el('code', {}, t.name), el('span', { className: 'dim' }, t.found ? t.path : `${t.path}, not confirmed`))),
      gap && c.missing ? el('p', { className: 'gap' }, c.missing) : '',
      gap ? el('button', { className: 'secondary', onclick: send({ type: 'note', index }) }, 'Draft a note asking for a test') : '');
    return box;
  };

  const drawAnswers = () => {
    const list = document.getElementById('answers');
    if (list) list.replaceChildren(...[...(answers.get(current) ?? new Map()).values()].map((a) => el('div', { className: 'answer' },
      el('p', { className: 'question' }, a.question),
      el('p', { className: a.state === 'failed' ? 'gap' : a.state === 'waiting' ? 'dim' : '' }, a.state === 'waiting' ? 'Claude is reading the code...' : a.text))));
  };

  const draw = ({ symbol: s, name, first, rest }) => {
    current = s.id;
    const input = el('textarea', { id: 'question', rows: 2, placeholder: 'Why is this needed?' });
    const ask = () => {
      const question = input.value.trim();
      if (question) { vscode.postMessage({ type: 'ask', question }); input.value = ''; }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
    main.replaceChildren(
      el('h1', {}, name),
      el('p', {}, s.answered ? s.summary : 'Claude gave no answer for this one. Review it from the diff.'),
      s.old_signature ? el('div', { className: 'signature' },
        el('p', { className: 'dim' }, 'Signature before and after'), el('code', {}, s.old_signature), el('code', {}, s.signature)) : '',
      s.internal ? el('p', { className: 'dim' }, 'This is internal code, so it has no conditions of its own. What it changes for callers is listed with the public code.') : '',
      ...first.map((i) => card(s.conditions[i], i)),
      rest.length ? el('details', {}, el('summary', {}, `${rest.length} unchanged and tested`), ...rest.map((i) => card(s.conditions[i], i))) : '',
      s.hard_parts.length ? el('h2', {}, 'Hard to follow') : '',
      ...s.hard_parts.map((h) => el('button', { className: 'test', onclick: send({ type: 'line', line: h.line }) },
        el('span', { className: 'dim' }, `Line ${h.line}`), el('span', {}, h.explanation))),
      el('h2', {}, 'Ask Claude'),
      el('label', { htmlFor: 'question', className: 'dim' }, 'A question about this code'),
      input, el('button', { className: 'primary', onclick: ask }, 'Ask'),
      el('div', { id: 'answers' }));
    drawAnswers();
    scrollTo(0, 0);
  };

  addEventListener('message', ({ data }) => {
    if (data.type === 'symbol') draw(data);
    else if (data.type === 'answer') {
      const [symbol] = data.id.split('/');
      if (!answers.has(symbol)) answers.set(symbol, new Map());
      answers.get(symbol).set(data.id, data);
      drawAnswers();
      if (symbol === current) document.querySelector('#answers > :last-child')?.scrollIntoView({ block: 'nearest' });
    }
  });
  vscode.postMessage({ type: 'ready' });
}
