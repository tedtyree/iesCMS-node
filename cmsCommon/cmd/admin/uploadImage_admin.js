// cmsCommon/cmd/admin/uploadImage_admin.js
// API Endpoint: POST /runcmd?cmd=admin/uploadImage  (multipart/form-data, file field name "file")
//
// Backend for the Jodit WYSIWYG editor's image-upload dialog — wired up in admin-editlist.js's
// "richtext" field type (used by eclass EditFields, e.g. websites/upvnews's
// config/eclass-editclass-classifieds.cfg aText field). Saves the uploaded file into the
// current site's content/images/ folder (already on the static-file allow-list — see root
// CLAUDE.md's "Static File Allow-List") and returns the JSON shape Jodit's Uploader module
// expects, so it can insert the image at the cursor immediately:
//   { success, time, data: { files: [savedName], baseurl: "/content/images/", isImages: [true] } }
//
// This is its own immediate upload, separate from the surrounding edit form's Save button — see
// this site's own CLAUDE.md / the conversation that built this for why that split is necessary
// (the final image URL has to exist before it can be embedded in the richtext field's HTML).
//
// Relies on app.js skipping its generic POST-body buffering for multipart/form-data requests
// (see app.js's "#REQ-UPLOAD-01" comment) — without that, cms.req's stream would already be
// drained/corrupted by the time formidable tries to read it here.

const { Formidable } = require('formidable');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const MAX_FILE_BYTES = 8 * 1024 * 1024; // 8MB
const ALLOWED_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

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
        { name: 'file', description: 'The image file, as multipart/form-data' },
    ],
    handler: async (cms) => {
        const fail = (msg) => {
            cms.ReturnJson = { success: false, time: String(Date.now()), data: { messages: [msg] } };
        };

        const baseFolder = cms.getParamStr('baseFolder', '');
        if (!baseFolder) { return fail('Site baseFolder not configured [err-upl-001]'); }

        const imagesDir = path.join(baseFolder, 'content', 'images');
        if (!fs.existsSync(imagesDir)) { fs.mkdirSync(imagesDir, { recursive: true }); }

        const form = new Formidable({
            uploadDir: imagesDir,
            keepExtensions: true,
            maxFiles: 1,
            maxFileSize: MAX_FILE_BYTES,
            filter: ({ mimetype }) => !mimetype || ALLOWED_MIME.includes(mimetype),
        });

        let files;
        try {
            [, files] = await form.parse(cms.req);
        } catch (err) {
            return fail('Upload failed: ' + err.message + ' [err-upl-002]');
        }

        const uploaded = files.file && files.file[0];
        if (!uploaded) { return fail('No file received (expected field name "file") [err-upl-003]'); }

        const cleanup = () => { try { fs.unlinkSync(uploaded.filepath); } catch (e) { /* already gone */ } };

        const { base, ext } = sanitizeBaseName(uploaded.originalFilename || 'image');
        if (!ALLOWED_EXT.includes(ext)) {
            cleanup();
            return fail('Unsupported file type "' + ext + '" [err-upl-004]');
        }

        // Content-sniff: confirm it's really a decodable image, not just a renamed file — the
        // extension/mimetype checks above only look at client-supplied metadata.
        try {
            await sharp(uploaded.filepath).metadata();
        } catch (err) {
            cleanup();
            return fail('File is not a valid image [err-upl-005]');
        }

        const finalName = uniqueFilename(imagesDir, base, ext);
        try {
            fs.renameSync(uploaded.filepath, path.join(imagesDir, finalName));
        } catch (err) {
            cleanup();
            cms.logError('[admin/uploadImage] rename failed: ' + err.message);
            return fail('Failed to save file [err-upl-006]');
        }

        cms.ReturnJson = {
            success: true,
            time: String(Date.now()),
            data: {
                files: [finalName],
                baseurl: '/content/images/',
                path: '',
                isImages: [true],
            },
        };
    },
};
