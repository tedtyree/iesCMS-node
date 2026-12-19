// cmsCommon/cmd/admin/browseImages_admin.js
// API Endpoint: POST /runcmd?cmd=admin/browseImages
//
// Backend connector for the Jodit WYSIWYG editor's FileBrowser module — the "Browse" tab that
// appears in the Image-insert dialog once `filebrowser.ajax.url` is configured (see
// admin-editlist.js's Jodit.make() call). Jodit does not read server folders itself; it POSTs a
// single `action` field (plus `path`/`source`/`mods`) to this one URL and expects back one of a
// few specific JSON shapes depending on that action. This fills in #REQ-RICHTEXT-01-06 (deferred
// in PRD.md's Jodit richtext section) — lets an admin pick an image already in content/images/
// (including a subfolder — upvnews's own content/images/ already has real ones: ads/, Home/,
// HowTo/, Photos/, "Photos for Web"/, RollingBanner/) instead of only uploading a brand-new one.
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

// A site's content/images/ can be large (upvnews alone has 5,600+ historical files, per that
// site's own CLAUDE.md) — cap what one browse response returns rather than dumping every
// filename into a single JSON payload. Newest-first by mtime: whatever was uploaded most
// recently is what an admin is almost always looking for.
const MAX_LISTED_FILES = 500;

// Turns whatever path Jodit sends (its own currentPath bookkeeping, forward-slash-separated,
// untrusted client input) into a clean list of path segments: no "..", no ".", no empty
// segments from doubled/leading/trailing slashes. Used both to build the real filesystem path
// (so traversal outside content/images/ is structurally impossible, admin-only endpoint or not)
// and the URL-facing path string Jodit expects back.
function cleanPathSegments(raw) {
    return String(raw || '')
        .split('/')
        .map(s => s.trim())
        .filter(s => s.length > 0 && s !== '.' && s !== '..');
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

        if (action === 'files' || action === 'folders') {
            if (!baseFolder) {
                cms.ReturnJson = { success: false, time: now, data: { messages: ['Site baseFolder not configured [err-brw-001]'] } };
                return;
            }

            const segments = cleanPathSegments(cms.body.path);
            const relPath = segments.join('/'); // '' at root, e.g. "Photos" or "Photos/Sub" below it
            const imagesDir = path.join(baseFolder, 'content', 'images');
            const currentDir = path.join(imagesDir, ...segments);
            const urlPrefix = '/content/images/' + (segments.length ? segments.map(encodeURIComponent).join('/') + '/' : '');

            let dirEntries = [];
            try {
                dirEntries = fs.readdirSync(currentDir, { withFileTypes: true });
            } catch (err) {
                dirEntries = []; // folder doesn't exist (or was removed) - empty listing, not an error
            }

            let files = [];
            let folders = [];

            if (action === 'files') {
                files = dirEntries
                    .filter(e => e.isFile() && IMAGE_EXT_RE.test(e.name))
                    .map(e => {
                        let mtimeMs = 0;
                        try { mtimeMs = fs.statSync(path.join(currentDir, e.name)).mtimeMs; } catch (err) { /* keep 0 */ }
                        return { name: e.name, mtimeMs };
                    })
                    .sort((a, b) => b.mtimeMs - a.mtimeMs)
                    .slice(0, MAX_LISTED_FILES)
                    .map(({ name }) => ({
                        file: name,
                        isImage: true,
                        // See the file-header comment: this sidesteps the gallery thumbnail's
                        // normalizeUrl(baseurl, path, file) re-joining the folder a second time.
                        thumbIsAbsolute: true,
                        thumb: urlPrefix + encodeURIComponent(name),
                    }));
            } else {
                const subfolderNames = dirEntries
                    .filter(e => e.isDirectory())
                    .map(e => e.name)
                    .sort((a, b) => a.localeCompare(b));
                // ".." is not a real directory entry — Jodit's sidebar tree recognizes the
                // literal string ".." specially (walks back up) only if we include it ourselves;
                // only meaningful once we're not already at the images root.
                folders = segments.length ? ['..', ...subfolderNames] : subfolderNames;
            }

            cms.ReturnJson = {
                success: true,
                time: now,
                data: {
                    sources: [
                        {
                            name: 'default',
                            path: relPath,
                            baseurl: urlPrefix,
                            files,
                            folders,
                        },
                    ],
                },
            };
            return;
        }

        cms.ReturnJson = { success: false, time: now, data: { messages: ['Action "' + action + '" not supported'] } };
    },
};
