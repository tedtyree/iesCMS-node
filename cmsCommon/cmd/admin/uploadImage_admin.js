// cmsCommon/cmd/admin/uploadImage_admin.js
// API Endpoint: POST /runcmd?cmd=admin/uploadImage  (multipart/form-data, file field name "file")
//
// Backend for the Jodit WYSIWYG editor's Image AND File upload dialogs — wired up in
// admin-editlist.js's "richtext" field type. One endpoint serves both toolbar buttons; which
// pipeline a given upload goes through is decided by the "source" field in the multipart body
// ("images" or "files"), NOT by the URL (Jodit's Image and File controls share a single global
// `uploader.url`/`filebrowser.ajax.url` per editor instance — confirmed by driving a real headless
// Chrome against the actual vendored jodit.min.js and inspecting the real network requests; there
// is no per-button URL in Jodit's own config surface). admin-editlist.js sets "source" before each
// control's dialog opens by wrapping the public `Jodit.defaultOptions.controls.image/file.popup`
// functions (same "extend, don't replace" technique already used there for the table float
// controls) to call `editor.uploader.setSource('images'|'files')` first.
//
//   source === "files"  -> saved into <site>/content/files/,  broad (non-image) document types
//   anything else       -> saved into <site>/content/images/, image types only (original behavior)
// A caller that never sends "source" at all (none do today, but Jodit's Uploader defaults the
// field to the literal string "default" when nothing set it) falls into the images branch, so
// behavior for every pre-existing call site is unchanged.
//
// *** Uploads into a subfolder (drag-and-drop onto the FileBrowser dialog) ***
// Jodit's Uploader always sends a "path" field too (`pathVariableName`, confirmed in the vendored
// source's sendFiles(): `FormData.append(pathVariableName, t.path)` right alongside "source") —
// and the FileBrowser keeps its OWN internal uploader instance's `.path`/`.source` in sync with
// whatever folder/source is currently open (`initUploader()`'s `state.on(["change.currentPath",
// "change.currentSource"], ...)`). A bug fix, not a new feature: this handler used to read
// "source" but silently ignore "path" entirely, so a drag-and-drop upload while browsing
// content/images/Photos/ (or any subfolder) always landed in content/images/ instead — reported
// live by the person using it, confirmed by tracing the Uploader's own FormData construction.
// Now reads "path" the same way browseImages_admin.js's actions do (cleaned into safe segments,
// traversal structurally impossible) and saves under that subfolder of the resolved source.
//
// The upload is streamed into a scratch folder first (<site>/.tmp-uploads/ — a dot-folder, so
// it's already unreachable over HTTP under the static-file allow-list's Rule 1, see root
// CLAUDE.md) and only moved into its real final folder once the parsed "source" field tells us
// which allowlist/validation to apply and where it belongs. This sidesteps having to guess, while
// formidable is still mid-parse, which folder/limits apply to a file whose own "source" field may
// not have finished parsing yet.
//
// Returns the JSON shape Jodit's Uploader module expects, so it can insert the file/image at the
// cursor immediately:
//   { success, time, data: { files: [savedName], baseurl: "/content/<images|files>/", isImages: [bool] } }
//
// This is its own immediate upload, separate from the surrounding edit form's Save button — see
// this site's own CLAUDE.md / the conversation that built this for why that split is necessary
// (the final URL has to exist before it can be embedded in the richtext field's HTML).
//
// Relies on app.js skipping its generic POST-body buffering for multipart/form-data requests
// (see app.js's "#REQ-UPLOAD-01" comment) — without that, cms.req's stream would already be
// drained/corrupted by the time formidable tries to read it here.

const { Formidable } = require('formidable');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

// Outer, absolute safety net checked by formidable itself while still streaming (applies to
// either branch, before we know which one). The real per-branch limits (image vs. document) are
// enforced afterward, once "source" is known, against the already-saved temp file's actual size.
const MAX_FILE_BYTES_HARD_CAP = 20 * 1024 * 1024; // 20MB

const IMAGE_MAX_BYTES = 8 * 1024 * 1024; // 8MB
const IMAGE_ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
const IMAGE_ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

// Deliberately a plain document allowlist, not "anything goes" — no .html/.svg (can carry script),
// no executables/scripts of any kind. Extend this list if a real, legitimate need comes up.
const FILE_MAX_BYTES = 20 * 1024 * 1024; // 20MB
const FILE_ALLOWED_EXT = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.rtf', '.csv', '.zip'];
const FILE_ALLOWED_MIME = [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'application/rtf', 'text/rtf',
    'text/csv',
    'application/zip', 'application/x-zip-compressed',
];

// Keeps uploaded filenames human-readable (unlike a random hash) and filesystem-safe — strips
// any path separators/traversal and anything outside a conservative charset, regardless of OS
// path semantics (the server may be Linux even when this is developed on Windows).
function sanitizeBaseName(originalName) {
    const ext = path.extname(originalName).toLowerCase();
    let base = originalName.slice(0, originalName.length - ext.length);
    base = base.replace(/[\\/]/g, ' ').replace(/[^A-Za-z0-9 ._-]/g, '').trim();
    if (!base) { base = 'image'; }
    return { base: base.slice(0, 120), ext };
}

// Same traversal-safe path cleaning as browseImages_admin.js's cleanPathSegments() — duplicated
// rather than shared, matching this file's existing precedent (FILE_EXT_RE above is likewise
// its own copy of that file's allowlist) — turns whatever "path" Jodit's Uploader sends
// (untrusted client input) into a clean list of real segments: no "..", no ".", no empty
// segments from doubled/leading/trailing slashes.
function cleanPathSegments(raw) {
    return String(raw || '')
        .split('/')
        .map(s => s.trim())
        .filter(s => s.length > 0 && s !== '.' && s !== '..');
}

// Appends "-2", "-3", ... if the name is already taken, so a second upload of "photo.jpg"
// never silently clobbers an existing, unrelated file of the same name.
function uniqueFilename(dir, base, ext) {
    let name = base + ext;
    let n = 2;
    while (fs.existsSync(path.join(dir, name))) {
        name = base + '-' + n + ext;
        n++;
    }
    return name;
}

module.exports = {
    id: 'admin/uploadImage',
    auth: 'admin',
    params: [
        { name: 'file', description: 'The image/file, as multipart/form-data' },
        { name: 'source', description: '"images" or "files" — picks the destination folder + allowlist. Defaults to images.' },
    ],
    handler: async (cms) => {
        const fail = (msg) => {
            cms.ReturnJson = { success: false, time: String(Date.now()), data: { messages: [msg] } };
        };

        const baseFolder = cms.getParamStr('baseFolder', '');
        if (!baseFolder) { return fail('Site baseFolder not configured [err-upl-001]'); }

        const tmpDir = path.join(baseFolder, '.tmp-uploads');
        if (!fs.existsSync(tmpDir)) { fs.mkdirSync(tmpDir, { recursive: true }); }

        const form = new Formidable({
            uploadDir: tmpDir,
            keepExtensions: true,
            maxFiles: 1,
            maxFileSize: MAX_FILE_BYTES_HARD_CAP,
        });

        let fields, files;
        try {
            [fields, files] = await form.parse(cms.req);
        } catch (err) {
            return fail('Upload failed: ' + err.message + ' [err-upl-002]');
        }

        const uploaded = files.file && files.file[0];
        if (!uploaded) { return fail('No file received (expected field name "file") [err-upl-003]'); }

        const cleanup = () => { try { fs.unlinkSync(uploaded.filepath); } catch (e) { /* already gone */ } };

        const source = (fields.source && fields.source[0] || '').toLowerCase();
        const isFiles = source === 'files';

        const maxBytes = isFiles ? FILE_MAX_BYTES : IMAGE_MAX_BYTES;
        if (uploaded.size > maxBytes) {
            cleanup();
            return fail('File too large (max ' + Math.floor(maxBytes / (1024 * 1024)) + 'MB) [err-upl-007]');
        }

        const { base, ext } = sanitizeBaseName(uploaded.originalFilename || (isFiles ? 'file' : 'image'));
        const allowedExt = isFiles ? FILE_ALLOWED_EXT : IMAGE_ALLOWED_EXT;
        const allowedMime = isFiles ? FILE_ALLOWED_MIME : IMAGE_ALLOWED_MIME;
        if (!allowedExt.includes(ext)) {
            cleanup();
            return fail('Unsupported file type "' + ext + '" [err-upl-004]');
        }
        if (uploaded.mimetype && !allowedMime.includes(uploaded.mimetype)) {
            cleanup();
            return fail('Unsupported file type "' + uploaded.mimetype + '" [err-upl-008]');
        }

        // Content-sniff images: confirm it's really a decodable image, not just a renamed file —
        // the extension/mimetype checks above only look at client-supplied metadata. There's no
        // equivalent deep-content check for the document types in the "files" branch; the
        // extension+mimetype allowlist above is the only gate for those.
        if (!isFiles) {
            try {
                await sharp(uploaded.filepath).metadata();
            } catch (err) {
                cleanup();
                return fail('File is not a valid image [err-upl-005]');
            }
        }

        const destSubdir = isFiles ? 'files' : 'images';
        const segments = cleanPathSegments(fields.path && fields.path[0]);
        const destDir = path.join(baseFolder, 'content', destSubdir, ...segments);
        if (!fs.existsSync(destDir)) { fs.mkdirSync(destDir, { recursive: true }); }

        const finalName = uniqueFilename(destDir, base, ext);
        try {
            fs.renameSync(uploaded.filepath, path.join(destDir, finalName));
        } catch (err) {
            cleanup();
            cms.logError('[admin/uploadImage] rename failed: ' + err.message);
            return fail('Failed to save file [err-upl-006]');
        }

        const urlPrefix = '/content/' + destSubdir + '/' + (segments.length ? segments.map(encodeURIComponent).join('/') + '/' : '');
        cms.ReturnJson = {
            success: true,
            time: String(Date.now()),
            data: {
                files: [finalName],
                baseurl: urlPrefix,
                path: segments.join('/'),
                isImages: [!isFiles],
            },
        };
    },
};
