// Draws the map. What Claude and the code say is always added as text, never as HTML.
{
  const vscode = acquireVsCodeApi();
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
  };
  const svg = (tag, attributes, ...children) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  let boxes = [], keys, marked = { current: '', done: [] }, scale = 0;
  const nodes = new Map(); // by key

  const title = el('span');
  const all = el('button', { hidden: true, onclick: () => { keys = undefined; fade(); } }, 'Show all');
  const zoom = (by) => () => { scale = Math.min(1.6, Math.max(0.2, scale * by)); place(); };
  const map = el('div', { id: 'map' });
  const size = el('div', { id: 'size' }, map);
  const view = el('div', { id: 'view' }, size);
  const fit = () => { scale = Math.min(1, view.clientWidth / map.offsetWidth, view.clientHeight / map.offsetHeight); place(); };
  document.body.append(
    el('div', { id: 'bar' }, title, all,
      el('button', { ariaLabel: 'Zoom out', onclick: zoom(1 / 1.2) }, '−'), el('button', { ariaLabel: 'Zoom in', onclick: zoom(1.2) }, '+'),
      el('button', { onclick: fit }, 'Fit')),
    view);

  const boxOf = (box) => {
    const tick = el('input', { type: 'checkbox', title: 'Reviewed', ariaLabel: `Reviewed: ${box.name}`,
      onchange: (e) => vscode.postMessage({ type: 'tick', key: box.key, on: e.target.checked }) });
    const node = el('div', { className: 'box' },
      el('div', { className: 'head' }, tick,
        el('button', { title: [box.path, ...box.notes].join('\n'), onclick: () => vscode.postMessage({ type: 'place', key: box.key }) },
          el('code', {}, box.name), el('span', { className: 'dim' }, box.what ? `${box.at}, ${box.what}` : box.at)),
        el('span', { className: 'size' }, box.added ? el('span', { className: 'added' }, `+${box.added}`) : '', box.removed ? el('span', { className: 'removed' }, `−${box.removed}`) : '')));
    nodes.set(box.key, { node, tick });
    return node;
  };
  const treeOf = (box) => {
    const next = boxes.filter((b) => b.parent === box.key);
    return el('div', { className: 'tree' }, boxOf(box), next.length ? el('div', { className: 'next' }, ...next.map(treeOf)) : '');
  };

  /** Applies the scale, and draws the arrows for where the boxes are now. */
  const place = () => {
    if (!boxes.length) return;
    map.style.transform = `scale(${scale})`;
    Object.assign(size.style, { width: `${map.offsetWidth * scale}px`, height: `${map.offsetHeight * scale}px` });
    map.querySelectorAll('svg, .link').forEach((n) => n.remove());
    const origin = map.getBoundingClientRect();
    const spot = (key) => {
      const r = nodes.get(key).node.getBoundingClientRect();
      return { left: (r.left - origin.left) / scale, right: (r.right - origin.left) / scale, y: (r.top - origin.top) / scale + 20 };
    };
    const lines = svg('svg', { width: 1, height: 1, 'aria-hidden': 'true' }, svg('defs', {},
      svg('marker', { id: 'tip', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 8, markerHeight: 8, orient: 'auto' },
        svg('path', { d: 'M0 0L8 4L0 8z', fill: 'currentColor' }))));
    for (const box of boxes.filter((b) => b.parent)) {
      const from = spot(box.parent), to = spot(box.key), x = from.right + 14;
      const off = keys && !(keys.includes(box.key) && keys.includes(box.parent)) ? ' faded' : '';
      lines.append(svg('path', { class: `arrow${off}`, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'marker-end': 'url(#tip)',
        d: `M${from.right} ${from.y}H${x}${to.y > from.y + 1 ? `V${to.y - 8}Q${x} ${to.y} ${x + 8} ${to.y}` : ''}H${to.left - 1}` }));
      if (box.link) {
        const label = el('span', { className: `link${off}` }, box.link);
        Object.assign(label.style, { left: `${(x + to.left) / 2}px`, top: `${to.y}px` });
        map.append(label);
      }
    }
    map.prepend(lines);
  };
  const fade = () => {
    for (const [key, { node }] of nodes) node.classList.toggle('faded', !!keys && !keys.includes(key));
    all.hidden = !keys;
    place();
  };
  const mark = (reveal) => {
    for (const [key, { node, tick }] of nodes) {
      node.classList.toggle('now', key === marked.current);
      node.classList.toggle('done', marked.done.includes(key));
      tick.checked = marked.done.includes(key);
    }
    if (reveal) nodes.get(marked.current)?.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  addEventListener('message', ({ data }) => {
    if (data.type === 'map') {
      ({ boxes, keys } = data);
      title.textContent = data.title;
      nodes.clear();
      map.replaceChildren(...boxes.filter((b) => !b.parent).map(treeOf));
      scale = Math.min(1, Math.max(0.7, view.clientWidth / map.offsetWidth));
      marked = data;
      fade();
      mark(true);
    } else if (data.type === 'dim') {
      keys = data.keys;
      fade();
      nodes.get(marked.current)?.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else if (data.type === 'mark') {
      const moved = data.current !== marked.current;
      marked = data;
      mark(moved);
    }
  });
  // Keys for when the map has the keyboard. h and l follow the arrows, j and k stay in a column.
  const go = (find) => () => {
    const at = boxes.findIndex((b) => b.key === marked.current);
    const next = at < 0 ? boxes[0] : find(boxes[at], at);
    if (next) vscode.postMessage({ type: 'move', key: next.key });
  };
  const leave = () => vscode.postMessage({ type: 'leave' });
  const keysOf = {
    h: go((box) => boxes.find((b) => b.key === box.parent)),
    l: go((box) => boxes.find((b) => b.parent === box.key)),
    j: go((box, at) => boxes.slice(at + 1).find((b) => b.depth === box.depth)),
    k: go((box, at) => boxes.slice(0, at).findLast((b) => b.depth === box.depth)),
    g: go(() => boxes[0]), G: go(() => boxes[boxes.length - 1]),
    x: () => { if (nodes.has(marked.current)) vscode.postMessage({ type: 'tick', key: marked.current, on: !marked.done.includes(marked.current) }); },
    '+': zoom(1.2), '-': zoom(1 / 1.2), 0: fit, a: () => all.click(), Enter: leave, Escape: leave,
  };
  Object.assign(keysOf, { ArrowLeft: keysOf.h, ArrowRight: keysOf.l, ArrowDown: keysOf.j, ArrowUp: keysOf.k, '=': keysOf['+'], o: leave });
  let chord = false;
  addEventListener('keydown', (e) => {
    // With the Vim extension, this starts a shortcut of two keys, and the second one is not for here.
    if (e.key !== 'Control') { const second = chord; chord = e.ctrlKey && e.key === 'w'; if (second) return; }
    // As in Vim, half a page down or up.
    if (e.ctrlKey && !e.shiftKey && !e.altKey && (e.key === 'd' || e.key === 'u')) {
      e.preventDefault();
      view.scrollBy(0, (e.key === 'd' ? 1 : -1) * view.clientHeight / 2);
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey || (e.key === 'Enter' && e.target.closest('button, input'))) return;
    const run = keysOf[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  });
  const focus = () => vscode.postMessage({ type: 'focus', on: document.body.classList.toggle('active', document.hasFocus()) });
  addEventListener('focus', focus);
  addEventListener('blur', focus);
  addEventListener('resize', place);
  vscode.postMessage({ type: 'ready' });
}
