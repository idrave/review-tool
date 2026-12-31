// Draws the panel. What Claude and the code say is always added as text, never as HTML.
{
  const vscode = acquireVsCodeApi();
  const main = document.getElementById('main');
  const answers = new Map(); // by change
  let current;

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  };
  // Claude marks code and bold text in its answers. The rest stays as it is.
  const rich = (text) => text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).filter(Boolean).map((t) =>
    /^`.+`$/.test(t) ? el('code', {}, t.slice(1, -1)) : /^\*\*.+\*\*$/.test(t) ? el('strong', {}, t.slice(2, -2)) : t);
  const send = (message) => () => vscode.postMessage(message);
  const coverage = { full: 'Tested', partial: 'Partly tested', none: 'No test', unconfirmed: 'Test not found' };
  const title = (s) => s[0].toUpperCase() + s.slice(1);

  const testLevel = { unit: 'Unit test', component: 'Component test', integration: 'Integration test', unconfirmed: 'Not confirmed that it goes through the interface' };
  let unitOnly = []; // for each condition, whether no test checks it as a client

  // The diffs in reading order, all of them or those that one condition rests on.
  let places = [], read = [], marked = { current: '', done: [] }, lists = 0;
  const size = (p) => el('span', { className: 'size' }, p.added ? el('span', { className: 'added' }, `+${p.added}`) : '', p.removed ? el('span', { className: 'removed' }, `−${p.removed}`) : '');
  const diffList = (keys) => {
    const id = `l${++lists}`;
    const shown = places.filter((p) => !keys || keys.includes(p.key));
    const depth = new Map();
    return el('div', { className: 'diffs' }, ...shown.map((p, i) => {
      const under = depth.has(p.parent);
      depth.set(p.key, under ? depth.get(p.parent) + 1 : 0);
      const box = el('input', { type: 'checkbox', id: `${id}-${i}`, title: 'Reviewed', ariaLabel: `Reviewed: ${p.name}`,
        onchange: (e) => vscode.postMessage({ type: 'tick', key: p.key, on: e.target.checked }) });
      const row = el('div', { className: `diff${under ? ' under' : ''}` }, box,
        el('button', { onclick: send({ type: 'place', key: p.key }), title: [p.path, ...p.notes].join('\n') },
          under && p.link ? el('span', { className: 'dim' }, p.link) : '',
          el('code', {}, p.name),
          el('span', { className: 'row dim' }, el('span', {}, p.what ? `${p.at}, ${p.what}` : p.at), size(p))));
      row.dataset.key = p.key;
      row.style.setProperty('--depth', depth.get(p.key));
      return row;
    }));
  };
  const drawMarks = () => document.querySelectorAll('.diff').forEach((row) => {
    row.classList.toggle('now', row.dataset.key === marked.current);
    row.firstChild.checked = marked.done.includes(row.dataset.key);
  });
  /** Brings the open diff into view, in the first list that shows it. */
  const follow = () => [...document.querySelectorAll('.diff.now')].find((row) => row.offsetParent)?.scrollIntoView({ block: 'nearest' });

  let problems = [];
  const bugs = (condition) => problems.map((p, index) => p.condition === condition && el('div', { className: 'bug' },
    el('button', { className: 'test', disabled: !p.line, onclick: send({ type: 'line', path: p.path, side: 'new', line: p.line }) },
      el('span', { className: 'error' }, 'Possible bug'),
      el('span', {}, p.effect),
      el('span', { className: 'dim' }, p.trigger),
      el('span', { className: 'dim' }, p.line ? `${p.path.split('/').pop()}, line ${p.line}` : `${p.path}. The line that Claude cited was not found, or is there more than once.`)),
    el('button', { className: 'secondary', onclick: send({ type: 'problem', index }) }, 'Draft a note about this bug'))).filter(Boolean);

  const mark = { full: '✓', partial: '~', none: '✗', unconfirmed: '?' };
  // The extension knows a test by its place in the condition's own list.
  const testOf = (c, index, t) => el('button', {
    className: 'test', disabled: !t.line,
    onclick: send({ type: 'test', index, test: c.tests.findIndex((o) => o.path === t.path && o.name === t.name) }),
  },
  el('code', {}, t.name),
  c.level === 'process' && testLevel[t.level] ? el('span', {}, testLevel[t.level]) : '',
  el('span', { className: 'dim' }, t.found ? t.path : `${t.path}, not confirmed`));

  const card = (c, index) => {
    const gap = c.coverage !== 'full' && c.change !== 'removed';
    const box = el('section', { className: 'card' });
    box.dataset.index = index;
    box.append(
      el('button', { className: 'head', onclick: () => {
        document.querySelectorAll('.card').forEach((n) => n.classList.toggle('on', n === box));
        vscode.postMessage({ type: 'condition', index });
      } },
        el('span', { className: 'row' },
          el('span', {}, `${title(c.kind)} of ${c.owner.split('::').slice(-2).join('::')}, `, el('span', { className: 'changed' }, c.change)),
          el('span', { className: gap ? 'gap' : 'ok' }, c.change === 'removed' ? '' : coverage[c.coverage])),
        el('span', { className: 'text' }, c.text)),
      ...bugs(index),
      c.before ? el('p', { className: 'dim' }, `Before: ${c.before}`) : '',
      c.on_violation ? el('p', { className: 'dim' }, `Otherwise: ${c.on_violation}`) : '',
      c.clients ? el('p', { className: 'dim' }, `Existing clients: ${c.clients}`) : '',
      c.line ? '' : el('p', { className: 'gap' }, 'The line that Claude cited for this was not found in the code.'),
      ...(c.cases ?? []).map((k) => el('div', { className: `case ${k.checked === 'full' ? 'covered' : 'open'}` },
        el('span', { className: k.checked === 'full' ? 'ok' : 'gap' }, mark[k.checked]),
        el('div', {}, el('span', {}, k.text),
          k.checked === 'full' ? '' : el('span', { className: 'gap' }, k.weak && k.checked === 'partial' ? `Weakly tested: ${k.weak}` : k.checked === 'unconfirmed' ? 'The cited test was not found' : 'No test'),
          ...k.tests.map((t) => testOf(c, index, t))))),
      ...(c.cases?.length ? [] : c.tests).map((t) => testOf(c, index, t)),
      unitOnly[index] ? el('p', { className: 'gap' }, 'Only unit tests check this. No test found goes through the interface as a client does.') : '',
      gap && c.missing && !c.cases?.length ? el('p', { className: 'gap' }, c.missing) : '',
      read[index] ? el('div', { className: 'reading' }, el('span', { className: 'dim' }, 'Diffs to read for this'), diffList(read[index])) : '',
      c.change === 'removed' ? '' : el('button', { className: 'secondary doubt', onclick: send({ type: 'doubt', index }) }, 'When does this not hold?'),
      el('div', { className: 'answers', id: `answers-${index}` }),
      gap || unitOnly[index] ? el('button', { className: 'secondary', onclick: send({ type: 'note', index }) }, 'Draft a note asking for a test') : '');
    return box;
  };

  const row = (i) => (e) => el('button', { className: 'test', onclick: send({ type: 'line', path: i.path, side: e.side, line: e.line }) },
      el('span', { className: 'row' }, el('code', {}, e.name), el('span', { className: 'changed' }, `${e.kind} ${e.change}`)),
      e.before && e.after ? el('code', { className: 'dim' }, `Before: ${e.before}`) : '',
      e.after || e.before ? el('code', { className: 'dim' }, e.after || e.before) : '',
      e.risk ? el('span', { className: 'gap' }, e.risk) : '');
  // New types say little without the calls that use them, so many of them are folded.
  const changed = (i) => {
    const types = i.elements.filter((e) => ['message', 'enum'].includes(e.kind) && e.change === 'added');
    const fold = types.length > 3;
    return [
      ...i.elements.filter((e) => !fold || !types.includes(e)).map(row(i)),
      fold ? el('details', {}, el('summary', {}, `${types.length} new message and enum types`), ...types.map(row(i))) : '',
      i.effect ? el('p', { className: 'gap' }, i.effect) : ''];
  };

  const cards = (all, wanted) => all.map((c, i) => wanted(c) && card(c, i)).filter(Boolean);
  const summaryOf = (list) => {
    const gaps = list.filter((c) => c.coverage !== 'full' && c.change !== 'removed').length;
    return `${list.length} more that ${list.length === 1 ? 'follows' : 'follow'} from this${gaps ? `, ${gaps} to test` : ''}`;
  };

  const drawAnswers = () => {
    const all = [...(answers.get(current) ?? new Map()).values()];
    // The answer about a condition is under it. Asking again replaces it.
    const last = new Map(all.filter((a) => a.condition !== undefined).map((a) => [a.condition, a]));
    document.querySelectorAll('.card').forEach((box) => {
      const a = last.get(Number(box.dataset.index));
      box.querySelector('.doubt')?.toggleAttribute('disabled', a?.state === 'waiting');
      box.querySelector('.answers').replaceChildren(...(a ? [el('p', { className: a.state === 'failed' ? 'gap' : a.state === 'waiting' ? 'dim' : '' },
        ...(a.state === 'waiting' ? ['Claude is looking for cases...'] : rich(a.text)))] : []));
    });
    const list = document.getElementById('answers');
    if (list) list.replaceChildren(...all.filter((a) => a.condition === undefined).map((a) => el('div', { className: 'answer' },
      el('p', { className: 'question' }, a.question),
      el('p', { className: a.state === 'failed' ? 'gap' : a.state === 'waiting' ? 'dim' : '' }, ...(a.state === 'waiting' ? ['Claude is reading the code...'] : rich(a.text))))));
  };

  const draw = ({ change: c, interfaces, unitOnly: only, ...rest }) => {
    current = c.id;
    ({ places, read } = rest);
    marked = { current: rest.current, done: rest.done };
    unitOnly = only;
    problems = c.problems ?? [];
    // What has no test, or a possible bug, stays in view.
    const folded = (k) => k.follows && !problems.some((p) => c.conditions[p.condition] === k) && !unitOnly[c.conditions.indexOf(k)] && (k.coverage === 'full' || k.coverage === 'partial');
    const follow = c.conditions.filter(folded);
    const input = el('textarea', { id: 'question', rows: 2, placeholder: 'Why is this needed?' });
    const ask = () => {
      const question = input.value.trim();
      if (question) { vscode.postMessage({ type: 'ask', question }); input.value = ''; }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
    main.replaceChildren(
      el('h1', {}, c.title),
      el('p', {}, c.summary),
      c.conditions.length || interfaces.length || c.id.startsWith('rest-') ? '' : el('p', { className: 'dim' }, 'This is an internal change. What callers can rely on stays the same.'),
      c.untested ? el('p', { className: 'gap' }, `No test would catch a break in this: ${c.untested}`) : '',
      ...bugs(null),
      ...cards(c.conditions, (k) => !folded(k)),
      follow.length ? el('details', {}, el('summary', {}, summaryOf(follow)), ...cards(c.conditions, folded)) : '',
      interfaces.length ? el('h2', {}, 'Interface definitions') : '',
      ...interfaces.flatMap(changed),
      el('div', { className: 'row' }, el('h2', {}, places.some((p) => p.parent) ? 'Diffs, in reading order' : 'Diffs'), el('span', { className: 'actions' },
        el('button', { className: 'secondary', onclick: send({ type: 'step', by: -1 }) }, 'Previous'),
        el('button', { className: 'secondary', onclick: send({ type: 'step', by: 1 }) }, 'Next'),
        el('button', { className: 'secondary', onclick: send({ type: 'map' }) }, 'Map'))),
      diffList(),
      c.hard_parts.length ? el('h2', {}, 'Hard to follow') : '',
      ...c.hard_parts.map((h) => el('button', { className: 'test', onclick: send({ type: 'line', path: h.path, side: 'new', line: h.line }) },
        el('span', { className: 'dim' }, `Line ${h.line}`), el('span', {}, h.explanation))),
      el('h2', {}, 'Ask Claude'),
      el('label', { htmlFor: 'question', className: 'dim' }, 'A question about this change'),
      input, el('button', { className: 'primary', onclick: ask }, 'Ask'),
      el('div', { id: 'answers' }));
    drawAnswers();
    drawMarks();
    scrollTo(0, 0);
  };

  addEventListener('message', ({ data }) => {
    if (data.type === 'change') draw(data);
    else if (data.type === 'mark') {
      const moved = data.current !== marked.current;
      marked = data;
      drawMarks();
      if (moved) follow();
    }
    else if (data.type === 'answer') {
      const [change] = data.id.split('/');
      if (!answers.has(change)) answers.set(change, new Map());
      answers.get(change).set(data.id, data);
      drawAnswers();
      if (change === current && data.condition === undefined) document.querySelector('#answers > :last-child')?.scrollIntoView({ block: 'nearest' });
    }
  });
  vscode.postMessage({ type: 'ready' });
}
