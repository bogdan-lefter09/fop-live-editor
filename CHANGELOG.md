# Changelog

What changed for users in each version. The release workflow uses a version's section as its release notes.

Each version has a heading like `## 1.2.3 - 2026-01-31`, newest first, with the parts it needs of `### 🚀 New Features`, `### 🔧 Improvements`, `### 🐛 Bug Fixes` and `### 🔄 Upgrade Notes`.

## 1.0.0 - 2026-12-26

The first stable release.

### 🚀 New Features

- **Errors at their file and line**: XSLT and FOP errors and warnings are listed with their location. Click one to open the file at that line.
- **Help while editing**: well-formedness errors are marked as you type, end tags are inserted for you, renaming a tag renames its partner, and Format Document (`Shift+Alt+F`) re-indents without changing the PDF
- **New PDF preview**: keeps your zoom and scroll position when the PDF is regenerated, and shows which XML and XSL it came from
- **Export**: save the PDF (`Ctrl+Shift+S`) or open it in your default viewer
- **Generated FO**: open the XSL-FO that your stylesheet produced, and save it with Save FO As
- **FOP configuration**: a `fop.xconf` in the workspace sets custom fonts, PDF/A and more
- **Cancel and timeout**: stop a running generation, and set the time and memory limits in Settings. A stylesheet that never ends no longer blocks the app.
- **File explorer**: select several files, copy and paste, drag and drop, undo a rename or move, and see changes made outside the app
- **Settings screen**: choose your own FOP or Java, and change your preferences

### 🔧 Improvements

- The app asks before anything discards unsaved edits, such as closing a tab or the window, or switching workspaces
- The editor works without an internet connection
- Search results open at the match and highlight it
- Folder pickers open where you last used them
- The bundled Apache FOP is now 2.12, and Electron and other components have security updates
- Only full releases are offered as updates, no longer pre-releases

### 🐛 Bug Fixes

- Files that aren't UTF-8, such as ISO-8859-1 or UTF-16, are no longer damaged when opened and saved
- `Ctrl+R` no longer reloads the window and drops unsaved edits
- Switching tabs no longer loses the undo history and cursor position
- A workspace no longer shows the PDF of another workspace
- Images with a relative path are found, and an image changed on disk is updated in the preview

### 🔄 Upgrade Notes

- Relative image paths in the FO now start from the workspace's `xsl/` folder. Before, they started from the app's install folder.
- The installer isn't signed, so Windows may warn about an unknown publisher.

## 0.5.2 and earlier

The notes of these versions are on the [releases page](https://github.com/bogdan-lefter09/fop-live-editor/releases).
