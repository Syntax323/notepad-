const { app, BrowserWindow, globalShortcut, Tray, Menu, dialog, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const fsSync = require('fs');

const HOTKEY = 'Super+N'; // Win + N
let win = null;
let tray = null;
let quitting = false;
let rendererReady = false;
let pendingOpenPath = null;
// Transparent windows can't use Windows' own maximize/snap, so we do it ourselves.
let mode = null;          // null | 'max' | 'left' | 'right'
let restoreBounds = null; // size/position to go back to when leaving a mode
let settingBounds = false;
let hideOnBlur = true;    // set from the renderer's settings
let modalOpen = 0;        // open/save/message dialogs steal focus; don't hide for those
let holdOpen = false;     // renderer asks for this while e.g. the color picker is up
let pinned = false;       // always-on-top state (tracked here, not re-read from Windows)
let ignoreBlurUntil = 0;  // changing always-on-top makes Windows fire a stray blur

const sessionFile = () => path.join(app.getPath('userData'), 'session.json');

// Dev-only log next to the source, to see why the window hides
function debugLog(...parts) {
  if (app.isPackaged) return;
  const line = `${new Date().toISOString()} ${parts.join(' ')}\n`;
  fs.appendFile(path.join(__dirname, 'debug.log'), line).catch(() => {});
}

// ---- single instance: a second launch just shows the existing window ----
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const file = fileFromArgs(argv);
    showWindow();
    if (!file) return;
    if (rendererReady) send('open-path', file);
    else pendingOpenPath = file;
  });
}

function fileFromArgs(argv) {
  for (const a of argv.slice(1)) {
    if (a.startsWith('-') || a === '.') continue;
    try { if (fsSync.statSync(a).isFile()) return path.resolve(a); } catch {}
  }
  return null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 660,
    minWidth: 520,
    minHeight: 320,
    show: false,
    title: 'Notepad',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    frame: false,          // custom title bar drawn in the page
    transparent: true,     // lets each part of the UI have its own opacity
    backgroundColor: '#00000000',
    resizable: true,
    skipTaskbar: true,     // lives in the tray and on Win+N, not the taskbar
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  Menu.setApplicationMenu(null); // menus + shortcuts live in the page now
  win.loadFile('index.html');
  win.once('ready-to-show', () => {
    if (!process.argv.includes('--hidden')) win.show();
  });

  // Closing the window hides it to the tray; tabs are kept.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      hideWindow('close');
    }
  });

  // Double-clicking the drag area → use our own maximize
  win.on('maximize', () => {
    win.unmaximize();
    if (mode !== 'max') setMode('max');
  });

  // Dragging a maximized/snapped window by hand drops the snap state
  win.on('will-move', () => {
    if (!settingBounds && mode) {
      mode = null;
      restoreBounds = null;
      send('maxState', false);
    }
  });

  // Minimizing (button, Win+Down, …) hides to the tray instead
  win.on('minimize', () => { debugLog('minimize'); hideWindow('minimize'); });

  // Clicking away hides the window (unless pinned on top or a dialog is open)
  win.on('blur', () => {
    debugLog('blur', `pinned=${pinned}`, `topmost=${win.isAlwaysOnTop()}`);
    if (pinned) {
      // Windows can drop "topmost" from frameless/transparent windows — re-assert it
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop();
      return;
    }
    setTimeout(() => {
      if (!win || !win.isVisible() || win.isFocused()) return;
      if (!hideOnBlur || pinned || modalOpen || holdOpen) return;
      if (Date.now() < ignoreBlurUntil) {
        win.focus(); // the blur came from the pin toggle, not from clicking away
        return;
      }
      if (win.webContents.isDevToolsOpened()) return;
      hideWindow('click-away');
    }, 120);
  });
  win.on('focus', () => { holdOpen = false; });
}

function applyBounds(b) {
  settingBounds = true;
  win.setBounds({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });
  setTimeout(() => { settingBounds = false; }, 150);
}

function currentDisplay() {
  return screen.getDisplayMatching(win.getBounds());
}

function boundsFor(m, display) {
  const wa = display.workArea;
  const half = Math.floor(wa.width / 2);
  if (m === 'max') return wa;
  if (m === 'left') return { x: wa.x, y: wa.y, width: half, height: wa.height };
  return { x: wa.x + half, y: wa.y, width: wa.width - half, height: wa.height };
}

function setMode(m, display = currentDisplay()) {
  if (m === null) {
    if (restoreBounds) applyBounds(restoreBounds);
    restoreBounds = null;
    mode = null;
  } else {
    if (!mode) restoreBounds = win.getBounds();
    applyBounds(boundsFor(m, display));
    mode = m;
  }
  send('maxState', mode === 'max');
}

function send(action, arg) {
  if (win) win.webContents.send('menu', action, arg);
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  if (pinned) {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
  }
  win.focus();
  send('focusEditor');
}

function hideWindow(reason = 'other') {
  if (!win) return;
  debugLog('hide', `reason=${reason}`, `pinned=${pinned}`);
  send('hidden'); // renderer saves the session (and auto-saves files if enabled)
  win.hide();     // showWindow() restores it if it was minimized
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) hideWindow('win+n');
  else showWindow();
}

function quitApp() {
  // Let the renderer save the session first; force quit if it doesn't answer.
  send('quit');
  setTimeout(() => { quitting = true; app.quit(); }, 2000);
}

function createTray() {
  tray = new Tray(path.join(__dirname, 'assets', 'icon.png'));
  tray.setToolTip('Notepad (Win+N)');
  const refresh = () => {
    const startup = getStartup();
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show Notepad', click: showWindow },
      { label: 'Theme Settings…', click: () => { showWindow(); send('settings'); } },
      {
        label: 'Always on Top',
        type: 'checkbox',
        checked: pinned,
        click: (i) => setAlwaysOnTop(i.checked),
      },
      { type: 'separator' },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: startup,
        click: (i) => {
          setStartup(i.checked);
        },
      },
      { type: 'separator' },
      { label: 'Quit', click: quitApp },
    ]));
  };
  refreshTray = refresh;
  refresh();
  tray.on('click', toggleWindow);
}

let refreshTray = () => {};

/* ---------- start with Windows ---------- */

// A built .exe can launch itself. With `npm start`, Windows has to launch
// electron.exe *and* point it at this folder, or plain Electron opens instead.
function loginItemOptions() {
  return {
    path: process.execPath,
    args: app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'],
  };
}

function getStartup() {
  return app.getLoginItemSettings(loginItemOptions()).openAtLogin;
}

function setStartup(on) {
  app.setLoginItemSettings({ openAtLogin: !!on, ...loginItemOptions() });
  const now = getStartup();
  debugLog('startup', `on=${now}`, `path=${process.execPath}`);
  refreshTray();
  send('startupState', now);
  return now;
}

ipcMain.handle('app:getStartup', () => getStartup());
ipcMain.handle('app:setStartup', (_e, on) => setStartup(on));

function setAlwaysOnTop(on) {
  if (!win) return false;
  const hadFocus = win.isFocused();
  ignoreBlurUntil = Date.now() + 600;
  pinned = !!on;
  win.setAlwaysOnTop(pinned, pinned ? 'screen-saver' : 'normal');
  if (pinned) win.moveTop();
  debugLog('pin', `pinned=${pinned}`, `topmost=${win.isAlwaysOnTop()}`);
  if (hadFocus && win.isVisible()) win.focus();
  refreshTray();
  send('aotState', pinned);
  return pinned;
}

async function modal(fn) {
  modalOpen++;
  try { return await fn(); } finally {
    setTimeout(() => { modalOpen = Math.max(0, modalOpen - 1); }, 300);
  }
}

// ---- IPC: files ----
const FILTERS = [
  { name: 'Text Documents', extensions: ['txt'] },
  { name: 'All Files', extensions: ['*'] },
];

async function readFile(p) {
  const buf = await fs.readFile(p);
  let bom = false;
  let start = 0;
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) { bom = true; start = 3; }
  return { path: p, content: buf.subarray(start).toString('utf8'), bom };
}

ipcMain.handle('file:open', async () => {
  const r = await modal(() => dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: FILTERS }));
  if (r.canceled || !r.filePaths.length) return [];
  return Promise.all(r.filePaths.map(readFile));
});

ipcMain.handle('file:read', async (_e, p) => readFile(p));

ipcMain.handle('file:save', async (_e, p, content, bom) => {
  await fs.writeFile(p, (bom ? '\ufeff' : '') + content, 'utf8');
  return p;
});

ipcMain.handle('file:saveAs', async (_e, content, suggestedName, bom) => {
  const r = await modal(() => dialog.showSaveDialog(win, { defaultPath: suggestedName || 'Untitled.txt', filters: FILTERS }));
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, (bom ? '\ufeff' : '') + content, 'utf8');
  return r.filePath;
});

// ---- IPC: session (tabs, folders, settings) ----
ipcMain.handle('session:load', async () => {
  try { return JSON.parse(await fs.readFile(sessionFile(), 'utf8')); } catch { return null; }
});

let saveChain = Promise.resolve();
ipcMain.handle('session:save', (_e, data) => {
  saveChain = saveChain.then(async () => {
    const file = sessionFile();
    const tmp = file + '.tmp';
    const json = JSON.stringify(data);
    try {
      await fs.writeFile(tmp, json, 'utf8');
      await fs.rename(tmp, file);
    } catch {
      await fs.writeFile(file, json, 'utf8');
    }
  }).catch((err) => console.error('session save failed', err));
  return saveChain;
});

// ---- IPC: dialogs ----
ipcMain.handle('dialog:unsaved', async (_e, name) => {
  const r = await modal(() => dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Notepad',
    message: `Do you want to save changes to ${name}?`,
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  }));
  return ['save', 'discard', 'cancel'][r.response];
});

ipcMain.handle('dialog:error', async (_e, msg) => {
  await modal(() => dialog.showMessageBox(win, { type: 'error', title: 'Notepad', message: msg }));
});

// ---- IPC: window controls ----
ipcMain.on('win:title', (_e, t) => win && win.setTitle(t));
ipcMain.on('win:hide', () => hideWindow('esc'));
ipcMain.on('win:hideOnBlur', (_e, on) => { hideOnBlur = !!on; });
ipcMain.on('win:holdOpen', () => { holdOpen = true; });
ipcMain.on('win:minimize', () => win && win.minimize());
ipcMain.on('win:toggleMax', () => win && setMode(mode === 'max' ? null : 'max'));
ipcMain.on('win:devtools', () => win && win.webContents.toggleDevTools());
ipcMain.handle('win:alwaysOnTop', (_e, on) => setAlwaysOnTop(on));

// Edge resizing (driven from the page so it works on transparent windows)
let rz = null;
ipcMain.on('win:resizeStart', (_e, edge) => {
  if (!win || mode === 'max') return;
  mode = null; // resizing a snapped window un-snaps it
  restoreBounds = null;
  rz = { edge, b: win.getBounds() };
});
ipcMain.on('win:resizeMove', (_e, dx, dy) => {
  if (!rz || !win) return;
  const { edge, b } = rz;
  const [minW, minH] = win.getMinimumSize();
  let { x, y, width, height } = b;
  if (edge.includes('e')) width = Math.max(minW, b.width + dx);
  if (edge.includes('s')) height = Math.max(minH, b.height + dy);
  if (edge.includes('w')) { width = Math.max(minW, b.width - dx); x = b.x + b.width - width; }
  if (edge.includes('n')) { height = Math.max(minH, b.height - dy); y = b.y + b.height - height; }
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
});
ipcMain.on('win:resizeEnd', () => { rz = null; });

// Edit menu commands (undo, paste, …) act on the focused text box
const EDIT_ROLES = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectAll']);
ipcMain.on('edit:role', (_e, role) => {
  if (win && EDIT_ROLES.has(role)) win.webContents[role]();
});

ipcMain.on('renderer:ready', () => {
  rendererReady = true;
  send('maxState', mode === 'max');
  if (pendingOpenPath) {
    send('open-path', pendingOpenPath);
    pendingOpenPath = null;
  }
});
ipcMain.on('app:quit', () => { quitting = true; app.quit(); });

// ---- app lifecycle ----
app.whenReady().then(() => {
  pendingOpenPath = fileFromArgs(process.argv);
  createWindow();
  createTray();

  const ok = globalShortcut.register(HOTKEY, toggleWindow);
  if (!ok) {
    dialog.showMessageBox({
      type: 'warning',
      title: 'Notepad',
      message: 'Could not register Win+N.',
      detail: 'Another app (or Windows) is already using it. Notepad still works from the tray icon.',
    });
  }
});

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', (e) => e.preventDefault()); // stay alive in the tray
