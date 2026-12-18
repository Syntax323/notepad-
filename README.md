# Notepad

A Notepad replacement for Windows 10. It sits in the system tray, and **Win+N** brings it up or hides it.

Windows 11 uses win n so change it in the main js

## Run it

```
npm install
npm start
```

## Build a Windows installer / portable .exe

```
npm run dist
```

The output goes to `dist/`.

## Features

### Window
There's no title bar and no taskbar button. Notepad lives in the tray and on **Win+N**.

| Keys | Does |
|---|---|
| **Win+N** | Show / hide Notepad (works from anywhere) |
| **Esc**, **Alt+F4**, **Win+Down** | Hide it |
| **Ctrl+T** | Always on top (also the pin button in the sidebar, and in the tray menu) |
| **F10** | Open the menu (also the ⋯ button in the sidebar) |

- **Clicking away from the window, or minimizing it, hides it.** Every time it hides, your tabs and unsaved text are saved to the session, and tabs opened from files are written back to disk. Both behaviors can be turned off in Theme Settings → Behavior.
- While **always on top** is on, clicking away doesn't hide the window, so you can keep it up beside other apps.
- The window doesn't hide while an Open/Save dialog or the color picker is open.
- To move the window with the mouse, drag the **TABS** header at the top of the sidebar. Double-click it to maximize or restore. Drag any edge to resize.
- Right-click in the text for Undo / Redo / Cut / Copy / Paste / Select All.
- Use **Exit** in the menu or **Quit** in the tray to quit.
- **Start with Windows**: turn it on in Theme Settings → Behavior, the ⋯ menu, or the tray menu. Notepad then launches hidden at login, so Win+N works straight away. It works both from `npm start` and from a built .exe. If you switch between the two, toggle it off and on once so it points at the right one.
- Tray menu: Show, Theme Settings, Always on Top, Start with Windows, Quit.

### Tabs & folders (sidebar on the right)
- **Ctrl+N** opens a new tab. New tabs take the lowest free "Untitled" number, so if no other untitled tabs are open, the new one is Untitled 1 again. **Ctrl+W** closes the tab. **Ctrl+Tab / Ctrl+Shift+Tab** switch tabs. **Ctrl+B** shows or hides the sidebar.
- **Ctrl+Shift+N** or the folder button creates a folder.
- Drag tabs onto a folder to file them, or onto other tabs to reorder them. Drag a tab to empty space to take it out of its folder. You can also drag folders to reorder them.
- Double-click (or **F2**) to rename a tab or folder. Renaming a tab only changes its label, not the file on disk.
- Click a folder to collapse it. Right-click tabs, folders or empty space for more options.
- Middle-click closes a tab.
- **Tabs, folders, unsaved text and settings are kept between launches.** They're stored in `%APPDATA%\Notepad\session.json`.
- Drag the sidebar's left edge to resize it.

### Theme (View → Theme Settings, Ctrl+, or the gear button)
- Window opacity (15–100%). The editor background fades fully, the title bar, sidebar and status bar fade about a third as much, and text barely fades at all. Change `BAR_FADE` / `TEXT_FADE` at the top of `renderer.js` to adjust this.
- Main color (editor background)
- Alt color (sidebar, status bar, panels)
- Text color (borders, highlights and hover colors are mixed from these three)
- **My schemes**: 6 slots for your own color schemes (colors + opacity). Click an empty slot to save the current look into it. Click a saved slot to apply it, and double-click to rename it. Hover a slot to overwrite (💾) or delete (×) it.
- Presets: Dark, Light, Midnight, Terminal, Sepia, Black

### Editing
- Open, Save and Save As (you can open several files at once). It warns about unsaved changes when you close a tab.
- Keeps each file's line endings (CRLF/LF) and UTF-8 BOM.
- Word wrap, status bar, zoom (Ctrl +/−/0 or Ctrl+wheel). F5 inserts the time and date. Tab inserts a real tab.
- Each tab has its own undo history.
- Drag files from Explorer onto the window to open them.

## Note on Win+N

Some OneNote versions claim Win+N. If the hotkey can't be registered, you get a warning and the tray icon still works. To change the hotkey, edit `HOTKEY` at the top of `main.js`.
