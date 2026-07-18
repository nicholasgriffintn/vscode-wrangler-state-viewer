import {
  formatBytes,
  formatDate,
  getEntrySubtitle,
  getServiceCards,
  getVisibleEntries,
  isCurrentPreview,
  normalizeFilters as normalizeStateFilters,
} from './ui-model.mjs';

const vscode = acquireVsCodeApi();
const app = document.querySelector('#app');

const state = {
  roots: [],
  activeRootPath: undefined,
  snapshot: undefined,
  loading: true,
  error: undefined,
  preview: undefined,
  previewRequestId: 0,
  selectedEntryId: undefined,
  filters: { service: 'all', resource: 'all', query: '' },
};
let searchTimer;

window.addEventListener('message', ({ data }) => {
  if (!data || typeof data !== 'object') return;
  let entryToRefresh;
  if (data.type === 'loading') state.loading = Boolean(data.loading);
  if (data.type === 'state') {
    const selectedEntryId = state.selectedEntryId;
    state.roots = data.roots ?? [];
    state.activeRootPath = data.activeRootPath;
    state.snapshot = data.snapshot;
    state.error = undefined;
    state.preview = undefined;
    normalizeFilters();
    if (!findEntry(selectedEntryId)) state.selectedEntryId = undefined;
    else entryToRefresh = selectedEntryId;
  }
  if (data.type === 'preview' && isCurrentPreview(data, state.selectedEntryId, state.previewRequestId)) {
    state.preview = data;
    state.error = undefined;
  }
  if (data.type === 'error' || data.type === 'previewError' &&
      (data.requestId === undefined || data.requestId === state.previewRequestId)) {
    state.error = data.message;
  }
  render();
  if (entryToRefresh) requestPreview(entryToRefresh);
});

function render() {
  const focusedSearch = document.activeElement?.id === 'state-search';
  const searchStart = focusedSearch ? document.activeElement.selectionStart : undefined;
  const browserScrollTop = document.querySelector('.browser-pane')?.scrollTop ?? 0;
  const children = [renderRootBar()];
  if (state.error) children.push(element('div', { className: 'notice notice-error', text: state.error, role: 'alert' }));
  if (state.loading && !state.snapshot) children.push(renderLoading());
  else if (!state.snapshot) children.push(renderEmptyState());
  else children.push(renderWorkspace());
  app.replaceChildren(...children);
  const browserPane = document.querySelector('.browser-pane');
  if (browserPane) browserPane.scrollTop = browserScrollTop;
  if (focusedSearch) {
    const search = document.querySelector('#state-search');
    search?.focus();
    if (typeof searchStart === 'number') search?.setSelectionRange(searchStart, searchStart);
  }
}

function renderRootBar() {
  const rootSelect = element('select', {
    className: 'root-select',
    ariaLabel: 'Wrangler state folder',
    disabled: state.roots.length === 0,
  });
  if (state.roots.length === 0) {
    rootSelect.append(element('option', { text: 'No state folders found' }));
  } else {
    for (const root of state.roots) {
      rootSelect.append(element('option', {
        text: root.label,
        value: root.path,
        selected: root.path === state.activeRootPath,
      }));
    }
  }
  rootSelect.addEventListener('change', () => {
    state.previewRequestId += 1;
    state.preview = undefined;
    state.selectedEntryId = undefined;
    state.filters = { service: 'all', resource: 'all', query: '' };
    vscode.postMessage({ type: 'selectRoot', rootPath: rootSelect.value });
  });

  return element('header', { className: 'root-bar', children: [
    rootSelect,
    iconButton('folder-opened', 'Open Wrangler state folder', () => vscode.postMessage({ type: 'chooseFolder' })),
    iconButton('refresh', 'Refresh state', () => vscode.postMessage({ type: 'refresh' }), state.loading),
  ] });
}

function renderLoading() {
  return element('section', { className: 'center-state', children: [
    element('span', { className: 'spinner', ariaHidden: 'true' }),
    element('strong', { text: 'Scanning Wrangler state…' }),
    element('p', { text: 'Reading local Miniflare metadata and blob files.' }),
  ] });
}

function renderEmptyState() {
  return element('section', { className: 'center-state', children: [
    element('div', { className: 'empty-icon', text: '☁', ariaHidden: 'true' }),
    element('h1', { text: 'No Wrangler state found' }),
    element('p', { text: 'Run Wrangler locally, open a workspace containing .wrangler/state, or choose a state folder.' }),
    actionButton('Open folder…', () => vscode.postMessage({ type: 'chooseFolder' }), 'primary'),
  ] });
}

function renderWorkspace() {
  const snapshot = state.snapshot;
  const visibleEntries = getVisibleEntries(snapshot, state.filters);
  return element('div', { className: `viewer-shell${state.selectedEntryId ? ' has-selection' : ''}`, children: [
    element('section', { className: 'browser-pane', children: [
      renderSummary(snapshot),
      renderServiceFilters(snapshot),
      renderEntryList(visibleEntries),
    ] }),
    renderPreviewPane(),
  ] });
}

function renderSummary(snapshot) {
  const cards = getServiceCards(snapshot);
  const cardElements = cards.map((card) => {
    const button = element('button', {
      className: `service-card${state.filters.service === card.id ? ' active' : ''}`,
      ariaLabel: `Show ${card.label}`,
      children: [
        element('span', { className: 'service-card-label', text: card.label }),
        element('strong', { text: String(card.entryCount) }),
        element('span', { className: 'service-card-meta', text: `${card.resourceCount} resource${card.resourceCount === 1 ? '' : 's'} · ${formatBytes(card.totalBytes)}` }),
      ],
    });
    button.addEventListener('click', () => {
      state.filters.service = card.id;
      state.filters.resource = 'all';
      render();
    });
    return button;
  });
  const summary = element('section', { className: 'summary', children: [
    element('div', { className: 'summary-heading', children: [
      element('div', { children: [
        element('h1', { text: 'Local state' }),
        element('p', { text: `${snapshot.totalEntries} items · ${formatBytes(snapshot.totalBytes)} · ${snapshot.version}` }),
      ] }),
      state.loading ? element('span', { className: 'spinner spinner-small', title: 'Refreshing' }) : undefined,
    ] }),
    cards.length > 0 ? element('div', { className: 'service-grid', children: cardElements }) : undefined,
    snapshot.warnings?.length ? element('details', { className: 'warnings', children: [
      element('summary', { text: `${snapshot.warnings.length} state warning${snapshot.warnings.length === 1 ? '' : 's'}` }),
      element('ul', { children: snapshot.warnings.map((warning) => element('li', { text: warning })) }),
    ] }) : undefined,
  ] });
  return summary;
}

function renderServiceFilters(snapshot) {
  const serviceSelect = element('select', { className: 'filter-select', ariaLabel: 'Filter by service' });
  serviceSelect.append(element('option', { value: 'all', text: 'All services', selected: state.filters.service === 'all' }));
  for (const service of Object.values(snapshot.services).filter((candidate) => candidate.entries.some((entry) => !entry.internal))) {
    serviceSelect.append(element('option', {
      value: service.id,
      text: service.label,
      selected: state.filters.service === service.id,
    }));
  }
  serviceSelect.addEventListener('change', () => {
    state.filters.service = serviceSelect.value;
    state.filters.resource = 'all';
    render();
  });

  const resources = getResources(snapshot, state.filters.service);
  const resourceSelect = element('select', { className: 'filter-select', ariaLabel: 'Filter by resource' });
  resourceSelect.append(element('option', { value: 'all', text: 'All resources' }));
  for (const resource of resources) {
    resourceSelect.append(element('option', {
      value: resource,
      text: resource,
      selected: state.filters.resource === resource,
    }));
  }
  resourceSelect.addEventListener('change', () => {
    state.filters.resource = resourceSelect.value;
    render();
  });

  const search = element('input', {
    id: 'state-search',
    className: 'search-input',
    type: 'search',
    placeholder: 'Filter keys and files',
    value: state.filters.query,
    ariaLabel: 'Filter Wrangler state entries',
  });
  search.addEventListener('input', () => {
    state.filters.query = search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, 120);
  });

  return element('div', { className: 'filters', children: [search, serviceSelect, resourceSelect] });
}

function renderEntryList(entries) {
  const limit = 1000;
  const visible = entries.slice(0, limit);
  if (visible.length === 0) {
    return element('section', { className: 'list-empty', children: [
      element('strong', { text: 'No matching state' }),
      element('p', { text: 'Try a different service, resource, or search term.' }),
    ] });
  }
  return element('section', { className: 'entry-section', children: [
    element('div', { className: 'list-heading', children: [
      element('strong', { text: `${entries.length} item${entries.length === 1 ? '' : 's'}` }),
      entries.length > limit ? element('span', { text: `Showing first ${limit}` }) : undefined,
    ] }),
    element('div', { className: 'entry-list', role: 'list', children: visible.map(renderEntry) }),
  ] });
}

function renderEntry(entry) {
  const button = element('button', {
    className: `entry${state.selectedEntryId === entry.id ? ' selected' : ''}`,
    role: 'listitem',
    children: [
      element('span', { className: `entry-icon entry-icon-${entry.previewKind}`, text: iconForEntry(entry), ariaHidden: 'true' }),
      element('span', { className: 'entry-copy', children: [
        element('strong', { text: entry.key ?? entry.name, title: entry.key ?? entry.name }),
        element('span', { text: getEntrySubtitle(entry) }),
      ] }),
      entry.hasWal ? element('span', { className: 'badge badge-warning', text: 'WAL', title: 'Database has a write-ahead log sidecar' }) : undefined,
      element('span', { className: 'chevron', text: '›', ariaHidden: 'true' }),
    ],
  });
  button.addEventListener('click', () => {
    state.selectedEntryId = entry.id;
    state.preview = undefined;
    render();
    requestPreview(entry.id);
  });
  return button;
}

function renderPreviewPane() {
  const entry = findEntry(state.selectedEntryId);
  if (!entry) {
    return element('aside', { className: 'preview-pane preview-placeholder', children: [
      element('div', { className: 'empty-icon small', text: '◎', ariaHidden: 'true' }),
      element('strong', { text: 'Select an item to preview' }),
      element('p', { text: 'Images, JSON, text, gzip content, and binary data can be inspected here.' }),
    ] });
  }
  const preview = state.preview?.entry?.id === entry.id ? state.preview.preview : undefined;
  return element('aside', { className: 'preview-pane', children: [
    element('header', { className: 'preview-header', children: [
      renderBackButton(),
      element('div', { className: 'preview-title', children: [
        element('span', { className: 'eyebrow', text: `${serviceLabel(entry.service)} · ${entry.resource}` }),
        element('h2', { text: entry.key ?? entry.name, title: entry.key ?? entry.name }),
        element('p', { text: `${entry.contentType ?? kindLabel(entry)} · ${formatBytes(entry.size)}` }),
      ] }),
      element('div', { className: 'preview-actions', children: [
        actionButton('Open', () => postEntryAction('openEntry', entry.id), 'primary'),
        actionButton('Save copy', () => postEntryAction('saveEntry', entry.id)),
        iconButton('folder', 'Reveal in Finder or Explorer', () => postEntryAction('revealEntry', entry.id)),
      ] }),
    ] }),
    renderEntryFacts(entry),
    preview ? renderPreviewContent(preview) : renderPreviewLoading(),
    entry.metadata && Object.keys(entry.metadata).length > 0 ? element('details', { className: 'metadata', children: [
      element('summary', { text: 'Metadata' }),
      element('pre', { text: JSON.stringify(entry.metadata, null, 2) }),
    ] }) : undefined,
  ] });
}

function renderEntryFacts(entry) {
  const facts = [
    ['Size', formatBytes(entry.size)],
    ['Modified', formatDate(entry.modified)],
    entry.uploaded ? ['Uploaded', formatDate(entry.uploaded)] : undefined,
    entry.expiration ? ['Expires', formatDate(entry.expiration)] : undefined,
    entry.etag ? ['ETag', entry.etag] : undefined,
  ].filter(Boolean);
  return element('dl', { className: 'facts', children: facts.flatMap(([label, value]) => [
    element('dt', { text: label }),
    element('dd', { text: value, title: value }),
  ]) });
}

function renderPreviewContent(preview) {
  if (preview.kind === 'image' && preview.imageUri) {
    return element('div', { className: 'image-preview', children: [
      element('img', { src: preview.imageUri, alt: preview.title }),
    ] });
  }
  return element('section', { className: 'content-preview', children: [
    element('div', { className: 'content-toolbar', children: [
      element('span', { text: preview.kind === 'database' ? 'SQLite database' : preview.language ?? preview.kind }),
      preview.truncated ? element('span', { className: 'badge', text: `First ${formatBytes(preview.loadedBytes)}` }) : undefined,
    ] }),
    element('pre', { text: preview.text ?? '' }),
  ] });
}

function renderPreviewLoading() {
  return element('section', { className: 'preview-loading', children: [
    element('span', { className: 'spinner spinner-small', ariaHidden: 'true' }),
    element('span', { text: 'Loading preview…' }),
  ] });
}

function getResources(snapshot, selectedService) {
  const services = Object.values(snapshot.services)
    .filter((service) => selectedService === 'all' || service.id === selectedService);
  return [...new Set(services.flatMap((service) => service.entries.filter((entry) => !entry.internal).map((entry) => entry.resource)))]
    .sort((left, right) => left.localeCompare(right));
}

function findEntry(entryId) {
  if (!entryId || !state.snapshot) return undefined;
  return Object.values(state.snapshot.services)
    .flatMap((service) => service.entries)
    .find((entry) => entry.id === entryId);
}

function normalizeFilters() {
  state.filters = normalizeStateFilters(state.snapshot, state.filters);
}

function requestPreview(entryId) {
  const requestId = ++state.previewRequestId;
  vscode.postMessage({ type: 'selectEntry', entryId, requestId });
}

function postEntryAction(type, entryId) {
  vscode.postMessage({ type, entryId });
}

function renderBackButton() {
  const button = element('button', {
    className: 'mobile-back',
    text: '‹ Back to state',
    ariaLabel: 'Back to state list',
  });
  button.addEventListener('click', () => {
    state.previewRequestId += 1;
    state.selectedEntryId = undefined;
    state.preview = undefined;
    render();
  });
  return button;
}

function actionButton(label, onClick, variant = '') {
  const button = element('button', { className: `action-button ${variant}`.trim(), text: label });
  button.addEventListener('click', onClick);
  return button;
}

function iconButton(icon, label, onClick, disabled = false) {
  const icons = { refresh: '↻', 'folder-opened': '▣', folder: '⌕' };
  const button = element('button', {
    className: 'icon-button',
    text: icons[icon] ?? '•',
    title: label,
    ariaLabel: label,
    disabled,
  });
  button.addEventListener('click', onClick);
  return button;
}

function iconForEntry(entry) {
  if (entry.previewKind === 'image') return '▧';
  if (entry.previewKind === 'database') return '◫';
  if (entry.previewKind === 'json') return '{}';
  if (entry.previewKind === 'archive') return '⇩';
  if (entry.previewKind === 'text') return '¶';
  return '◇';
}

function serviceLabel(serviceId) {
  return state.snapshot?.services?.[serviceId]?.label ?? serviceId.toUpperCase();
}

function kindLabel(entry) {
  if (entry.kind === 'database') return 'SQLite database';
  if (entry.kind === 'object') return `${entry.service.toUpperCase()} object`;
  if (entry.kind === 'blob') return 'Blob';
  return 'File';
}

function element(tagName, options = {}) {
  const node = document.createElement(tagName);
  if (options.id) node.id = options.id;
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = String(options.text);
  if (options.title) node.title = options.title;
  if (options.role) node.setAttribute('role', options.role);
  if (options.ariaLabel) node.setAttribute('aria-label', options.ariaLabel);
  if (options.ariaHidden) node.setAttribute('aria-hidden', options.ariaHidden);
  if (options.type) node.type = options.type;
  if (options.placeholder) node.placeholder = options.placeholder;
  if (options.value !== undefined) node.value = options.value;
  if (options.selected) node.selected = true;
  if (options.disabled) node.disabled = true;
  if (options.src) node.src = options.src;
  if (options.alt) node.alt = options.alt;
  for (const child of options.children ?? []) if (child) node.append(child);
  return node;
}

vscode.postMessage({ type: 'ready' });
render();
