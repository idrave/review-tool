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
  let places = [], read = [], marked = { current: '', done: [], item: undefined }, lists = 0;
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

  let problems = [], conditions = [];
  const bug = (p, index) => el('div', { className: 'bug' },
    el('button', { className: 'test', disabled: !p.line, onclick: () => vscode.postMessage({ type: 'line', path: p.path, side: 'new', line: p.line, peek: stepping }) },
      el('span', { className: 'error' }, 'Possible bug'),
      el('span', {}, p.effect),
      el('span', { className: 'dim' }, p.trigger),
      el('span', { className: 'dim' }, p.line ? `${p.path.split('/').pop()}, line ${p.line}` : `${p.path}. The line that Claude cited was not found, or is there more than once.`)),
    el('button', { className: 'secondary note', title: 'n', onclick: send({ type: 'problem', index }) }, 'Draft a note about this bug'));
  const bugs = (condition) => problems.map((p, index) => p.condition === condition && bug(p, index)).filter(Boolean);

  const mark = { full: '✓', partial: '~', none: '✗', unconfirmed: '?' };
  // The extension knows a test by its place in the condition's own list.
  const testOf = (c, index, t) => el('button', {
    className: 'test', disabled: !t.line,
    onclick: send({ type: 'test', index, test: c.tests.findIndex((o) => o.path === t.path && o.name === t.name) }),
  },
  el('code', {}, t.name),
  c.level === 'process' && testLevel[t.level] ? el('span', {}, testLevel[t.level]) : '',
  el('span', { className: 'dim' }, t.found ? t.path : `${t.path}, not confirmed`));

  const svg = (d, title, className) => {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 16 16', class: `icon ${className}`, role: 'img', 'aria-label': title })) icon.setAttribute(name, value);
    const [path, label] = ['path', 'title'].map((tag) => document.createElementNS('http://www.w3.org/2000/svg', tag));
    path.setAttribute('d', d);
    label.textContent = title;
    icon.append(label, path);
    if (d === icons.partial) {
      const half = path.cloneNode();
      half.setAttribute('d', 'M8 2.5a5.5 5.5 0 0 0 0 11z');
      half.setAttribute('fill', 'currentColor');
      icon.append(half);
    }
    return icon;
  };
  const icons = {
    bug: 'M5.5 5.5a2.5 2.5 0 0 1 5 0M4.5 6h7v4a3.5 3.5 0 0 1-7 0zM8 6v7.5M4.5 8.5h-3M14.5 8.5h-3M4.7 6.5L2.5 4.5M11.3 6.5l2.2-2M4.8 11.5l-2.3 2M11.2 11.5l2.3 2',
    full: 'M3 8.5l3.5 3.5L13 4.5',
    partial: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11',
    none: 'M4 4l8 8M12 4l-8 8',
    unconfirmed: 'M5.5 6a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.8-1.1 1.8M8 12.4v.6',
    removed: 'M3.5 8h9',
  };
  const short = { precondition: 'pre', postcondition: 'post', invariant: 'inv', guarantee: 'gives' };

  /** A line with a title and icons. Its details show while it is selected. */
  const card = (at, { tag, text, icon, owner }, ...details) => {
    const box = el('section', { className: 'card' },
      el('button', { className: 'head', ariaExpanded: 'false', onclick: () => vscode.postMessage({ type: 'item', item: marked.item === at ? undefined : at }) },
        tag ? el('span', { className: 'tag', title: tag }, short[tag] ?? tag) : '', el('span', { className: 'text' }, text), el('span', { className: 'icons' }, ...icon)),
      el('div', { className: 'body' }, ...details));
    box.dataset.item = at;
    if (owner) box.dataset.owner = owner;
    return box;
  };

  const conditionCard = (c, index, at) => {
    const gap = c.coverage !== 'full' && c.change !== 'removed';
    const own = problems.filter((p) => p.condition === index).length;
    const state = c.change === 'removed' ? 'removed' : c.coverage;
    const box = card(at, {
      tag: c.kind, text: c.text, owner: c.owner,
      icon: [own ? svg(icons.bug, own > 1 ? `${own} possible bugs` : 'Possible bug', 'error') : '',
        svg(icons[state], state === 'removed' ? 'Removed' : unitOnly[index] ? 'Only unit tested' : coverage[c.coverage], state === 'removed' ? 'dim' : gap || unitOnly[index] ? 'gap' : 'ok')],
    },
    el('span', { className: 'row' },
      el('span', {}, `${title(c.kind)}, `, el('span', { className: 'changed' }, c.change)),
      el('span', { className: gap ? 'gap' : 'ok' }, c.change === 'removed' ? '' : coverage[c.coverage])),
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
    c.change === 'removed' ? '' : el('button', { className: 'secondary doubt', title: 'd', onclick: send({ type: 'doubt', index }) }, 'When does this not hold?'),
    el('div', { className: 'answers', id: `answers-${index}` }),
    gap || unitOnly[index] ? el('button', { className: 'secondary note', title: 'n', onclick: send({ type: 'note', index }) }, 'Draft a note asking for a test') : '');
    box.dataset.index = index;
    return box;
  };
  const cardOf = ({ kind, index }, at) => kind === 'condition' ? conditionCard(conditions[index], index, at)
    : card(at, { text: problems[index].effect, icon: [svg(icons.bug, 'Possible bug', 'error')] }, bug(problems[index], index));
  /** The cards, with a heading above those that are about the same function or service. */
  const cardsOf = (all, wanted) => {
    let owner = '';
    return all.flatMap((item, at) => {
      if (!wanted(item)) return [];
      const box = cardOf(item, at);
      const heading = box.dataset.owner && box.dataset.owner !== owner && el('h2', { className: 'owner', title: box.dataset.owner }, box.dataset.owner.split('::').slice(-2).join('::'));
      owner = box.dataset.owner ?? '';
      return heading ? [heading, box] : [box];
    });
  };
  /** Opens the selected item, and closes the others. */
  const drawItem = (moved) => document.querySelectorAll('.card').forEach((box) => {
    const on = Number(box.dataset.item) === marked.item;
    // A closed one stays marked, as j and k go on from it.
    if (moved) box.classList.toggle('closed', marked.item === undefined && box.classList.contains('on'));
    box.classList.toggle('on', on);
    box.querySelector('.head').ariaExpanded = String(on);
    if (moved) box.querySelectorAll('.here').forEach((n) => n.classList.remove('here'));
    if (!on || !moved) return;
    const folded = box.closest('details');
    if (folded) folded.open = true;
    box.scrollIntoView({ block: box.offsetHeight > innerHeight ? 'start' : 'nearest' });
  });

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

  const summaryOf = (list) => {
    const gaps = list.filter((c) => c.coverage !== 'full' && c.change !== 'removed').length;
    return `${list.length} more that ${list.length === 1 ? 'follows' : 'follow'} from this${gaps ? `, ${gaps} to test` : ''}`;
  };

  const drawAnswers = () => {
    const all = [...(answers.get(current) ?? new Map()).values()];
    // The answer about a condition is under it. Asking again replaces it.
    const last = new Map(all.filter((a) => a.condition !== undefined).map((a) => [a.condition, a]));
    document.querySelectorAll('.card[data-index]').forEach((box) => {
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

  const draw = ({ change: c, interfaces, items, unitOnly: only, ...rest }) => {
    current = c.id;
    ({ places, read } = rest);
    marked = { current: rest.current, done: rest.done, item: rest.item };
    unitOnly = only;
    problems = c.problems ?? [];
    conditions = c.conditions;
    const follow = items.filter((i) => i.folded).map((i) => conditions[i.index]);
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
      el('div', { className: 'items' }, ...cardsOf(items, (i) => !i.folded),
        follow.length ? el('details', {}, el('summary', {}, summaryOf(follow)), ...cardsOf(items, (i) => i.folded)) : ''),
      interfaces.length ? el('details', {}, el('summary', {}, el('h2', {}, `Interface definitions (${interfaces.reduce((n, i) => n + i.elements.length, 0)})`)), ...interfaces.flatMap(changed)) : '',
      el('details', {}, el('summary', {}, el('h2', {}, `Diffs${places.some((p) => p.parent) ? ', in reading order' : ''} (${places.length})`)), diffList()),
      el('span', { className: 'actions' },
        el('button', { className: 'secondary', title: 'Previous diff (Alt+K)', onclick: send({ type: 'step', by: -1 }) }, 'Previous'),
        el('button', { className: 'secondary', title: 'Next diff (Alt+J)', onclick: send({ type: 'step', by: 1 }) }, 'Next'),
        el('button', { className: 'secondary', title: 'Go to the map (Alt+M)', onclick: send({ type: 'map' }) }, 'Map')),
      el('h2', {}, 'Ask Claude'),
      el('label', { htmlFor: 'question', className: 'dim' }, 'A question about this change'),
      input, el('button', { className: 'primary', onclick: ask }, 'Ask'),
      el('div', { id: 'answers' }));
    drawAnswers();
    drawMarks();
    scrollTo(0, 0);
    drawItem(true);
  };

  addEventListener('message', ({ data }) => {
    if (data.type === 'change') draw(data);
    else if (data.type === 'mark') {
      const moved = data.current !== marked.current, opened = data.item !== marked.item;
      marked = data;
      drawMarks();
      drawItem(opened);
      // What was just opened from a card stays in view.
      if (moved && !opened && !(document.hasFocus() && document.querySelector('.here'))) follow();
    }
    else if (data.type === 'answer') {
      const [change] = data.id.split('/');
      if (!answers.has(change)) answers.set(change, new Map());
      answers.get(change).set(data.id, data);
      drawAnswers();
      if (change === current && data.condition === undefined) document.querySelector('#answers > :last-child')?.scrollIntoView({ block: 'nearest' });
    }
  });
  // Keys for when the panel has the keyboard. Those with Alt are VS Code's, and work everywhere.
  let stepping = false; // the diff then shows the line, but the keyboard stays here
  /** Opens the next bug or test of the selected item, after the one that was opened last. */
  const next = (selector) => () => {
    const all = [...document.querySelectorAll(`.card.on ${selector}:enabled`)];
    const button = all[(all.findIndex((n) => n.classList.contains('here')) + 1) % all.length];
    if (!button) return;
    button.focus({ focusVisible: true });
    stepping = true;
    button.click();
    stepping = false;
  };
  addEventListener('click', (e) => {
    const button = e.target.closest('.card .test');
    if (button) document.querySelectorAll('.card .test').forEach((n) => n.classList.toggle('here', n === button));
  });
  const press = (selector) => document.querySelector(`.card.on ${selector}:enabled`)?.click();
  const keys = {
    j: () => vscode.postMessage({ type: 'next', by: 1 }), k: () => vscode.postMessage({ type: 'next', by: -1 }),
    Enter: send({ type: 'leave' }), Escape: send({ type: 'leave' }), x: send({ type: 'reviewed' }),
    c: send({ type: 'toggle' }), b: next('.bug > .test'), t: next(':not(.bug) > .test'),
    n: () => press(document.querySelector('.bug:has(.here), .bug:focus-within') ? '.bug:is(:has(.here), :focus-within) > .note' : '.note'), d: () => press('.doubt'), i: () => document.getElementById('question')?.focus(),
  };
  Object.assign(keys, { ArrowDown: keys.j, ArrowUp: keys.k, o: keys.Enter });
  let chord = false;
  addEventListener('keydown', (e) => {
    // With the Vim extension, this starts a shortcut of two keys, and the second one is not for here.
    if (e.key !== 'Control') { const second = chord; chord = e.ctrlKey && e.key === 'w'; if (second) return; }
    if (e.target.matches('textarea')) { if (e.key === 'Escape' && !e.isComposing) e.target.blur(); return; }
    // As in Vim, half a page down or up.
    if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'd' || e.key === 'u')) {
      e.preventDefault();
      window.scrollBy(0, (e.key === 'd' ? 1 : -1) * innerHeight / 2);
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    // Enter does what a focused button says, unless that is to close the selected item.
    if (e.key === 'Enter' && e.target.closest('button, summary, input') && !e.target.closest('.card.on > .head')) return;
    const run = keys[e.key];
    if (!run) return;
    e.preventDefault();
    if (e.key !== 'n') document.activeElement?.blur();
    run();
  });
  const focus = () => vscode.postMessage({ type: 'focus', on: document.body.classList.toggle('active', document.hasFocus()) });
  addEventListener('focus', focus);
  addEventListener('blur', focus);
  vscode.postMessage({ type: 'ready' });
}
