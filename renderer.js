'use strict';

const $ = (id) => document.getElementById(id);
const wrap = $('editorWrap');
const tabList = $('tabList');
const sidebar = $('sidebar');
const resizer = $('resizer');
const statusBar = $('status');
const settingsPanel = $('settings');
const ctxMenu = $('ctxMenu');

const BASE_FONT = 15;
const DEFAULTS = {
  opacity: 100,
  main: '#1e1e1e',
  alt: '#252526',
  text: '#d4d4d4',
  zoom: 100,
  wordWrap: true,
  statusBar: true,
  sidebar: true,
  sidebarWidth: 230,
  alwaysOnTop: false,
  hideOnBlur: true,   // hide when clicking away / minimizing
  autoSave: true,     // write file-backed tabs to disk when the window hides
  schemes: [],
};
const SCHEME_SLOTS = 6;
let startupOn = false; // "Start with Windows" lives in the Windows registry, not in settings

// How much each layer follows the opacity slider (1 = fully, 0 = not at all).
// The editor background fades fully; bars and text stay more solid.
const BAR_FADE = 0.35;
const TEXT_FADE = 0.1;
const PRESETS = [
  { name: 'Dark', main: '#1e1e1e', alt: '#252526', text: '#d4d4d4' },
  { name: 'Light', main: '#ffffff', alt: '#f3f3f3', text: '#1f1f1f' },
  { name: 'Midnight', main: '#0f1420', alt: '#161d2e', text: '#c8d3f5' },
  { name: 'Terminal', main: '#000000', alt: '#0a140a', text: '#33ff66' },
  { name: 'Sepia', main: '#f4ecd8', alt: '#e8dcc0', text: '#4b3b2a' },
  { name: 'Black', main: '#000000', alt: '#0d0d0d', text: '#e6e6e6' },
];

const ICON = {
  chevron: '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  folder: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.5 1.5h5.9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  file: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 1.5h5.5L13 5v9.5H4zM9.5 1.5V5H13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

let settings = { ...DEFAULTS };
let tabs = [];      // order here = order in the sidebar (within each folder)
let folders = [];   // { id, name, collapsed }
let activeId = null;

const uid = () => Math.random().toString(36).slice(2, 10);
const basename = (p) => p.split(/[\\/]/).pop();
const label = (t) => t.name || (t.path ? basename(t.path) : t.untitled);
const isDirty = (t) => t.ta.value !== t.savedText;
const active = () => tabs.find((t) => t.id === activeId);
const tabById = (id) => tabs.find((t) => t.id === id);
const folderById = (id) => folders.find((f) => f.id === id);

/* =====================================================================
   Tabs
   ===================================================================== */

function makeTab(o = {}) {
  const ta = document.createElement('textarea');
  ta.className = 'editor';
  ta.spellcheck = false;
  ta.hidden = true;
  ta.value = o.content ?? '';
  wrap.appendChild(ta);

  const tab = {
    id: o.id || uid(),
    path: o.path || null,
    name: o.name || null,                 // custom label set by renaming
    untitled: o.path ? null : (o.untitled || nextUntitled()),
    eol: o.eol || '\r\n',
    bom: !!o.bom,
    folderId: o.folderId && folderById(o.folderId) ? o.folderId : null,
    savedText: o.savedText ?? ta.value,
    restore: null,                        // { sel, scroll } to apply on next activation
    ta,
  };
  wireEditor(tab);
  tabs.push(tab);
  return tab;
}

// Lowest "Untitled N" not already in use, so numbers don't keep climbing
function nextUntitled() {
  const used = new Set(tabs.filter((t) => !t.path).map((t) => t.untitled));
  let n = 1;
  while (used.has(`Untitled ${n}`)) n++;
  return `Untitled ${n}`;
}

function addTab(o) {
  const t = makeTab(o);
  renderSidebar();
  activate(t.id);
  return t;
}

function wireEditor(tab) {
  const ta = tab.ta;
  ta.addEventListener('input', () => {
    updateDirty(tab);
    updateStatus();
    scheduleSave();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      insertText('\t');
    }
  });
  ta.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(e.deltaY < 0 ? 1 : -1);
  }, { passive: false });
  ['keyup', 'click'].forEach((ev) => ta.addEventListener(ev, updateStatus));
  ta.addEventListener('contextmenu', (e) => showCtx(e, [
    { label: 'Undo', action: () => actions.undo() },
    { label: 'Redo', action: () => actions.redo() },
    '-',
    { label: 'Cut', action: () => actions.cut() },
    { label: 'Copy', action: () => actions.copy() },
    { label: 'Paste', action: () => actions.paste() },
    { label: 'Delete', action: () => actions.delete() },
    '-',
    { label: 'Select All', action: () => actions.selectAll() },
  ]));
}

function activate(id) {
  const tab = tabById(id);
  if (!tab) return;
  const prev = active();
  if (prev && prev !== tab) prev.restore = { sel: prev.ta.selectionStart, scroll: prev.ta.scrollTop };
  activeId = id;
  for (const t of tabs) t.ta.hidden = t !== tab;

  // make sure the tab is visible in the sidebar
  const f = tab.folderId && folderById(tab.folderId);
  if (f && f.collapsed) {
    f.collapsed = false;
    tabList.querySelector(`[data-folder="${f.id}"]`)?.classList.remove('collapsed');
  }
  tabList.querySelectorAll('.tab').forEach((el) => el.classList.toggle('active', el.dataset.tab === id));
  tabList.querySelector(`[data-tab="${id}"]`)?.scrollIntoView({ block: 'nearest' });

  tab.ta.focus();
  if (tab.restore) {
    const { sel, scroll } = tab.restore;
    tab.ta.setSelectionRange(sel, sel);
    tab.ta.scrollTop = scroll;
    tab.restore = null;
  }
  updateTitle();
  updateStatus();
  scheduleSave();
}

async function closeTab(id = activeId) {
  const tab = tabById(id);
  if (!tab) return;
  if (isDirty(tab)) {
    if (activeId !== id) activate(id);
    const choice = await window.api.askUnsaved(label(tab));
    if (choice === 'cancel') return;
    if (choice === 'save' && !(await save(tab))) return;
  }
  const order = visualOrder();
  const vi = order.indexOf(tab);
  tab.ta.remove();
  tabs.splice(tabs.indexOf(tab), 1);

  if (!tabs.length) {
    addTab();
    return;
  }
  renderSidebar();
  if (activeId === id) {
    const rest = order.filter((t) => t !== tab);
    activate((rest[vi] || rest[vi - 1]).id);
  } else {
    scheduleSave();
  }
}

// The order tabs appear in the sidebar: folders top-down, then loose tabs.
function visualOrder() {
  return [
    ...folders.flatMap((f) => tabs.filter((t) => t.folderId === f.id)),
    ...tabs.filter((t) => !t.folderId),
  ];
}

function cycleTab(dir) {
  const order = visualOrder();
  const i = order.indexOf(active());
  activate(order[(i + dir + order.length) % order.length].id);
}

function moveTab(id, folderId, beforeId = null) {
  const tab = tabById(id);
  if (!tab || id === beforeId) return;
  tabs.splice(tabs.indexOf(tab), 1);
  tab.folderId = folderId;
  const bi = beforeId ? tabs.findIndex((t) => t.id === beforeId) : -1;
  if (bi >= 0) tabs.splice(bi, 0, tab);
  else tabs.push(tab);
  const f = folderId && folderById(folderId);
  if (f) f.collapsed = false;
  renderSidebar();
  scheduleSave();
}

function updateDirty(tab) {
  tabList.querySelector(`[data-tab="${tab.id}"]`)?.classList.toggle('dirty', isDirty(tab));
  if (tab.id === activeId) updateTitle();
}

/* =====================================================================
   Folders
   ===================================================================== */

function newFolder(rename = true) {
  const f = { id: uid(), name: 'New Folder', collapsed: false };
  folders.push(f);
  renderSidebar();
  scheduleSave();
  if (rename) startRename('folder', f.id);
  return f;
}

function deleteFolder(id) {
  // tabs inside are kept, they just move out of the folder
  for (const t of tabs) if (t.folderId === id) t.folderId = null;
  folders = folders.filter((f) => f.id !== id);
  renderSidebar();
  scheduleSave();
}

function moveFolder(id, beforeId) {
  if (id === beforeId) return;
  const f = folderById(id);
  folders.splice(folders.indexOf(f), 1);
  folders.splice(folders.findIndex((x) => x.id === beforeId), 0, f);
  renderSidebar();
  scheduleSave();
}

/* =====================================================================
   Sidebar rendering
   ===================================================================== */

function renderSidebar() {
  tabList.textContent = '';

  for (const f of folders) {
    const items = tabs.filter((t) => t.folderId === f.id);
    const el = document.createElement('div');
    el.className = 'folder' + (f.collapsed ? ' collapsed' : '');
    el.dataset.folder = f.id;

    const head = document.createElement('div');
    head.className = 'folder-head';
    head.draggable = true;
    head.innerHTML = `<span class="chev">${ICON.chevron}</span><span class="ficon">${ICON.folder}</span><span class="label"></span><span class="count">${items.length}</span>`;
    head.querySelector('.label').textContent = f.name;
    head.addEventListener('click', () => {
      f.collapsed = !f.collapsed;
      el.classList.toggle('collapsed', f.collapsed);
      scheduleSave();
    });
    head.addEventListener('dblclick', () => startRename('folder', f.id));
    head.addEventListener('contextmenu', (e) => showCtx(e, folderMenu(f)));
    dragSource(head, { kind: 'folder', id: f.id });
    dropTarget(head, (d) => (d.kind === 'tab' ? moveTab(d.id, f.id) : moveFolder(d.id, f.id)));
    el.appendChild(head);

    const body = document.createElement('div');
    body.className = 'folder-body';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Drop tabs here';
      dropTarget(empty, (d) => d.kind === 'tab' && moveTab(d.id, f.id));
      body.appendChild(empty);
    }
    items.forEach((t) => body.appendChild(tabItem(t)));
    el.appendChild(body);
    tabList.appendChild(el);
  }

  tabs.filter((t) => !t.folderId).forEach((t) => tabList.appendChild(tabItem(t)));
}

function tabItem(t) {
  const el = document.createElement('div');
  el.className = 'tab' + (t.id === activeId ? ' active' : '') + (isDirty(t) ? ' dirty' : '');
  el.dataset.tab = t.id;
  el.draggable = true;
  el.title = t.path || label(t);
  el.innerHTML = `<span class="ticon">${ICON.file}</span><span class="label"></span><span class="dot"></span><button class="close" title="Close (Ctrl+W)">${ICON.close}</button>`;
  el.querySelector('.label').textContent = label(t);

  el.addEventListener('click', () => activate(t.id));
  el.addEventListener('dblclick', () => startRename('tab', t.id));
  el.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(t.id); });
  el.addEventListener('contextmenu', (e) => showCtx(e, tabMenu(t)));
  el.querySelector('.close').addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(t.id);
  });
  dragSource(el, { kind: 'tab', id: t.id });
  dropTarget(el, (d) => d.kind === 'tab' && moveTab(d.id, t.folderId, t.id));
  return el;
}

/* ---------- inline rename ---------- */

function startRename(type, id) {
  const sel = type === 'tab'
    ? `[data-tab="${id}"] .label`
    : `[data-folder="${id}"] > .folder-head .label`;
  const span = tabList.querySelector(sel);
  if (!span) return;
  const obj = type === 'tab' ? tabById(id) : folderById(id);
  const row = span.parentElement;
  row.draggable = false;

  const input = document.createElement('input');
  input.className = 'rename';
  input.value = type === 'tab' ? label(obj) : obj.name;
  span.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (commit && v) {
      if (type === 'tab') {
        const original = obj.path ? basename(obj.path) : obj.untitled;
        obj.name = v === original ? null : v;
      } else {
        obj.name = v;
      }
      scheduleSave();
    }
    renderSidebar();
    if (type === 'tab' && id === activeId) updateTitle();
    active()?.ta.focus();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault(); // don't let the key land in the editor after focus moves back
      finish(e.key === 'Enter');
    }
  });
  input.addEventListener('blur', () => finish(true));
  ['click', 'dblclick', 'mousedown'].forEach((ev) => input.addEventListener(ev, (e) => e.stopPropagation()));
}

/* ---------- drag & drop inside the sidebar ---------- */

let dragData = null;

function dragSource(el, data) {
  el.addEventListener('dragstart', (e) => {
    dragData = data;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-notepad', data.id);
    el.classList.add('dragging');
  });
  el.addEventListener('dragend', () => {
    dragData = null;
    el.classList.remove('dragging');
    document.querySelectorAll('.drop').forEach((n) => n.classList.remove('drop'));
  });
}

function dropTarget(el, onDrop) {
  el.addEventListener('dragover', (e) => {
    if (!dragData) return;
    e.preventDefault();
    e.stopPropagation();
    document.querySelectorAll('.drop').forEach((n) => n !== el && n.classList.remove('drop'));
    el.classList.add('drop');
  });
  el.addEventListener('dragleave', (e) => {
    if (!el.contains(e.relatedTarget)) el.classList.remove('drop');
  });
  el.addEventListener('drop', (e) => {
    if (!dragData) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('drop');
    const d = dragData;
    dragData = null;
    onDrop(d);
  });
}

// dropping on empty sidebar space takes a tab out of its folder
dropTarget(tabList, (d) => d.kind === 'tab' && moveTab(d.id, null));

/* ---------- context menus ---------- */

function tabMenu(t) {
  const items = [{ label: 'Rename', action: () => startRename('tab', t.id) }, '-'];
  for (const f of folders) {
    if (f.id !== t.folderId) items.push({ label: `Move to "${f.name}"`, action: () => moveTab(t.id, f.id) });
  }
  items.push({
    label: 'Move to New Folder',
    action: () => {
      const f = newFolder(false);
      moveTab(t.id, f.id);
      startRename('folder', f.id);
    },
  });
  if (t.folderId) items.push({ label: 'Remove from Folder', action: () => moveTab(t.id, null) });
  items.push('-', { label: 'Close Tab', action: () => closeTab(t.id) });
  return items;
}

function folderMenu(f) {
  return [
    { label: 'New Tab in Folder', action: () => addTab({ folderId: f.id }) },
    { label: 'Rename', action: () => startRename('folder', f.id) },
    '-',
    { label: 'Delete Folder (keeps tabs)', action: () => deleteFolder(f.id) },
  ];
}

function showCtx(e, items) {
  e.preventDefault();
  e.stopPropagation();
  ctxMenu.textContent = '';
  for (const it of items) {
    if (it === '-') {
      const s = document.createElement('div');
      s.className = 'sep';
      ctxMenu.appendChild(s);
      continue;
    }
    const b = document.createElement('button');
    b.textContent = it.label;
    b.addEventListener('click', () => {
      hideCtx();
      it.action();
    });
    ctxMenu.appendChild(b);
  }
  ctxMenu.hidden = false;
  const r = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = `${Math.max(4, Math.min(e.clientX, innerWidth - r.width - 4))}px`;
  ctxMenu.style.top = `${Math.max(4, Math.min(e.clientY, innerHeight - r.height - 4))}px`;
}

function hideCtx() { ctxMenu.hidden = true; }

tabList.addEventListener('contextmenu', (e) => showCtx(e, [
  { label: 'New Tab', action: () => addTab() },
  { label: 'New Folder', action: () => newFolder() },
]));
document.addEventListener('mousedown', (e) => {
  if (!ctxMenu.contains(e.target)) hideCtx();
  if (!menuDrop.contains(e.target) && !menuBtn.contains(e.target)) closeMenus();
});
window.addEventListener('blur', () => { hideCtx(); closeMenus(); });

/* ---------- sidebar resize ---------- */

resizer.addEventListener('mousedown', (e) => {
  e.preventDefault();
  resizer.classList.add('dragging');
  const move = (ev) => {
    settings.sidebarWidth = Math.round(Math.min(480, Math.max(150, innerWidth - ev.clientX)));
    document.documentElement.style.setProperty('--sidebar-w', `${settings.sidebarWidth}px`);
  };
  const up = () => {
    resizer.classList.remove('dragging');
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    scheduleSave();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

/* =====================================================================
   Files
   ===================================================================== */

function fileToTabData({ path, content, bom }) {
  const eol = content.includes('\r\n') || !content.includes('\n') ? '\r\n' : '\n';
  const text = content.replace(/\r\n/g, '\n');
  return { path, content: text, savedText: text, eol, bom };
}

function openData(data) {
  const existing = tabs.find((t) => t.path && t.path.toLowerCase() === data.path.toLowerCase());
  if (existing) return activate(existing.id);

  const d = fileToTabData(data);
  const cur = active();
  // reuse a blank, untouched tab instead of leaving it lying around
  if (cur && !cur.path && !cur.name && !cur.ta.value && !isDirty(cur)) {
    Object.assign(cur, { path: d.path, untitled: null, eol: d.eol, bom: d.bom, savedText: d.savedText });
    cur.ta.value = d.content;
    cur.ta.setSelectionRange(0, 0);
    cur.ta.scrollTop = 0;
    renderSidebar();
    activate(cur.id);
    return;
  }
  addTab({ ...d, folderId: cur?.folderId });
}

async function openDialog() {
  try {
    const files = await window.api.open();
    files.forEach(openData);
  } catch (err) {
    await window.api.showError(`Couldn't open file:\n${err.message}`);
  }
}

async function openPath(p) {
  try {
    openData(await window.api.readPath(p));
  } catch (err) {
    await window.api.showError(`Couldn't open ${p}:\n${err.message}`);
  }
}

async function save(tab = active()) {
  if (!tab.path) return saveAs(tab);
  try {
    await window.api.save(tab.path, tab.ta.value.replace(/\n/g, tab.eol), tab.bom);
    tab.savedText = tab.ta.value;
    afterSave(tab);
    return true;
  } catch (err) {
    await window.api.showError(`Couldn't save ${label(tab)}:\n${err.message}`);
    return false;
  }
}

async function saveAs(tab = active()) {
  try {
    const suggested = tab.path ? basename(tab.path) : `${label(tab)}.txt`;
    const p = await window.api.saveAs(tab.ta.value.replace(/\n/g, tab.eol), suggested, tab.bom);
    if (!p) return false;
    tab.path = p;
    tab.untitled = null;
    tab.savedText = tab.ta.value;
    afterSave(tab);
    return true;
  } catch (err) {
    await window.api.showError(`Couldn't save:\n${err.message}`);
    return false;
  }
}

// Write every changed tab that has a file on disk (untitled tabs stay in the session)
async function autoSaveFiles() {
  if (!settings.autoSave) return;
  let any = false;
  for (const t of tabs) {
    if (!t.path || !isDirty(t)) continue;
    try {
      await window.api.save(t.path, t.ta.value.replace(/\n/g, t.eol), t.bom);
      t.savedText = t.ta.value;
      any = true;
    } catch (err) {
      console.error(`Auto-save failed for ${t.path}`, err);
    }
  }
  if (any) {
    renderSidebar();
    updateTitle();
  }
}

function afterSave(tab) {
  renderSidebar();
  if (tab.id === activeId) updateTitle();
  scheduleSave();
}

/* =====================================================================
   Status, title, editing helpers
   ===================================================================== */

function updateTitle() {
  const t = active();
  if (!t) return;
  const title = `${isDirty(t) ? '*' : ''}${label(t)} - Notepad`;
  window.api.setTitle(title);
}

function updateStatus() {
  const t = active();
  if (!t) return;
  const ta = t.ta;
  const before = ta.value.slice(0, ta.selectionStart);
  const line = before.split('\n').length;
  const col = ta.selectionStart - before.lastIndexOf('\n');
  $('pos').textContent = `Ln ${line}, Col ${col}`;
  const n = ta.value.length;
  $('chars').textContent = `${n.toLocaleString()} character${n === 1 ? '' : 's'}`;
  $('eol').textContent = t.eol === '\r\n' ? 'Windows (CRLF)' : 'Unix (LF)';
}
document.addEventListener('selectionchange', updateStatus);

function insertText(text) {
  const t = active();
  if (!t) return;
  t.ta.focus();
  document.execCommand('insertText', false, text); // keeps undo history
}

function setZoom(delta) {
  settings.zoom = delta === 0 ? 100 : Math.min(500, Math.max(10, settings.zoom + delta * 10));
  applySettings();
  scheduleSave();
}

/* =====================================================================
   Theme settings
   ===================================================================== */

const HEX = /^#[0-9a-f]{6}$/i;
const colorInputs = { main: $('setMain'), alt: $('setAlt'), text: $('setText') };

function applySettings() {
  const root = document.documentElement.style;
  root.setProperty('--main', settings.main);
  root.setProperty('--alt', settings.alt);
  root.setProperty('--text', settings.text);
  root.setProperty('--font-size', `${(BASE_FONT * settings.zoom) / 100}px`);
  root.setProperty('--sidebar-w', `${settings.sidebarWidth}px`);
  wrap.classList.toggle('nowrap', !settings.wordWrap);
  statusBar.hidden = !settings.statusBar;
  sidebar.hidden = !settings.sidebar;
  resizer.hidden = !settings.sidebar;
  $('zoomLabel').textContent = `${settings.zoom}%`;
  applyOpacity();
  window.api.setHideOnBlur(settings.hideOnBlur);
}

function applyOpacity() {
  const o = settings.opacity / 100;
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const root = document.documentElement.style;
  root.setProperty('--bg-a', pct(o));
  root.setProperty('--bar-a', pct(1 - (1 - o) * BAR_FADE));
  root.setProperty('--text-a', pct(1 - (1 - o) * TEXT_FADE));
}

function syncSettingsForm() {
  $('setHideOnBlur').checked = settings.hideOnBlur;
  $('setAutoSave').checked = settings.autoSave;
  $('setStartup').checked = startupOn;
  $('setOpacity').value = settings.opacity;
  $('opacityVal').textContent = `${settings.opacity}%`;
  for (const [key, input] of Object.entries(colorInputs)) {
    input.value = settings[key];
    const hex = document.querySelector(`.hex[data-for="${input.id}"]`);
    if (document.activeElement !== hex) hex.value = settings[key].toUpperCase();
    hex.classList.remove('bad');
  }
}

function setColor(key, value) {
  settings[key] = value.toLowerCase();
  applySettings();
  syncSettingsForm();
  scheduleSave();
}

function openSettings() {
  hideCtx();
  closeMenus();
  syncSettingsForm();
  renderSchemes();
  settingsPanel.hidden = false;
  $('setOpacity').focus();
}

function closeSettings() {
  settingsPanel.hidden = true;
  active()?.ta.focus();
}

$('setOpacity').addEventListener('input', (e) => {
  settings.opacity = Number(e.target.value);
  $('opacityVal').textContent = `${settings.opacity}%`;
  applyOpacity();
  scheduleSave();
});

for (const [key, input] of Object.entries(colorInputs)) {
  input.addEventListener('click', () => window.api.holdOpen());
  input.addEventListener('input', () => setColor(key, input.value));
  const hex = document.querySelector(`.hex[data-for="${input.id}"]`);
  hex.addEventListener('input', () => {
    let v = hex.value.trim();
    if (!v.startsWith('#')) v = `#${v}`;
    const ok = HEX.test(v);
    hex.classList.toggle('bad', !ok);
    if (ok) setColor(key, v);
  });
  hex.addEventListener('blur', syncSettingsForm);
}

function swatch(colors) {
  const sw = document.createElement('span');
  sw.className = 'swatch';
  for (const c of colors) {
    const i = document.createElement('i');
    i.style.background = c;
    sw.appendChild(i);
  }
  return sw;
}

for (const p of PRESETS) {
  const b = document.createElement('button');
  b.append(swatch([p.main, p.alt, p.text]), document.createTextNode(p.name));
  b.addEventListener('click', () => {
    Object.assign(settings, { main: p.main, alt: p.alt, text: p.text });
    applySettings();
    syncSettingsForm();
    scheduleSave();
  });
  $('presets').appendChild(b);
}

$('setReset').addEventListener('click', () => {
  Object.assign(settings, { opacity: DEFAULTS.opacity, main: DEFAULTS.main, alt: DEFAULTS.alt, text: DEFAULTS.text });
  applySettings();
  syncSettingsForm();
  scheduleSave();
});
$('setClose').addEventListener('click', closeSettings);
$('setHideOnBlur').addEventListener('change', (e) => { settings.hideOnBlur = e.target.checked; applySettings(); scheduleSave(); });
$('setAutoSave').addEventListener('change', (e) => { settings.autoSave = e.target.checked; scheduleSave(); });
$('setStartup').addEventListener('change', (e) => actions.setStartup(e.target.checked));
settingsPanel.addEventListener('mousedown', (e) => { if (e.target === settingsPanel) closeSettings(); });

/* ---------- custom scheme slots ---------- */

const ICON_SAVE = '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M2.5 2.5h8.5l2.5 2.5v8.5h-11zM5 2.5V6h5.5V2.5M4.5 13.5v-4h7v4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';

function normalizeSchemes() {
  const arr = Array.isArray(settings.schemes) ? settings.schemes.slice(0, SCHEME_SLOTS) : [];
  while (arr.length < SCHEME_SLOTS) arr.push(null);
  settings.schemes = arr;
}

function saveScheme(i) {
  const old = settings.schemes[i];
  settings.schemes[i] = {
    name: old?.name || `Scheme ${i + 1}`,
    main: settings.main,
    alt: settings.alt,
    text: settings.text,
    opacity: settings.opacity,
  };
  renderSchemes();
  scheduleSave();
}

function applyScheme(sc) {
  Object.assign(settings, { main: sc.main, alt: sc.alt, text: sc.text, opacity: sc.opacity ?? settings.opacity });
  applySettings();
  syncSettingsForm();
  scheduleSave();
}

function deleteScheme(i) {
  settings.schemes[i] = null;
  renderSchemes();
  scheduleSave();
}

function renameScheme(i, el) {
  const sc = settings.schemes[i];
  const span = el.querySelector('.sname');
  const input = document.createElement('input');
  input.className = 'rename';
  input.maxLength = 24;
  input.value = sc.name;
  span.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (commit && v) { sc.name = v; scheduleSave(); }
    renderSchemes();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      finish(e.key === 'Enter');
    }
  });
  input.addEventListener('blur', () => finish(true));
  ['click', 'dblclick'].forEach((ev) => input.addEventListener(ev, (e) => e.stopPropagation()));
}

function slotButton(svg, title, fn) {
  const b = document.createElement('button');
  b.className = 'sbtn';
  b.title = title;
  b.innerHTML = svg;
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
  b.addEventListener('dblclick', (e) => e.stopPropagation());
  return b;
}

function renderSchemes() {
  const box = $('schemes');
  box.textContent = '';
  settings.schemes.forEach((sc, i) => {
    if (!sc) {
      const b = document.createElement('button');
      b.className = 'slot empty';
      b.textContent = '+ Save current';
      b.title = 'Save the current colors and opacity to this slot';
      b.addEventListener('click', () => saveScheme(i));
      box.appendChild(b);
      return;
    }
    const el = document.createElement('div');
    el.className = 'slot';
    el.title = 'Click to apply, double-click to rename';
    const name = document.createElement('span');
    name.className = 'sname';
    name.textContent = sc.name;
    el.append(
      swatch([sc.main, sc.alt, sc.text]),
      name,
      slotButton(ICON_SAVE, 'Overwrite with current colors', () => saveScheme(i)),
      slotButton(ICON.close, 'Delete scheme', () => deleteScheme(i)),
    );
    el.addEventListener('click', () => applyScheme(sc));
    el.addEventListener('dblclick', () => renameScheme(i, el));
    box.appendChild(el);
  });
}

$('btnNewTab').addEventListener('click', () => addTab({ folderId: null }));
$('btnNewFolder').addEventListener('click', () => newFolder());
$('btnSettings').addEventListener('click', openSettings);
$('btnPin').addEventListener('click', () => actions.alwaysOnTop());

/* =====================================================================
   Session persistence (tabs, folders, settings survive restarts)
   ===================================================================== */

let saveTimer = null;

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 400);
}

async function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const data = {
    version: 1,
    settings,
    folders,
    activeId,
    tabs: tabs.map((t) => {
      const pos = t.id === activeId
        ? { sel: t.ta.selectionStart, scroll: t.ta.scrollTop }
        : (t.restore || { sel: t.ta.selectionStart, scroll: 0 });
      return {
        id: t.id,
        path: t.path,
        name: t.name,
        untitled: t.untitled,
        eol: t.eol,
        bom: t.bom,
        folderId: t.folderId,
        content: t.ta.value,
        savedText: t.savedText,
        sel: pos.sel,
        scroll: pos.scroll,
      };
    }),
  };
  try {
    await window.api.saveSession(data);
  } catch (err) {
    console.error('Session save failed', err);
  }
}

/* =====================================================================
   Menu actions + keyboard
   ===================================================================== */

const editRole = (role) => {
  active()?.ta.focus();
  window.api.editRole(role);
};
const toggleSetting = (key) => {
  settings[key] = !settings[key];
  applySettings();
  scheduleSave();
};

const actions = {
  new: () => addTab({ folderId: active()?.folderId }),
  newFolder: () => newFolder(),
  open: openDialog,
  save: () => save(),
  saveAs: () => saveAs(),
  closeTab: () => closeTab(),
  nextTab: () => cycleTab(1),
  prevTab: () => cycleTab(-1),
  renameTab: () => {
    if (!settings.sidebar) { settings.sidebar = true; applySettings(); }
    startRename('tab', activeId);
  },
  'open-path': openPath,
  timeDate: () => {
    const d = new Date();
    insertText(`${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${d.toLocaleDateString()}`);
  },
  undo: () => editRole('undo'),
  redo: () => editRole('redo'),
  cut: () => editRole('cut'),
  copy: () => editRole('copy'),
  paste: () => editRole('paste'),
  delete: () => editRole('delete'),
  selectAll: () => editRole('selectAll'),
  toggleSidebar: () => toggleSetting('sidebar'),
  toggleWordWrap: () => toggleSetting('wordWrap'),
  toggleStatusBar: () => toggleSetting('statusBar'),
  zoomIn: () => setZoom(1),
  zoomOut: () => setZoom(-1),
  zoomReset: () => setZoom(0),
  alwaysOnTop: async () => {
    actions.aotState(await window.api.setAlwaysOnTop(!settings.alwaysOnTop));
  },
  aotState: (on) => {
    settings.alwaysOnTop = !!on;
    $('btnPin').classList.toggle('on', settings.alwaysOnTop);
    $('btnPin').title = `Always on top: ${settings.alwaysOnTop ? 'on' : 'off'} (Ctrl+T)`;
    scheduleSave();
  },
  devTools: () => window.api.devTools(),
  setStartup: async (on) => actions.startupState(await window.api.setStartup(on)),
  toggleStartup: () => actions.setStartup(!startupOn),
  startupState: (on) => {
    startupOn = !!on;
    $('setStartup').checked = startupOn;
  },
  settings: openSettings,
  hide: () => window.api.hide(),
  maxState: (on) => document.body.classList.toggle('maximized', !!on),
  focusEditor: () => { if (settingsPanel.hidden) active()?.ta.focus(); },
  flush,
  hidden: async () => {
    closeMenus();
    hideCtx();
    await autoSaveFiles();
    await flush();
  },
  quit: async () => { await autoSaveFiles(); await flush(); window.api.quit(); },
};

window.api.onMenu((action, arg) => {
  const fn = actions[action];
  if (fn) fn(arg);
});

/* ---------- custom menu bar ---------- */

const MENUS = [
  { label: 'File', items: [
    { label: 'New Tab', key: 'Ctrl+N', action: 'new' },
    { label: 'New Folder', key: 'Ctrl+Shift+N', action: 'newFolder' },
    { label: 'Open…', key: 'Ctrl+O', action: 'open' },
    { label: 'Save', key: 'Ctrl+S', action: 'save' },
    { label: 'Save As…', key: 'Ctrl+Shift+S', action: 'saveAs' },
    '-',
    { label: 'Close Tab', key: 'Ctrl+W', action: 'closeTab' },
    '-',
    { label: 'Hide Window', key: 'Esc', action: 'hide' },
    { label: 'Exit', action: 'quit' },
  ] },
  { label: 'Edit', items: [
    // undo/cut/copy/paste live on the editor's right-click menu
    { label: 'Insert Time/Date', key: 'F5', action: 'timeDate' },
  ] },
  { label: 'View', items: [
    { label: 'Next Tab', key: 'Ctrl+Tab', action: 'nextTab' },
    { label: 'Previous Tab', key: 'Ctrl+Shift+Tab', action: 'prevTab' },
    { label: 'Rename Tab', key: 'F2', action: 'renameTab' },
    '-',
    { label: 'Sidebar', key: 'Ctrl+B', action: 'toggleSidebar', checked: () => settings.sidebar },
    { label: 'Word Wrap', action: 'toggleWordWrap', checked: () => settings.wordWrap },
    { label: 'Status Bar', action: 'toggleStatusBar', checked: () => settings.statusBar },
    '-',
    { label: 'Zoom In', key: 'Ctrl+=', action: 'zoomIn' },
    { label: 'Zoom Out', key: 'Ctrl+-', action: 'zoomOut' },
    { label: 'Reset Zoom', key: 'Ctrl+0', action: 'zoomReset' },
    '-',
    { label: 'Theme Settings…', key: 'Ctrl+,', action: 'settings' },
    { label: 'Always on Top', key: 'Ctrl+T', action: 'alwaysOnTop', checked: () => settings.alwaysOnTop },
    { label: 'Start with Windows', action: 'toggleStartup', checked: () => startupOn },
    { label: 'Developer Tools', key: 'Ctrl+Shift+I', action: 'devTools' },
  ] },
];

const CHECK_SVG = '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const menuBtn = $('btnMenu');
const menuDrop = $('menuDrop');
let menuOpen = false;

menuBtn.addEventListener('mousedown', (e) => {
  e.preventDefault(); // keep focus in the editor
  if (menuOpen) closeMenus();
  else openMainMenu();
});

function openMainMenu() {
  hideCtx();
  menuOpen = true;
  menuDrop.textContent = '';
  MENUS.forEach((m, mi) => {
    if (mi) {
      const s = document.createElement('div');
      s.className = 'sep';
      menuDrop.appendChild(s);
    }
    const h = document.createElement('div');
    h.className = 'mhead';
    h.textContent = m.label;
    menuDrop.appendChild(h);
    for (const it of m.items) {
      if (it === '-') continue;
      const b = document.createElement('button');
      const chk = document.createElement('span');
      chk.className = 'check';
      if (it.checked && it.checked()) chk.innerHTML = CHECK_SVG;
      const lbl = document.createElement('span');
      lbl.className = 'mlabel';
      lbl.textContent = it.label;
      const key = document.createElement('span');
      key.className = 'key';
      key.textContent = it.key || '';
      b.append(chk, lbl, key);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        closeMenus();
        actions[it.action]();
      });
      menuDrop.appendChild(b);
    }
  });
  menuBtn.classList.add('open');
  menuDrop.hidden = false;
  const r = menuBtn.getBoundingClientRect();
  const d = menuDrop.getBoundingClientRect();
  menuDrop.style.left = `${Math.max(4, r.right - d.width)}px`;
  menuDrop.style.top = `${Math.max(4, Math.min(r.bottom + 2, innerHeight - d.height - 4))}px`;
}

function closeMenus() {
  if (!menuOpen) return;
  menuOpen = false;
  menuDrop.hidden = true;
  menuBtn.classList.remove('open');
}

/* ---------- keyboard shortcuts ---------- */

// Built from the menu (Edit commands are left to the text box itself)
const NATIVE = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll', 'hide']);
const SHORTCUTS = { 'Ctrl++': 'zoomIn', 'Ctrl+Shift++': 'zoomIn', 'Ctrl+Shift+=': 'zoomIn', F12: 'devTools' };
for (const m of MENUS) {
  for (const it of m.items) if (it.key && !NATIVE.has(it.action)) SHORTCUTS[it.key] = it.action;
}

function keyCombo(e) {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return parts.join('+');
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (menuOpen) return closeMenus();
    if (!ctxMenu.hidden) return hideCtx();
    if (!settingsPanel.hidden) return closeSettings();
    return actions.hide();
  }
  if (e.key === 'F10') {
    // F10 opens the menu, like a normal Windows menu bar
    e.preventDefault();
    if (menuOpen) closeMenus();
    else openMainMenu();
    return;
  }
  const combo = keyCombo(e);
  const action = combo && SHORTCUTS[combo];
  if (action) {
    e.preventDefault();
    closeMenus();
    actions[action]();
  }
});

/* ---------- edge resizing ---------- */

document.querySelectorAll('.rz').forEach((el) => {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const sx = e.screenX;
    const sy = e.screenY;
    let last = null;
    let raf = 0;
    let done = false;
    window.api.resizeStart(el.dataset.edge);
    const move = (ev) => {
      last = [ev.screenX - sx, ev.screenY - sy];
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; window.api.resizeMove(...last); });
    };
    const up = () => {
      if (done) return;
      done = true;
      el.removeEventListener('pointermove', move);
      if (last) window.api.resizeMove(...last);
      window.api.resizeEnd();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up, { once: true });
    el.addEventListener('lostpointercapture', up, { once: true });
  });
});

// Drag files from Explorer onto the window to open them
document.addEventListener('dragover', (e) => {
  if (dragData || !e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.add('file-drag');
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('file-drag');
});
document.addEventListener('drop', (e) => {
  document.body.classList.remove('file-drag');
  if (dragData) return;
  e.preventDefault();
  for (const file of e.dataTransfer.files) openPath(window.api.pathForFile(file));
});

/* =====================================================================
   Startup
   ===================================================================== */

async function init() {
  let s = null;
  try { s = await window.api.loadSession(); } catch {}

  if (s) {
    settings = { ...DEFAULTS, ...(s.settings || {}) };
    folders = Array.isArray(s.folders) ? s.folders : [];
    for (const saved of s.tabs || []) {
      const t = makeTab(saved);
      t.restore = { sel: saved.sel || 0, scroll: saved.scroll || 0 };
    }
  }
  if (!tabs.length) makeTab();

  normalizeSchemes();
  applySettings();
  actions.aotState(await window.api.setAlwaysOnTop(settings.alwaysOnTop));
  try { actions.startupState(await window.api.getStartup()); } catch {}
  renderSidebar();
  activate((tabs.find((t) => t.id === s?.activeId) || tabs[0]).id);
  window.api.ready();
}

init();
