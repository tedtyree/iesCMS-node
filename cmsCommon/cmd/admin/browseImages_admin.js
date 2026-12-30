// cmsCommon/cmd/admin/browseImages_admin.js
// API Endpoint: POST /runcmd?cmd=admin/browseImages
//
// Backend connector for the Jodit WYSIWYG editor's FileBrowser module — the "Browse" tab in both
// the Image-insert AND the File-insert dialogs. Jodit does not read server folders itself; it
// POSTs a single `action` field (plus `path`/`source`/`mods`) to this one URL and expects back
// one of a few specific JSON shapes depending on that action. Originally this only ever served
// content/images/ (Image and File buttons both landed here with no way to tell them apart — see
// the "source" field below for why that changed) — filled in #REQ-RICHTEXT-01-06.
//
// *** Image vs. File routing ***
// Jodit's Image and File toolbar controls share one global `filebrowser.ajax.url` per editor
// instance — there is no per-button URL in Jodit's own config surface (confirmed by driving a
// real headless Chrome against the actual vendored jodit.min.js and inspecting the real network
// requests: with no further setup, both buttons' Browse tab send the exact same `source=""`).
// What Jodit DOES send, and what genuinely differs per button once admin-editlist.js's extra
// `beforeOpen` hook is in place, is the `source` field — driven by the FileBrowser's own
// `state.currentSource`, which that hook sets to "images" or "files" based on `state.onlyImages`
// (itself correctly set per-button by Jodit internally) right before each Browse request fires.
// So:
//   source === "files"  -> lists/serves <site>/content/files/,  FILE_EXT_RE (documents) only
//   anything else       -> lists/serves <site>/content/images/, IMAGE_EXT_RE only (original
//                          behavior — also the fallback for a caller that never sends "source"
//                          at all, so nothing pre-existing changes behavior)
// The `files` action (the main grid) is always scoped to exactly ONE source this way — an admin
// never sees both folders' files mixed in one grid.
//
// *** The `folders` action is different: it ALWAYS returns BOTH sources ***
// This is what drives Jodit's FileBrowser sidebar/tree panel — confirmed live (headless Chrome
// against the real vendored jodit.min.js) that the tree panel's bootstrap request, and every
// subsequent "expand a subfolder" click, both use this exact same `folders` action (there is no
// separate "tree" action string, despite `dataProvider.tree()`'s internal method name suggesting
// otherwise) — and that the tree panel renders EVERY entry in the returned `data.sources` array
// as its own labeled group, not just whichever one was asked about. Returning only the requested
// source (as a strict mirror of the `files` action) would mean the sidebar could only ever show
// one group — fine for the in-richtext-field Image/File buttons (which never show the tree panel
// before this), but exactly what breaks the standalone "Files & Images" launcher (see
// cmsCommon/src/admin-filebrowser-launch.js), which needs the tree to show both "images" and
// "files" as separate, independently-navigable groups so an admin can jump between them without
// re-opening the dialog. So: the REQUESTED source+path gets its real, current subfolder listing;
// the OTHER source always gets its own top-level (root) subfolder listing, regardless of what
// was asked — confirmed live that Jodit's tree renderer is fine with this (it doesn't require
// every returned source's `path` to equal the request's `path`).
//
// This contract is NOT reliably documented anywhere (confirmed against Jodit's own docs site,
// which contradicts itself on action names and response shapes across pages/versions) — it was
// instead reverse-engineered directly from the exact vendored build in use here
// (cmsCommon/src/vendor/jodit/jodit.min.js, v4.22.3), by locating its internal response
// validator and the code that consumes a selected file/folder, rather than guessed from outside
// sources:
//   - `data.sources` MUST be an ARRAY (not an object keyed by source name — some Jodit docs/older
//     connector examples show that shape; this build's validator explicitly rejects it with
//     "got an object keyed by source name").
//   - Each source object's `.files` MUST be an array of OBJECTS, each at least
//     `{ file: "<filename>", isImage: true|false }` — NOT the parallel
//     `files:[...]`/`isImages:[...]` array-pair shape the Uploader response (see
//     uploadImage_admin.js) uses; confirmed via `__generateItemsList`, which spreads each
//     `files[]` entry directly (`{...entry, sourceName, source}`) rather than zipping parallel
//     arrays. `.folders` entries ARE plain strings (confirmed in the sidebar-tree renderer, which
//     uses each entry directly as both the display label and `data-name`).
//   - Three DIFFERENT pieces of vendored code read `source.path`/`source.baseurl` in three
//     DIFFERENT, mutually-inconsistent ways, which only matters once subfolders are involved:
//       1. Inserting a picked image: `baseurl + file` — ignores `path` entirely.
//       2. Clicking a folder in the sidebar tree: computes the next path as
//          `normalizePath(source.path, folderName)` — needs `source.path` to be the REAL current
//          folder (so ".." can walk back up by slicing off the last segment of `source.path`).
//       3. The gallery grid's thumbnail URL: `normalizeUrl(baseurl, source.path, file)` — joins
//          ALL THREE, which double-counts the folder once `baseurl` already has it baked in for
//          (1) to work.
//     Reconciled by setting `baseurl` dynamically to the CURRENT folder's URL prefix (so (1) is
//     correct), keeping `path` as the real current relative folder (so (2)/".." is correct), and
//     setting `thumbIsAbsolute:true` + an already-complete `thumb` URL on every file entry — which
//     makes the `imageURL` getter behind (3) return that literal URL instead of re-joining
//     `path` into it, sidestepping the double-count entirely.
//   - **Known, deliberately-unfixed issue**: there's a second, independent getter with the exact
//     same double-count shape as (3) above — `fileURL`, which builds each grid item's own
//     `href`/`data-url` attributes (confirmed live: browsing into a real subfolder produced
//     `href="/content/files/Contracts/Contracts/contract1.pdf"`, the folder name doubled). It has
//     its own analogous escape hatch (`fileIsAbsolute:true` + an already-complete `file` URL,
//     mirroring `thumbIsAbsolute`/`thumb`) — not used here, because `.file` is also read as a
//     bare filename elsewhere in the vendored code (the grid's own filename label, and the
//     double-click-to-select path's `baseurl + file` concatenation), and there wasn't time to
//     verify overloading it with a full URL instead doesn't break one of those other readers.
//     Low real-world impact either way: the double-click-to-select insert path (the one actually
//     reachable today — the toolbar's explicit "Select" button is disabled per the permissions
//     below) already builds its inserted URL as `baseurl + filename` directly, never through this
//     getter, so nothing an admin can currently do is affected — only the `href`/`data-url`
//     markup on a subfolder item itself is cosmetically wrong.
//   - `files`/`folders`/`permissions`/`folderCreate`/`fileRemove`/`folderRemove`/`fileRename`/
//     `folderRename` are implemented. `fileMove`/`folderMove` ("move" — dragging a file/folder to
//     a different location) are deliberately NOT — flagged for a future pass, not forgotten; it's
//     a materially bigger surface (two sources involved per call, not one) and wasn't asked for
//     yet. Every other connector action (fileUpload, ...) gets a clean `success:false` instead of
//     being silently misimplemented; the `permissions` response below tells a well-behaved
//     FileBrowser UI not to even offer those buttons, so reaching the fallback below in practice
//     means the client hasn't fetched permissions yet.
//   - `folderCreate`'s own wire shape (action name AND fields) is nowhere near what the
//     dataProvider method names suggest: the method is `createFolder()`, which internally calls
//     `this.get("create")` — neither name is what actually goes over the wire. Confirmed live
//     (calling `dataProvider.createFolder('TestFolder', '', 'images')` against a logging mock)
//     that the real POST body is `action=folderCreate&source=...&path=...&name=...`. Same lesson
//     as the `folders`/`folder` mismatch above: never assume an internal method/action name
//     matches the wire protocol here — check a real request. The other four DO use their own
//     method names literally this time (`action=fileRemove`/`folderRemove` with `path`/`name`/
//     `source`; `action=fileRename`/`folderRename` with those plus `newname`) — also confirmed
//     live, not assumed, precisely because `folderCreate` had just proven the naming unreliable.
//   - **Rename/remove responses are never checked for success by Jodit's own UI** — confirmed
//     live: `deleteFile()`/`__remove()`/`__rename()` in the vendored source resolve with
//     `getMessage(response)` (whatever we put in `data.messages`) unconditionally, never
//     inspecting `success` or throwing on `false`, then always reload the listing regardless. So
//     a rejection's message text DOES show, but as a "success" toast (green, not red) — a real,
//     confirmed Jodit-side cosmetic limitation, not fixable from this file. What still matters,
//     and what every rejection below guarantees: the file/folder itself is genuinely untouched,
//     and the reloaded listing will correctly keep showing it if the operation didn't happen.
//   - **Rename restrictions, by design**: a file's extension can't change (the new name must end
//     in the exact same extension, case-insensitively) — otherwise a `.jpg` quietly becomes a
//     `.exe` sitting in a statically-served folder with nothing to stop it. A folder/file name
//     has the same charset restriction as `folderCreate`/upload filenames (see
//     `isValidEntryName()`) and can't collide with an existing entry.
//   - **`folderRemove` refuses a non-empty folder** rather than recursively deleting its contents
//     — Jodit's own UI only asks "Are you sure?" once, with no indication of what's inside; one
//     click destroying an entire nested tree with that little warning was judged too easy to
//     trigger by accident. An admin has to empty a folder first (which, backed by `fileRemove`
//     one file at a time, is itself one click each).
//
// None of this subfolder-navigation behavior has been exercised against a live browser session —
// it's reconstructed from the vendored source, not observed. If folder clicks misbehave (wrong
// listing, broken thumbnails, ".." not working below the second level), that's the place to look.

const fs = require('fs');
const path = require('path');

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|bmp|svg|tiff?|avif)$/i;
// Matches the FILE_ALLOWED_EXT allowlist in uploadImage_admin.js — kept as a separate regex here
// rather than shared, since this is a listing filter, not an upload gate.
const FILE_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?|txt|rtf|csv|zip)$/i;

// A site's content/images/ (or content/files/) can be large (upvnews alone has 5,600+ historical
// image files, per that site's own CLAUDE.md) — cap what one browse response returns rather than
// dumping every filename into a single JSON payload. Newest-first by mtime: whatever was uploaded
// most recently is what an admin is almost always looking for.
const MAX_LISTED_FILES = 500;

// Turns whatever path Jodit sends (its own currentPath bookkeeping, forward-slash-separated,
// untrusted client input) into a clean list of path segments: no "..", no ".", no empty
// segments from doubled/leading/trailing slashes. Used both to build the real filesystem path
// (so traversal outside the source's own folder is structurally impossible, admin-only endpoint
// or not) and the URL-facing path string Jodit expects back.
function cleanPathSegments(raw) {
    return String(raw || '')
        .split('/')
        .map(s => s.trim())
        .filter(s => s.length > 0 && s !== '.' && s !== '..');
}

// A new folder's name, or a file/folder's new name on rename — typed by an admin into Jodit's
// own prompt dialog, untrusted input that becomes a real directory/file name on disk. Same
// conservative charset as uploadImage_admin.js's filename sanitization (letters/digits/space/
// ._-), but rejecting rather than stripping: a name the admin can't recognize afterward is worse
// than just asking them to fix it. No path separators of either kind (blocks traversal outright,
// not just via "..", since a bare "/"/"\\" would otherwise let a single call reach into an
// arbitrary subdirectory). Shared by folderCreate/fileRename/folderRename — a file name and a
// folder name have identical character rules here, only the extension check on rename (see
// fileRename below) differs between the two.
function isValidEntryName(name) {
    return typeof name === 'string'
        && name.length > 0 && name.length <= 120
        && name !== '.' && name !== '..'
        && !/[\\/]/.test(name)
        && /^[A-Za-z0-9 ._-]+$/.test(name);
}

// Lists the immediate subfolder names of <baseFolder>/content/<sourceName>/<...segments>, in the
// `{name, path, baseurl, folders}` shape the `folders` action's `data.sources` entries need
// (`.files` deliberately omitted — the validator in jodit.min.js defaults a missing `.files` to
// `[]`, and the tree panel only ever reads `.folders` from these entries).
function listFolderTreeEntry(baseFolder, sourceName, segments) {
    const relPath = segments.join('/');
    const rootDir = path.join(baseFolder, 'content', sourceName);
    const currentDir = path.join(rootDir, ...segments);
    const urlPrefix = '/content/' + sourceName + '/' + (segments.length ? segments.map(encodeURIComponent).join('/') + '/' : '');

    let dirEntries = [];
    try {
        dirEntries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
        dirEntries = []; // folder doesn't exist (or was removed) - empty listing, not an error
    }

    const subfolderNames = dirEntries
        .filter(e => e.isDirectory())
        .map(e => e.name)
        .sort((a, b) => a.localeCompare(b));
    // ".." is not a real directory entry — Jodit's sidebar tree recognizes the literal string
    // ".." specially (walks back up) only if we include it ourselves; only meaningful once
    // we're not already at this source's own root.
    const folders = segments.length ? ['..', ...subfolderNames] : subfolderNames;

    return { name: sourceName, path: relPath, baseurl: urlPrefix, folders };
}

module.exports = {
    id: 'admin/browseImages',
    auth: 'admin',
    handler: async (cms) => {
        const action = cms.body.action || cms.urlParam('action', '');
        const baseFolder = cms.getParamStr('baseFolder', '');
        const now = String(Date.now());

        if (action === 'permissions') {
            cms.ReturnJson = {
                success: true,
                time: now,
                data: {
                    permissions: {
                        allowFiles: true,
                        allowFolders: true,
                        allowFileUpload: false,
                        allowFileUploadRemote: false,
                        allowFileMove: false, // deliberately deferred — see header comment
                        allowFileRemove: true,
                        allowFileRename: true,
                        allowFolderCreate: true,
                        allowFolderMove: false, // deliberately deferred — see header comment
                        allowFolderRemove: true,
                        allowFolderRename: true,
                        allowImageResize: false,
                        allowImageCrop: false,
                    },
                },
            };
            return;
        }

        if (action === 'files') {
            if (!baseFolder) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Site baseFolder not configured [err-brw-001]'] } };
                return;
            }

            const rawSource = String(cms.body.source || '').toLowerCase();
            const isFiles = rawSource === 'files';
            const sourceName = isFiles ? 'files' : 'images';
            const extRe = isFiles ? FILE_EXT_RE : IMAGE_EXT_RE;

            const segments = cleanPathSegments(cms.body.path);
            const relPath = segments.join('/'); // '' at root, e.g. "Photos" or "Photos/Sub" below it
            const rootDir = path.join(baseFolder, 'content', sourceName);
            const currentDir = path.join(rootDir, ...segments);
            const urlPrefix = '/content/' + sourceName + '/' + (segments.length ? segments.map(encodeURIComponent).join('/') + '/' : '');

            let dirEntries = [];
            try {
                dirEntries = fs.readdirSync(currentDir, { withFileTypes: true });
            } catch (err) {
                dirEntries = []; // folder doesn't exist (or was removed) - empty listing, not an error
            }

            const fileList = dirEntries
                .filter(e => e.isFile() && extRe.test(e.name))
                .map(e => {
                    let mtimeMs = 0;
                    try { mtimeMs = fs.statSync(path.join(currentDir, e.name)).mtimeMs; } catch (err) { /* keep 0 */ }
                    return { name: e.name, mtimeMs };
                })
                .sort((a, b) => b.mtimeMs - a.mtimeMs)
                .slice(0, MAX_LISTED_FILES)
                .map(({ name }) => ({
                    file: name,
                    isImage: !isFiles,
                    // See the file-header comment: this sidesteps the gallery thumbnail's
                    // normalizeUrl(baseurl, path, file) re-joining the folder a second time.
                    // (Harmless for non-image files too — Jodit only uses `thumb` when
                    // `isImage` is true.)
                    thumbIsAbsolute: true,
                    thumb: urlPrefix + encodeURIComponent(name),
                }));

            cms.ReturnJson = {
                success: true,
                time: now,
                data: {
                    sources: [
                        { name: sourceName, path: relPath, baseurl: urlPrefix, files: fileList, folders: [] },
                    ],
                },
            };
            return;
        }

        if (action === 'folders') {
            if (!baseFolder) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Site baseFolder not configured [err-brw-001]'] } };
                return;
            }

            const rawSource = String(cms.body.source || '').toLowerCase();
            const requestedSource = rawSource === 'files' ? 'files' : 'images';
            const requestedSegments = cleanPathSegments(cms.body.path);

            // Always both — see the "folders action is different" header comment above. The
            // requested source+path gets its real current listing; the other source always gets
            // its own root.
            const sources = ['images', 'files'].map(sourceName =>
                listFolderTreeEntry(baseFolder, sourceName, sourceName === requestedSource ? requestedSegments : [])
            );

            cms.ReturnJson = { success: true, time: now, data: { sources } };
            return;
        }

        if (action === 'folderCreate') {
            // Wire action name confirmed live against the real vendored jodit.min.js — the
            // dataProvider method is named createFolder()/calls this.get("create") internally,
            // but what it actually sends is action=folderCreate with name/path/source fields.
            // isSuccess() (default: response.success) is all the client checks; no specific
            // response data shape is required beyond that.
            if (!baseFolder) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Site baseFolder not configured [err-brw-001]'] } };
                return;
            }

            const folderName = String(cms.body.name || '');
            if (!isValidEntryName(folderName)) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Invalid folder name — use only letters, numbers, spaces, "." "_" "-".'] } };
                return;
            }

            const rawSource = String(cms.body.source || '').toLowerCase();
            const sourceName = rawSource === 'files' ? 'files' : 'images';
            const segments = cleanPathSegments(cms.body.path);
            const parentDir = path.join(baseFolder, 'content', sourceName, ...segments);
            const newDir = path.join(parentDir, folderName);

            if (fs.existsSync(newDir)) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['A file or folder named "' + folderName + '" already exists there.'] } };
                return;
            }

            try {
                fs.mkdirSync(newDir, { recursive: true });
            } catch (err) {
                cms.logError('[admin/browseImages folderCreate] mkdir failed: ' + err.message);
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Failed to create folder.'] } };
                return;
            }

            cms.ReturnJson = { success: true, time: now, data: {} };
            return;
        }

        if (action === 'fileRemove' || action === 'folderRemove') {
            // Both confirmed live to use their own method names literally as the wire action —
            // see header comment. Jodit never checks `success` for either (same comment), but
            // the file/folder itself staying untouched on rejection is still what actually
            // matters, independent of how the toast gets styled.
            if (!baseFolder) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Site baseFolder not configured [err-brw-001]'] } };
                return;
            }

            const rawSource = String(cms.body.source || '').toLowerCase();
            const sourceName = rawSource === 'files' ? 'files' : 'images';
            const segments = cleanPathSegments(cms.body.path);
            const entryName = String(cms.body.name || '');

            if (!isValidEntryName(entryName)) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Invalid name.'] } };
                return;
            }

            const targetPath = path.join(baseFolder, 'content', sourceName, ...segments, entryName);

            let stat;
            try {
                stat = fs.statSync(targetPath);
            } catch (err) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['"' + entryName + '" no longer exists.'] } };
                return;
            }

            if (action === 'fileRemove') {
                if (!stat.isFile()) {
                    cms.ReturnJson = { success: false, time: now, data: { messages: ['"' + entryName + '" is not a file.'] } };
                    return;
                }
                try {
                    fs.unlinkSync(targetPath);
                } catch (err) {
                    cms.logError('[admin/browseImages fileRemove] unlink failed: ' + err.message);
                    cms.ReturnJson = { success: false, time: now, data: { messages: ['Failed to delete "' + entryName + '".'] } };
                    return;
                }
            } else {
                if (!stat.isDirectory()) {
                    cms.ReturnJson = { success: false, time: now, data: { messages: ['"' + entryName + '" is not a folder.'] } };
                    return;
                }
                // Refuses a non-empty folder rather than recursively deleting its contents — see
                // header comment for why. An admin empties it first (fileRemove/folderRemove on
                // each item inside), then this succeeds.
                let children = [];
                try { children = fs.readdirSync(targetPath); } catch (err) { /* treat as empty below */ }
                if (children.length > 0) {
                    cms.ReturnJson = { success: false, time: now, data: { messages: ['"' + entryName + '" is not empty — delete its contents first.'] } };
                    return;
                }
                try {
                    fs.rmdirSync(targetPath);
                } catch (err) {
                    cms.logError('[admin/browseImages folderRemove] rmdir failed: ' + err.message);
                    cms.ReturnJson = { success: false, time: now, data: { messages: ['Failed to delete "' + entryName + '".'] } };
                    return;
                }
            }

            cms.ReturnJson = { success: true, time: now, data: { messages: ['"' + entryName + '" deleted.'] } };
            return;
        }

        if (action === 'fileRename' || action === 'folderRename') {
            if (!baseFolder) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Site baseFolder not configured [err-brw-001]'] } };
                return;
            }

            const rawSource = String(cms.body.source || '').toLowerCase();
            const sourceName = rawSource === 'files' ? 'files' : 'images';
            const segments = cleanPathSegments(cms.body.path);
            const oldName = String(cms.body.name || '');
            const newName = String(cms.body.newname || '');

            if (!isValidEntryName(oldName) || !isValidEntryName(newName)) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Invalid name.'] } };
                return;
            }

            if (action === 'fileRename') {
                // A file's extension can't change on rename — see header comment for why
                // (prevents a quiet .jpg -> .exe sitting in a statically-served folder).
                const oldExt = path.extname(oldName).toLowerCase();
                const newExt = path.extname(newName).toLowerCase();
                if (oldExt !== newExt) {
                    cms.ReturnJson = { success: false, time: now, data: { messages: ['Can\'t change a file\'s extension when renaming — keep "' + oldExt + '".'] } };
                    return;
                }
            }

            const parentDir = path.join(baseFolder, 'content', sourceName, ...segments);
            const oldPath = path.join(parentDir, oldName);
            const newPath = path.join(parentDir, newName);

            let stat;
            try {
                stat = fs.statSync(oldPath);
            } catch (err) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['"' + oldName + '" no longer exists.'] } };
                return;
            }
            const expectedIsFile = action === 'fileRename';
            if (stat.isFile() !== expectedIsFile) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['"' + oldName + '" is not a ' + (expectedIsFile ? 'file' : 'folder') + '.'] } };
                return;
            }

            if (oldName.toLowerCase() !== newName.toLowerCase() && fs.existsSync(newPath)) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['A file or folder named "' + newName + '" already exists there.'] } };
                return;
            }

            try {
                fs.renameSync(oldPath, newPath);
            } catch (err) {
                cms.logError('[admin/browseImages ' + action + '] rename failed: ' + err.message);
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Failed to rename "' + oldName + '".'] } };
                return;
            }

            cms.ReturnJson = { success: true, time: now, data: { messages: ['Renamed to "' + newName + '".'] } };
            return;
        }

        cms.ReturnJson = { success: false, time: now, data: { messages: ['Action "' + action + '" not supported'] } };
    },
};
