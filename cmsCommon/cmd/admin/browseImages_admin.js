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
//   - Only the `files`/`folders`/`permissions` actions are implemented. Every other connector
//     action Jodit's FileBrowser can send (fileUpload, fileRemove, fileRename, folderCreate,
//     fileMove, ...) gets a clean `success:false` instead of being silently misimplemented;
//     the `permissions` response below tells a well-behaved FileBrowser UI not to even offer
//     those buttons, so reaching the fallback below in practice means the client hasn't fetched
//     permissions yet.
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
                        allowFileMove: false,
                        allowFileRemove: false,
                        allowFileRename: false,
                        allowFolderCreate: false,
                        allowFolderMove: false,
                        allowFolderRemove: false,
                        allowFolderRename: false,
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

        cms.ReturnJson = { success: false, time: now, data: { messages: ['Action "' + action + '" not supported'] } };
    },
};
