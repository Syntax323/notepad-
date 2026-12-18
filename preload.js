const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // files
  open: () => ipcRenderer.invoke('file:open'),
  readPath: (p) => ipcRenderer.invoke('file:read', p),
  save: (p, content, bom) => ipcRenderer.invoke('file:save', p, content, bom),
  saveAs: (content, name, bom) => ipcRenderer.invoke('file:saveAs', content, name, bom),
  pathForFile: (file) => webUtils.getPathForFile(file),

  // session
  loadSession: () => ipcRenderer.invoke('session:load'),
  saveSession: (data) => ipcRenderer.invoke('session:save', data),

  // dialogs
  askUnsaved: (name) => ipcRenderer.invoke('dialog:unsaved', name),
  showError: (msg) => ipcRenderer.invoke('dialog:error', msg),

  // window
  setTitle: (t) => ipcRenderer.send('win:title', t),
  hide: () => ipcRenderer.send('win:hide'),
  setHideOnBlur: (on) => ipcRenderer.send('win:hideOnBlur', on),
  holdOpen: () => ipcRenderer.send('win:holdOpen'),
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMax: () => ipcRenderer.send('win:toggleMax'),
  devTools: () => ipcRenderer.send('win:devtools'),
  setAlwaysOnTop: (on) => ipcRenderer.invoke('win:alwaysOnTop', on),
  resizeStart: (edge) => ipcRenderer.send('win:resizeStart', edge),
  resizeMove: (dx, dy) => ipcRenderer.send('win:resizeMove', dx, dy),
  resizeEnd: () => ipcRenderer.send('win:resizeEnd'),
  editRole: (role) => ipcRenderer.send('edit:role', role),
  ready: () => ipcRenderer.send('renderer:ready'),
  quit: () => ipcRenderer.send('app:quit'),
  getStartup: () => ipcRenderer.invoke('app:getStartup'),
  setStartup: (on) => ipcRenderer.invoke('app:setStartup', on),

  onMenu: (cb) => ipcRenderer.on('menu', (_e, action, arg) => cb(action, arg)),
});
