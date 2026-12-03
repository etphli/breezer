import { commonsFileURL, commonsImageURL, publicSearchQuery } from './assistant-search.js';

// Replies supply data. Breezer owns the elements, styles, and allowed requests.
const svgNamespace = 'http://www.w3.org/2000/svg';
const text = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit;
const range = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const list = (value, min, max) => Array.isArray(value) && value.length >= min && value.length <= max;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function svg(tag, attributes) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function disclosure(label, content) {
  const details = element('details');
  details.append(element('summary', label), content);
  return details;
}

function diagramRows(nodes, edges) {
  const remaining = new Set(nodes.map(node => node.id));
  const parents = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) parents.get(edge.to).push(edge.from);
  const rows = [];
  while (remaining.size) {
    const ready = [...remaining].filter(id => parents.get(id).every(parent => !remaining.has(parent)));
    // Give a cycle a starting row. The return edge still appears in the diagram.
    if (!ready.length) ready.push(remaining.values().next().value);
    for (let index = 0; index < ready.length; index += 2) rows.push(ready.slice(index, index + 2));
    for (const id of ready) remaining.delete(id);
  }
  return rows;
}

function displayLines(label) {
  const lines = label.trim().replace(/\s+/g, ' ').match(/.{1,16}(?:\s|$)|.{1,16}/gu);
  return lines.length > 3 ? [...lines.slice(0, 2), lines[2].trim().slice(0, 15) + '…'] : lines;
}

let diagramId = 0;

const diagramNode = node => record(node) && typeof node.id === 'string' &&
  /^[a-zA-Z0-9_-]{1,24}$/.test(node.id) && text(node.label, 80);
const diagramEdge = (edge, nodes) => record(edge) && edge.from !== edge.to && nodes.has(edge.from) && nodes.has(edge.to);

function diagramCanvas(width, height) {
  const drawing = svg('svg', { viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', class: 'reply-flow' });
  const defs = svg('defs', {});
  const marker = 'breezer-arrow-' + ++diagramId;
  const arrow = svg('marker', { id: marker, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto' });
  arrow.append(svg('path', { d: 'M0 0 8 4 0 8Z', class: 'reply-flow-arrow' }));
  defs.append(arrow);
  drawing.append(defs);
  return { drawing, arrowhead: 'url(#' + marker + ')' };
}

function diagramLabel(value, x, y, className = 'reply-flow-label') {
  const label = svg('text', { x, 'text-anchor': 'middle', class: className });
  const lines = displayLines(value);
  lines.forEach((line, index) => {
    const span = svg('tspan', { x, y: y + 4 + (index - (lines.length - 1) / 2) * 14 });
    span.textContent = line.trim();
    label.append(span);
  });
  return label;
}

function flowDrawing(nodes, edges) {
  const rows = diagramRows(nodes, edges);
  const positions = new Map(rows.flatMap((row, index) => row.map((id, column) => [id, {
    x: row.length === 1 ? 144 : 80 + column * 128,
    y: 32 + index * 88,
  }])));
  const { drawing, arrowhead } = diagramCanvas(288, rows.length * 88 - 24);

  for (const edge of edges) {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    let path;
    if (to.y - from.y === 88) {
      const mid = (from.y + to.y) / 2;
      path = ['M', from.x, from.y + 27, 'V', mid, 'H', to.x, 'V', to.y - 29].join(' ');
    } else if (to.y === from.y) {
      const side = Math.sign(to.x - from.x);
      path = ['M', from.x + side * 57, from.y, 'H', to.x - side * 59].join(' ');
    } else {
      const direction = from.x + to.x <= 288 ? -1 : 1;
      const gutter = direction < 0 ? 8 : 280;
      path = ['M', from.x + direction * 57, from.y, 'H', gutter, 'V', to.y, 'H', to.x + direction * 59].join(' ');
    }
    drawing.append(svg('path', { d: path, class: 'reply-flow-edge', 'marker-end': arrowhead }));
  }

  for (const node of nodes) {
    const { x, y } = positions.get(node.id);
    drawing.append(svg('rect', { x: x - 57, y: y - 27, width: 114, height: 54, rx: 10, class: 'reply-flow-node' }));
    drawing.append(diagramLabel(node.label, x, y));
  }
  return drawing;
}

function addDiagram(card, title, draw, description, detailsLabel, scrollable = false) {
  const preview = widgetButton('Expand diagram');
  const actions = element('div', undefined, 'reply-widget-actions');
  actions.append(preview);
  const stage = element('div', undefined, 'reply-diagram-stage');
  stage.append(draw());
  if (scrollable) {
    stage.tabIndex = 0;
    stage.setAttribute('role', 'region');
    stage.setAttribute('aria-label', title);
  }
  const details = disclosure(detailsLabel, description);
  card.append(stage, actions, details);
  preview.addEventListener('click', () => {
    const description = details.cloneNode(true);
    openVisualPreview(card, preview, title, draw(), description);
  });
}

function diagram(card, data) {
  const { nodes, edges } = data;
  if (!list(nodes, 2, 12) || !list(edges, 1, 18) || !nodes.every(node => diagramNode(node)
      && (node.detail === undefined || text(node.detail, 500)))) return false;
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (byId.size !== nodes.length || !edges.every(edge => diagramEdge(edge, byId)
      && (edge.label === undefined || text(edge.label, 72)))) return false;

  const links = element('ul');
  for (const { from, to, label } of edges) {
    links.append(element('li', byId.get(from).label + ' → ' + byId.get(to).label + (label ? ' (' + label + ')' : '')));
  }
  const description = element('div');
  description.append(links);
  for (const node of nodes) {
    if (node.detail) description.append(disclosure(node.label, element('p', node.detail)));
  }
  addDiagram(card, data.title, () => flowDrawing(nodes, edges), description, 'Flow and step details');
  return true;
}

function sequence(card, data) {
  const { participants, messages } = data;
  if (!list(participants, 2, 4) || !list(messages, 1, 12) || !participants.every(diagramNode)) return false;
  const byId = new Map(participants.map(({ id, label }, index) => [id, { label, x: 66 + 132 * index }]));
  if (byId.size !== participants.length || !messages.every(message => diagramEdge(message, byId)
      && text(message.label, 72) && (message.reply === undefined || typeof message.reply === 'boolean'))) return false;
  const width = 132 * participants.length;
  const height = 70 + 66 * messages.length;
  function draw() {
    const { drawing, arrowhead } = diagramCanvas(width, height);
    drawing.classList.add('reply-sequence');
    drawing.style.minWidth = width + 'px';
    for (const { x, label } of byId.values()) {
      drawing.append(svg('path', { d: `M ${x} 56 V ${height - 8}`, class: 'reply-sequence-lane' }),
        svg('rect', { x: x - 58, y: 4, width: 116, height: 52, rx: 8, class: 'reply-flow-node' }),
        diagramLabel(label, x, 30));
    }
    messages.forEach(({ from, to, label, reply }, index) => {
      const start = byId.get(from).x;
      const end = byId.get(to).x;
      const y = 110 + 66 * index;
      drawing.append(svg('path', { d: `M ${start} ${y} H ${end - 4 * Math.sign(end - start)}`,
        class: reply ? 'reply-flow-edge reply-sequence-return' : 'reply-flow-edge', 'marker-end': arrowhead }),
      diagramLabel(label, (start + end) / 2, y - 24, 'reply-flow-label reply-sequence-message'));
    });
    return drawing;
  }
  const description = element('ol');
  for (const { from, to, label } of messages) {
    description.append(element('li', `${byId.get(from).label} → ${byId.get(to).label} (${label})`));
  }
  addDiagram(card, data.title, draw, description, 'Message order', true);
  return true;
}

function chart(card, data) {
  if (!list(data.items, 1, 10) || !data.items.every(item => record(item) && text(item.label, 60)
      && range(item.value, -1e12, 1e12)) || (data.unit !== undefined && !text(data.unit, 16))) return false;
  const max = Math.max(...data.items.map(item => Math.abs(item.value))) || 1;
  const signed = data.items.some(item => item.value < 0);
  const rows = element('ul', undefined, 'reply-chart');
  for (const item of data.items) {
    const row = element('li');
    const name = element('span', item.label);
    const value = element('b', new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(item.value) + (data.unit ? ' ' + data.unit : ''));
    const rail = element('span', undefined, 'reply-chart-rail');
    rail.setAttribute('aria-hidden', 'true');
    const fill = element('span', undefined, 'reply-chart-bar');
    const width = Math.abs(item.value) / max * (signed ? 50 : 100);
    fill.style.width = width + '%';
    fill.style.left = (signed ? 50 - (item.value < 0 ? width : 0) : 0) + '%';
    rail.append(fill);
    row.append(name, value, rail);
    rows.append(row);
  }
  card.append(rows);
  return true;
}

const decimal = value => String(Number(value.toFixed(6)));

// OpenStreetMap snaps its embed to the closest zoom where these bounds fit.
// A 200px Web Mercator square selects the requested zoom in the 240px frame at
// every latitude. Longitudes may pass 180 so an antimeridian marker stays centered.
export function mapURL({ lat, lon, zoom }) {
  const half = 100 * 360 / (256 * 2 ** zoom);
  const radians = half * Math.PI / 180;
  const center = Math.asinh(Math.tan(lat * Math.PI / 180));
  const latitude = y => Math.max(-85.0511, Math.min(85.0511, Math.atan(Math.sinh(y)) * 180 / Math.PI));
  const bounds = [lon - half, latitude(center - radians), lon + half, latitude(center + radians)];
  const url = new URL('https://www.openstreetmap.org/export/embed.html');
  url.search = new URLSearchParams({ bbox: bounds.map(decimal).join(','), layer: 'mapnik', marker: decimal(lat) + ',' + decimal(lon) });
  return url.href;
}

function webLink(label, href) {
  const link = element('a', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function widgetButton(label) {
  const button = element('button', label, 'reply-widget-button');
  button.type = 'button';
  return button;
}

function statusLine() {
  const status = element('p', '', 'reply-widget-status');
  status.setAttribute('role', 'status');
  return status;
}

function openVisualPreview(card, trigger, title, content, details) {
  const dialog = element('dialog', undefined, 'reply-visual-dialog');
  dialog.setAttribute('aria-label', title);
  const heading = element('div', undefined, 'dialog-heading');
  const close = widgetButton('Close');
  close.autofocus = true;
  close.addEventListener('click', () => dialog.close());
  heading.append(element('h2', title), close);
  const tools = element('div', undefined, 'reply-widget-actions reply-zoom');
  const out = widgetButton('Zoom out');
  const fit = widgetButton('Fit');
  const into = widgetButton('Zoom in');
  tools.append(out, fit, into);
  const stage = element('div', undefined, 'reply-visual-stage');
  stage.tabIndex = 0;
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', 'Scrollable preview');
  stage.append(content);
  const diagram = content.localName === 'svg' ? content.viewBox.baseVal : null;
  let zoom = 1;
  const update = () => {
    const width = zoom * 100 + '%';
    content.style.width = diagram ? `min(${width}, ${68 * zoom * diagram.width / diagram.height}dvh)` : width;
    content.style.minWidth = '0';
    stage.dataset.fit = String(zoom === 1);
    out.disabled = zoom <= 1;
    into.disabled = zoom >= 3;
  };
  out.addEventListener('click', () => { zoom -= 0.5; update(); });
  into.addEventListener('click', () => { zoom += 0.5; update(); });
  fit.addEventListener('click', () => { zoom = 1; update(); stage.scrollTo(0, 0); });
  update();
  dialog.append(heading, tools, stage);
  if (details) dialog.append(details);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (trigger.isConnected) trigger.focus();
  }, { once: true });
  card.append(dialog);
  dialog.showModal();
}

function imagePreviewButton(card, image, title) {
  const button = element('button', undefined, 'reply-image-preview');
  button.type = 'button';
  button.setAttribute('aria-label', 'Expand image: ' + title);
  button.append(image);
  button.addEventListener('click', () => {
    const preview = image.cloneNode();
    preview.loading = 'eager';
    openVisualPreview(card, button, title, preview);
  });
  return button;
}

function map(card, data) {
  const { lat, lon, place } = data;
  if (place !== undefined && !text(place, 200)) return false;
  const placeLink = place && webLink('Find this place', 'https://www.openstreetmap.org/search?' + new URLSearchParams({ query: place.trim() }));
  const actions = element('div', undefined, 'reply-widget-actions');
  if (lat === undefined && lon === undefined && placeLink) {
    actions.append(placeLink);
    card.append(element('p', 'No coordinates were provided. Find the place in OpenStreetMap.'), actions);
    return true;
  }
  if (!range(lat, -85, 85) || !range(lon, -180, 180) || (data.zoom !== undefined && !Number.isFinite(data.zoom))) return false;
  const zoom = Math.min(19, Math.max(3, Math.round(data.zoom ?? 13)));
  const load = widgetButton('Load interactive map');
  const point = decimal(lat) + '/' + decimal(lon);
  actions.append(load, webLink('Open in OpenStreetMap', 'https://www.openstreetmap.org/?mlat=' + decimal(lat) + '&mlon=' + decimal(lon) + '#map=' + zoom + '/' + point));
  if (placeLink) actions.append(placeLink);
  const mapSlot = element('div');
  const status = statusLine();
  let slow;
  load.addEventListener('click', () => {
    clearTimeout(slow);
    status.textContent = '';
    if (mapSlot.firstChild) {
      mapSlot.replaceChildren();
      load.textContent = 'Load interactive map';
      return;
    }
    const frame = element('iframe');
    frame.title = data.title + ' · OpenStreetMap';
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.addEventListener('load', () => {
      if (!frame.isConnected) return;
      clearTimeout(slow);
      status.textContent = '';
    });
    frame.src = mapURL({ lat, lon, zoom });
    status.textContent = 'Loading map…';
    slow = setTimeout(() => { status.textContent = 'The map is taking a while. Hide it and try again, or open it in OpenStreetMap.'; }, 12_000);
    mapSlot.append(frame);
    load.textContent = 'Hide map';
  });
  card.append(element('p', 'Marker at ' + decimal(lat) + ', ' + decimal(lon) + ', supplied by the assistant. The map loads from OpenStreetMap when you open it.'), actions, status, mapSlot);
  return true;
}

function ordinaryURL(value, protocols) {
  if (!text(value, 2048)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  return protocols.includes(url.protocol) && !url.username && !url.password ? url : null;
}

// Images load only after a click, and only from a named public HTTPS host.
function imageURL(value) {
  const url = ordinaryURL(value, ['https:']);
  if (!url || url.port || /^\[|^\d+(?:\.\d+){3}\.?$/.test(url.hostname) || !url.hostname.includes('.')
      || /(?:^|\.)(?:local|localhost|internal|lan|home|arpa|test|invalid|onion)\.?$/.test(url.hostname)) return null;
  return url;
}

function existingImage(card, data) {
  const source = data.source === undefined ? null : ordinaryURL(data.source, ['http:', 'https:']);
  const url = data.url === undefined ? null : imageURL(data.url);
  if ((data.source !== undefined && !source) || (data.url !== undefined && !url) || (!url && !source)
      || (data.alt !== undefined && !text(data.alt, 300))) return false;
  const actions = element('div', undefined, 'reply-widget-actions');
  const note = element('p', url ? 'Web image from ' + url.hostname + '. It loads when you view it.' : 'Web image on ' + source.hostname + '. Open the source to view it.');
  if (!url) {
    actions.append(webLink('Open source', source.href));
    card.append(note, actions);
    return true;
  }
  const view = widgetButton('View image');
  actions.append(view, webLink('Open image', url.href));
  if (source) actions.append(webLink('Open source', source.href));
  const status = statusLine();
  const slot = element('div', undefined, 'reply-web-image');
  view.addEventListener('click', () => {
    status.textContent = '';
    if (slot.firstChild) {
      slot.replaceChildren();
      view.textContent = 'View image';
      return;
    }
    const art = element('img');
    art.alt = data.alt || data.title;
    art.referrerPolicy = 'no-referrer';
    art.decoding = 'async';
    art.addEventListener('load', () => { if (art.isConnected) status.textContent = ''; });
    art.addEventListener('error', () => {
      if (!art.isConnected) return;
      slot.replaceChildren();
      view.textContent = 'View image';
      status.textContent = 'This image could not load. Open its link to check it.';
    });
    status.textContent = 'Loading image…';
    slot.append(imagePreviewButton(card, art, data.title));
    view.textContent = 'Hide image';
    art.src = url.href;
  });
  card.append(note, actions, status, slot);
  return true;
}

// Only search results with the original Commons file and CDN origin get a gallery.
export function appendImageGallery(body, previews) {
  if (!Array.isArray(previews)) return;
  const images = previews.filter(source => source?.kind === 'image').slice(0, 6).flatMap(source => {
    const url = commonsImageURL(source.image);
    const page = commonsFileURL(source.url);
    return url && page && text(source.title, 180) ? [{ title: source.title, url, page }] : [];
  });
  if (!images.length) return;
  const card = element('figure', undefined, 'reply-widget reply-gallery');
  card.append(element('figcaption', 'Images from Wikimedia Commons'));
  const grid = element('ul', undefined, 'reply-photo-grid');
  for (const { title, url, page } of images) {
    const row = element('li');
    const art = element('img');
    art.alt = title;
    art.decoding = 'async';
    art.loading = 'lazy';
    art.referrerPolicy = 'no-referrer';
    const button = imagePreviewButton(card, art, title);
    art.addEventListener('load', () => { art.classList.add('loaded'); }, { once: true });
    art.addEventListener('error', () => button.replaceWith(element('p', 'Image unavailable.')), { once: true });
    row.append(button, webLink(title, page.href));
    grid.append(row);
    art.src = url.href;
  }
  card.append(grid);
  body.append(card);
}

// Run suggested searches only when the user opens them.
function webSearch(card, data, limit = 200, kind = 'web') {
  if (!text(data.query, limit)) return false;
  let query;
  try { query = publicSearchQuery(data.query); } catch { return false; }
  const queryLabel = element('p', query, 'reply-search-query');
  queryLabel.dataset.searchKind = kind;
  const actions = element('div', undefined, 'reply-widget-actions');
  card.append(queryLabel, actions);
  if (kind === 'news') {
    const url = new URL('https://www.bing.com/news/search');
    url.searchParams.set('q', query);
    actions.append(webLink('Open in Bing News', url.href));
    return true;
  }
  const run = widgetButton('Search the web');
  const status = statusLine();
  run.addEventListener('click', async () => {
    try {
      await globalThis.chrome.search.query({ text: query, disposition: 'NEW_TAB' });
      status.textContent = 'Results opened in a new tab. Open the pages you want to use, then choose them with Sources in the sidebar and ask again.';
    } catch { status.textContent = 'The search could not open. Enter the query in the address bar.'; }
  });
  actions.append(run);
  card.append(status);
  return true;
}

export function appendSearchFallback(body, previews) {
  for (const fallback of previews.filter(source => source?.kind === 'search-fallback').slice(0, 3)) {
    const kind = fallback.searchKind === 'news' ? 'news' : 'web';
    if ([...body.querySelectorAll('.reply-search-query')].some(query =>
      query.dataset.searchKind === kind && query.textContent === fallback.query)) continue;
    const card = element('figure', undefined, 'reply-widget');
    card.append(element('figcaption', kind === 'news' ? 'Open news search' : 'Open search results'));
    if (webSearch(card, fallback, 400, kind)) body.append(card);
  }
}

function cards(card, data) {
  if (!list(data.items, 1, 8) || !data.items.every(item => record(item)
      && text(item.label, 80) && text(item.detail, 800))) return false;
  for (const item of data.items) card.append(disclosure(item.label, element('p', item.detail)));
  return true;
}

function timeline(card, data) {
  if (!list(data.events, 1, 12) || !data.events.every(event => record(event)
      && text(event.when, 60) && text(event.label, 120)
      && (event.detail === undefined || text(event.detail, 600)))) return false;
  const events = element('ol', undefined, 'reply-timeline');
  for (const event of data.events) {
    const row = element('li');
    row.append(element('span', event.when, 'reply-timeline-time'));
    row.append(event.detail ? disclosure(event.label, element('p', event.detail)) : element('strong', event.label));
    events.append(row);
  }
  card.append(events);
  return true;
}

function scaleQuantities(card, data) {
  if (!text(data.quantity, 60) || !Number.isInteger(data.count) || !range(data.count, 1, 100)
      || !list(data.items, 1, 12) || !data.items.every(item => record(item)
        && text(item.label, 100) && range(item.perUnit, 0, 1e9) && text(item.unit, 32))) return false;
  const label = element('label', data.quantity, 'reply-scale-control');
  const slider = element('input');
  slider.type = 'range';
  slider.min = '1';
  slider.max = String(Math.min(200, Math.max(10, data.count * 2)));
  slider.value = String(data.count);
  const count = element('span');
  count.setAttribute('aria-hidden', 'true');
  label.append(slider, count);
  const totals = element('dl', undefined, 'reply-scale-totals');
  const format = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });
  const values = data.items.map(item => {
    const value = element('dd');
    totals.append(element('dt', item.label), value);
    return value;
  });
  const update = () => {
    count.textContent = slider.value;
    data.items.forEach((item, index) => {
      values[index].textContent = format.format(item.perUnit * slider.valueAsNumber) + ' ' + item.unit;
    });
  };
  slider.addEventListener('input', update);
  update();
  card.append(label, totals);
  return true;
}

const renderers = new Map([['flow', diagram], ['sequence', sequence], ['chart', chart], ['map', map], ['cards', cards],
  ['timeline', timeline], ['scale', scaleQuantities], ['image', existingImage], ['search', webSearch]]);

export function renderReplyWidget(source) {
  if (source.length > 12_000) return null;
  let data;
  try { data = JSON.parse(source); } catch { return null; }
  if (!record(data) || !text(data.title, 100) || typeof data.type !== 'string') return null;
  const color = ['blue', 'green', 'purple', 'amber', 'red'].includes(data.color) ? data.color : null;
  if (data.type === 'heading') {
    const tag = new Map([['title', 'h2'], ['section', 'h3'], ['subheading', 'h4']]).get(data.size);
    if (!tag) return null;
    const heading = element(tag, data.title);
    if (color) heading.dataset.replyColor = color;
    return heading;
  }
  if (!renderers.has(data.type)) return null;
  const card = element('figure', undefined, 'reply-widget');
  card.append(element('figcaption', data.title));
  if (color) card.dataset.replyColor = color;
  return renderers.get(data.type)(card, data) ? card : null;
}

export function validGeneratedImage(value) {
  return typeof value === 'string' && value.length <= 820_023
    && /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

export function appendGeneratedImage(container, image) {
  if (!validGeneratedImage(image)) return;
  const card = element('figure', undefined, 'reply-widget reply-image');
  const art = element('img');
  art.src = image;
  art.alt = 'Generated image';
  art.loading = 'lazy';
  art.width = 1024;
  art.height = 1024;
  const download = element('a', 'Save image');
  download.href = image;
  download.download = 'breezer-image.webp';
  const caption = element('figcaption');
  caption.append(download);
  card.append(imagePreviewButton(card, art, art.alt), caption);
  container.append(card);
}
