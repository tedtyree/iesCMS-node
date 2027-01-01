# iesCMS - NodeJS

Super simple content management system (CMS) leveraging NodeJS.

What makes it unique:

- Very easy to install/setup and config a new website
- Each website is contained within its own folder
- Optional .js extensions/engine can be added per website; require/website_<id>.js
- Front-end is very much HTML/CSS/JS ... not a complex proprietary framework
- Tag replacement is built in
- Configs and tag replacement enable single source - for example one menu (html) used on each web page.
- Flex JSON config files make it easy to read and manage the server, system, and each website.
- This CMS is designed to make it easy for a developer/admin to setup and manage simple websites. It is not intended to be all-things-to-all-people or to be a build-your-own-website platform. (Although Claude-AI seems to be very proficient at developing websites in this environment making it easy for a non-technical person to create a website from scratch)

&nbsp;

   NOTE: Uses Flex JSON: https://www.npmjs.com/package/flex-json

NOTE: Each requirement below is given a tag. In the sources code, the tags will be used to identify portions of the code that implement that requirement.

## Case Insensitivity [#REQ-CASEINSENSE-01]

General design rule: iesCMS should be case-insensitive end to end — config keys, tag names,
field/column names, command/endpoint ids — anywhere a human (site builder or admin) types an
identifier by hand [#REQ-CASEINSENSE-01-01]. PostgreSQL itself already forces this for unquoted
identifiers (folds everything to lowercase), and FlexJson's `getStr`/`getNum`/`contains`/`.i()`
already do case-insensitive key lookups to match — the config-file layer is fine. The actual risk
is plain JS object-property access (`obj[key]`), which is always case-sensitive in JavaScript, so
any code pulling a value out of a DB-row object using a name that came from a config file (an
eclass's `PrimaryKey`, a `Field` name, etc.) must either lowercase that name first or fall back to
the lowercased key if the exact-case lookup misses [#REQ-CASEINSENSE-01-02] — don't assume a
config-authored identifier already matches the row object's casing.
- **Known instance fixed** [#REQ-CASEINSENSE-01-03]: `cmsCommon/src/admin-editlist.js`'s
  `ReturnSearch()` looked up `row[SearchConfig.PrimaryKey]` with no lowercase fallback, while the
  column-value lookup a few lines below it already had one (`row[field] !== undefined ? row[field]
  : row[field.toLowerCase()]`). Every eclass whose `PrimaryKey` happened to already be written
  lowercase in its config (`edit-members`: `userid`, `edit-wikipage`: `pageid`) worked fine by
  accident; `eclass-messagelog.cfg`'s `PrimaryKey:"wLogID"` didn't match the real Postgres column
  `wlogid`, so `pk` was always empty and no Message Log row was ever clickable. Fixed both the
  config (`PrimaryKey:"wlogid"`) and the lookup itself (added the same fallback pattern used
  elsewhere in the file) so a future eclass with a mixed-case `PrimaryKey` doesn't silently hit the
  same thing.
- When adding new code that extracts a config-authored field/key name from a DB-row object, follow
  the existing fallback pattern (`row[name] !== undefined ? row[name] : row[name.toLowerCase()]`)
  rather than assuming callers will always write lowercase identifiers in their config.

## Admin Edit Form Field Types — Engine Fixes [#REQ-EDITFORM-01]

`cmsCommon/src/admin-editlist.js` (the shared jQuery eclass list/edit engine used by every
`admin-edit?eclass=...` screen on every site — see `admin-editlist.js`'s `MakeEditRow()`) is a
line-by-line JS port of an older VB/C#-era codebase. Large sections were left as commented-out
reference source during that port, and a few spots that look like real, live JS turned out to
still carry untranslated syntax or stub bodies — broken for *every* eclass/site using that field
`Type`, not just one admin page, so each was fixed at the engine level rather than patched per
page [#REQ-EDITFORM-01-01].

- **Dropdown fields (`Type:list`, `lkup`, `class`, and every `list-status`/`list-yesno`/etc. alias)
  were non-functional, not just mis-labeled** [#REQ-EDITFORM-01-02] — three separate bugs stacked:
  1. `case "list", "lkup", "class":` — a comma inside one `case` label is a JS comma-expression,
     not multiple alternatives, so this only ever matched `"class"`; `"list"`/`"lkup"` fell through
     to `default:` (the "INVALID TYPE" message). Fixed by stacking proper separate `case` labels
     (the same pattern already used correctly a few lines above for `list-status`/`list-status3`).
  2. Even reached, it called `fAddDDown(dField2, sOpts, nWidth)` where `sOpts` is a plain
     comma-separated **string** (e.g. `"Active,Inactive,Deleted"`, optionally `"value:Label"`
     pairs, e.g. `list-viewlevels1`'s `"7:Hidden (Admin Only),3:Members Only,..."`), but
     `fAddDDown` expected an **array** of `{value,text}` objects — `sOpts.length`/`sOpts[i].value`
     against a string produced garbage. Added `ParseOptsString()` to convert the string format
     into the array `fAddDDown` needs, handling both the plain and `value:label` forms.
  3. The real-world call path (`GenForm()` → `MakeEditRow(..., true)` — the only live call site;
     a second call site exists only inside the dead VB-syntax block) always took the
     `useFormContent` branch, which called `GenerateOpts2()` — a no-op stub
     (`debugger; return [{}];`) — and then discarded the `<select>` HTML `fAddDDown` returned
     without ever appending it to the row's output, and without closing the `<td>`/`<tr>` tags it
     had opened, corrupting every row rendered after it in the same form. Replaced the whole
     branch with a direct, always-taken path: build the options array, call `fAddDDown` (now also
     given the field's current value so it marks the matching `<option>` as `selected`,
     case-insensitively per `#REQ-CASEINSENSE-01`), and append + close the row properly.
  - Everywhere a `Status`/`Template`/similar dropdown appears on any site's Users, Pages, Message
    Log, or Galleries screen was affected by this; all now render and pre-select correctly.
- **`fAddHid()` (`Type:hidden`) was a literal stub** [#REQ-EDITFORM-01-03] — `return "fAddHid";`,
  so hidden fields rendered the bare text "fAddHid" into the page instead of a real
  `<input type="hidden">`, and the value was never submitted on save. Live and broken for
  `edit-members`'s `SiteID` field and `edit-galleries`'s `WorldID` field. Fixed to actually render
  `<input type='hidden' id='...' name='...' value='...'>`.
- **`Type:richtext` had never been ported — it only existed inside a commented-out VB block**
  [#REQ-EDITFORM-01-04], used by `edit-wikipage`'s `WikiHTML` (page content) and
  `messagelog`'s `Comments`. The CKEditor upgrade/downgrade machinery it was designed to hook into
  was already fully implemented and present (`SetItem()` converts any `<textarea id="rt_...">`
  into a CKEditor instance after the form renders; `SaveItem()` reads `.getData()` back out of it
  before the form serializes) — it had simply never had a live `case` to produce that `rt_`-prefixed
  textarea in the first place. Implemented it, with one deliberate deviation from the old dead
  code: the textarea's `id` is `rt_fld<Field>` (so the CKEditor-upgrade hook finds it) but its
  `name` stays `fld<Field>` (not `rt_fld<Field>`) — `saveRecord_admin.js` looks up
  `body['fld' + fieldName]` exactly, so keeping the old code's single `rt_fld<Field>` id-and-name
  would have rendered and edited fine but **silently failed to save** (posted under a key the
  server never looks for).
- **`Type:params` reworked into a real, generically-useful feature** [#REQ-EDITFORM-01-05] — this
  type's old case body (never actually used by any eclass) called a nonexistent `Replace()` and
  VB `&` string concatenation, assuming a pipe-delimited value format that doesn't match how any
  real column is written. The real need: `messagelog.Params` (and potentially other sites'
  JSON-text columns) holds the raw submitted form data as a JSON-text blob — `SaveFormToLog()` in
  `iesCommon.js` always writes it via `JSON.stringify(formData)`, so it's reliably strict JSON, not
  the pipe-delimited format the old code assumed. Reworked `Type:params` into a read-only
  key/value display: parses the column with `JSON.parse()` (consistent with the same codebase's
  existing precedent for the analogous `extra` JSONB blob, which also just uses `JSON.parse()` —
  no FlexJson involved, since FlexJson has no browser bundle and isn't loaded client-side anywhere)
  wrapped in try/catch, falling back to escaped raw text for any non-JSON legacy/migrated row:
  renders no `name` attribute, so it's simply absent from the posted form and the save handler
  (which already skips any field not present in the post body) leaves the stored value untouched —
  there was never a reason to let an admin hand-edit a public form submission's raw JSON anyway.
  Wired into `eclass-messagelog.cfg` (`Field:Params,Type:params,Flags:l`) so the admin can finally
  see the actual submitted message (previously only visible via a direct DB query), and reusable by
  any other eclass with a similar JSON-text blob column — the key set it displays is whatever keys
  are actually present, not hardcoded to any particular form's field names, so it works for any
  site's contact-form shape, not just `un0`'s.
- **Not fixed — flagged only, not a regression** [#REQ-EDITFORM-01-06]: `list-templates` and the
  generic `plist-<Name>` mechanism (`edit-wikipage`'s `Template`/`MinViewLevel`/`MinEditLevel`
  fields) were never implemented in the Node port at all — the only "implementation" anywhere in
  the codebase is dead C#-syntax reference source in `iesCommon.js` (`public string
  MakeEditRow(...)`, `DirectoryInfo`, etc. — not valid JS, never executed). Porting this is a new
  feature, not a bug fix; left alone pending a separate decision.
- **Correction to #REQ-EDITFORM-01-04, 2026-12-17** [#REQ-EDITFORM-01-07]: "the CKEditor
  upgrade/downgrade machinery ... was already fully implemented and present" was only half true.
  The JS calls (`CKEDITOR.replace()`, `CKEDITOR.instances[...]`) were real and correctly wired, but
  the actual CKEditor/CKFinder library files were never migrated into this codebase at all — no
  `ckeditor/` or `ckfinder/` folder exists anywhere in the repo; every admin layout template's
  `<script src="/ckeditor/ckeditor.js">` etc. 404s. The call was wrapped in `try/catch`, so the
  failure was silent: a `richtext` field has quietly degraded to a plain `<textarea>`, with no
  visible error, since this was first written. Replaced entirely with Jodit — see
  `#REQ-RICHTEXT-01` below.
- **New bug found/fixed, 2026-12-17** [#REQ-EDITFORM-01-08]: `GenForm()` reads a global
  `gUserEntersNewKey` to decide whether to hide/default a `Flags:p` (primary key) field when
  adding a new record — but nothing anywhere declared or assigned it, so clicking "Add" on any
  eclass whose `EditFields` uses the `p` flag threw `ReferenceError: gUserEntersNewKey is not
  defined` mid-render, leaving the edit form stuck on "Loading" forever. Dormant since every
  existing `cmsCommon/config/eclass-*.cfg` avoided the `p` flag entirely; first surfaced by
  `websites/upvnews/config/eclass-editclass-classifieds.cfg`, the first eclass to use it (on its
  `ObjID` field). Fixed in two places: the `editlist-info` cmd handler (`require/iesCommon.js`)
  now includes `UserEntersNewKey` in its response, and `admin-editlist.js`'s `SetHeader()` sets
  `gUserEntersNewKey` from it (default `true`, matching `saveRecord_admin.js`'s own default).
- **New bug found/fixed, 2026-12-17** [#REQ-EDITFORM-01-09]: a `SearchList` column's `l` flag is
  what makes that column's cell a clickable link to open the record (`ReturnSearch()` in
  `admin-editlist.js`). The check was `k.Flags.toLowerCase().indexOf('l')>0` — strictly *greater
  than* zero — so `Flags:"l"` alone never worked (the `l` sits at index 0); it only ever worked
  when paired with another flag first, e.g. `Flags:"sl"`, by lucky convention rather than by
  design. Every existing `cmsCommon/config/eclass-*.cfg` happened to always pair it that way, so
  this went unnoticed until `websites/upvnews/config/eclass-editclass-classifieds.cfg` was built
  with no `l` flag on any `SearchList` column at all, and there was no way to open a record from
  the list. Fixed the check to `indexOf('l')>=0` so a bare `Flags:"l"` now works too; existing
  `"sl"`-style flags are unaffected.
- **New bug found/fixed, 2026-12-17** [#REQ-EDITFORM-01-10]: a new record's fields never
  pre-populated from the eclass config's `Defaults` — `SetItem()` called `GenForm(sData.editfields,
  sData.data, sData.PrimaryKey, sData.id, {})` with a **hardcoded empty object** as the defaults
  argument (there was even a `// FUTURE: pass defaults from eclass*.cfg` comment sitting right next
  to it). `GenerateJsonRecord` (`require/iesCommon.js`) didn't send `Defaults` to the browser at
  all, so even a populated `Defaults` block in any eclass file was silently inert — a second,
  independent bug, same symptom. Fixed both ends: `GenerateJsonRecord` now adds
  `this.editlistj.i("Defaults")` to its response as `defaults`, and `SetItem()` passes
  `sData.defaults || {}` instead of `{}` — `GenForm()`'s own default-matching logic (keyed, case-
  insensitive, by field name) was already correct and needed no change once it actually received
  real data.
- **New feature ported, 2026-12-17** [#REQ-EDITFORM-01-11]: a config-driven dropdown mechanism —
  a field whose `Type` is `plist-<name>` (e.g. `plist-status`) gets its option list from that same
  eclass file's own top-level `<name>`-prefixed key (a comma-separated string of `value` or
  `value:label` pairs, e.g. `plist-status:"Draft,Active,Archived"` or
  `plist-atype:"Legal:Legal Ads,Jobs,RealEstate:Real Estate"`). This revises `#REQ-EDITFORM-01-06`,
  which flagged `plist-<Name>` as unported and left it alone: the actual shape needed was
  recovered from the old (.NET-era) CMS's real `EditClass-Classifieds` record (migrated data,
  `jobjects.extra`, confirmed via direct inspection of the still-present old Docker DB — see root
  `CLAUDE.md`'s "Secrets Setup" section for the current local dev DB) rather than guessed, and
  turned out to already match the comma-separated `value`/`value:label` format `ParseOptsString()`
  (added by `#REQ-EDITFORM-01-02`) already parses for `Type:list`/`lkup`/`class` — so this reuses
  that exact rendering path rather than introducing a second dropdown implementation. Two-sided
  fix: `GenerateJsonRecord` resolves any `plist-<name>` field's options server-side (so the
  client never needs the raw eclass file) and attaches them to that field definition as
  `Options`; `admin-editlist.js`'s `MakeEditRow()` detects the `plist-` prefix, reads `aFlds.Options`
  into `sOpts`, and falls through into the same `sFieldType="list"` path the hardcoded
  `list-status`/etc. aliases already use. First exercised by
  `websites/upvnews/config/eclass-editclass-classifieds.cfg`'s `aType`/`Status` fields.
- **Bug fix, 2026-12-17** [#REQ-EDITFORM-01-12]: the admin edit-list Search box and History
  checkbox had no effect on any eclass screen, for two independent reasons, both fixed:
  1. **Field-name mismatch**: `cmsCommon/pages/admin-edit-wide.cfg`'s search/history inputs were
     named `fltSearch`/`fltHistory`, but `GenerateJsonData()` reads `FormOrUrlParam("search")` /
     `FormOrUrlParam("history")` — the posted field names never matched what the backend looked
     for, so both were silently ignored. Renamed to `search`/`history` (the `id` attributes, used
     by `admin-editlist.js`'s jQuery selectors, were left unchanged). The same `fltHistory` naming
     bug existed in `cmsCommon/pages/admin-editlist-wide.cfg` (the page `admin-edit.cfg?eclass=...`
     renders — e.g. the Users screen at `admin-edit?eclass=edit-members`) and was fixed there too.
  2. **`toBool()` dead code**, `require/iesCommon.js`: `typeof null` is always the string
     `"object"` in JavaScript, never `"null"` — so `toBool()`'s `case "null": return nDefault;`
     branch could never execute. When the History param was absent (checkbox unchecked, or any
     other missing/optional boolean param read via `toBool()`), the value fell through to
     `default: return true`, i.e. a missing value was silently treated as `true` instead of the
     caller's default. For `historyFlag` specifically this meant Archived records always showed,
     regardless of the checkbox. Fixed by checking `sObj === null || sObj === undefined` before
     the `typeof` switch instead of relying on the unreachable case label.
  Once search actually reached the server (after fix 1), two further Postgres-specific bugs in
  `MakeSearch()` surfaced and were fixed in the same pass:
  3. `LIKE` against a non-text column (e.g. `ObjID` bigint, `aDate` timestamp) raises
     `operator does not exist: bigint ~~ unknown` in Postgres — unlike the old SQL Server-era
     system, which allowed this. Fixed by casting every searched column to text:
     `col::text LIKE ...`.
  4. Postgres's `LIKE` is case-sensitive by default (the old system's collation was not), so a
     search for `"GREEN"` would never match a stored `"Green ..."` value. Switched to Postgres's
     `ILIKE` for a case-insensitive match, consistent with "PostgreSQL only" (see root CLAUDE.md).
  All four verified end-to-end against the real local DB (test rows per status, both the
  Classifieds and Users/`edit-members` eclass screens) before being reported as fixed.

## Admin Richtext Editor — Jodit WYSIWYG + Image Upload [#REQ-RICHTEXT-01]

Replaces the dead CKEditor/CKFinder wiring described in `#REQ-EDITFORM-01-07` with a real,
working WYSIWYG editor and image-upload pipeline for any eclass's `Type:richtext` field, on any
site — not site-specific, despite being first exercised by
`websites/upvnews/config/eclass-editclass-classifieds.cfg`'s `aText` field.

- **Editor: Jodit 4.22.3, MIT-licensed** [#REQ-RICHTEXT-01-01] — chosen over continuing with
  CKEditor (would mean sourcing/vendoring a real CKEditor+CKFinder build, and CKFinder itself is
  commercial) and over the already-vendored-but-unused `cmsCommon/src/vendor/tinymce/` (TinyMCE is
  also free/MIT-core, but Jodit is lighter and has no jQuery/other runtime dependency). Vendored at
  `cmsCommon/src/vendor/jodit/` (`jodit.min.js`, `jodit.min.css`, `LICENSE.txt`), loaded via
  `<script>`/`<link>` tags in `layout_admin.cfg` and `layout_admin_vue.cfg`, replacing the old
  (404ing) ckeditor/ckfinder/ckconfig tags there.
- **Instance lifecycle** [#REQ-RICHTEXT-01-02] — `admin-editlist.js`'s `SetItem()` / `SaveItem()` /
  `CancelEdit()` create, read, and destroy Jodit instances (`Jodit.make()`, `.value` get/set,
  `.destruct()`) for every `rt_`-prefixed textarea, tracked in a local `joditInstances` map keyed by
  textarea id — not via `Jodit.instances`, whose internal key format isn't documented.
- **Image insertion is immediate, not bundled with the form's Save** [#REQ-RICHTEXT-01-03] — Jodit's
  built-in `Uploader` module uploads a single file the moment it's picked in the toolbar's Image
  dialog (its own AJAX round-trip, independent of the surrounding edit form entirely) and inserts
  the returned URL into the document right then. By the time the admin clicks the form's own Save
  button, the richtext field's HTML already contains the final image URL(s) — nothing
  image-related happens at form-save time. (This also means an image uploaded this way and then
  left in place by a cancelled/abandoned form edit stays on disk, unreferenced — no cleanup job
  exists for that yet.)
- **Backend: `cmsCommon/cmd/admin/uploadImage_admin.js`** (`admin/uploadImage`, `auth:'admin'`)
  [#REQ-RICHTEXT-01-04] — parses the multipart upload with `formidable`; saves into the
  *requesting* site's own `content/images/` folder (`cms.getParamStr('baseFolder') +
  '/content/images'`, already on the static-file allow-list, so no new serving path was needed);
  content-sniffs the saved file with `sharp` (already a dependency) to confirm it's a real,
  decodable image rather than trusting the client-supplied extension/mimetype; sanitizes the
  filename (strips path separators/traversal, restricted charset) and de-duplicates it
  (`name-2.ext`, `name-3.ext`, ...) instead of silently overwriting an existing file of the same
  name; responds with the JSON shape Jodit's `Uploader` expects:
  `{ success, time, data: { files: [savedName], baseurl: "/content/images/", isImages: [true] } }`.
- **New dependency: `formidable` (MIT)** [#REQ-RICHTEXT-01-05] — the only library in this codebase
  that parses `multipart/form-data` bodies; nothing else did this before. Deliberately not a
  hand-rolled multipart parser — multipart parsing has enough edge cases that a well-tested library
  was judged the safer choice, discussed with and approved by the site owner given the added
  `npm install` step this now requires on deploy (previously, every platform change here only
  needed a file copy + `pm2 restart`).
- **Prerequisite platform fix, `app.js`** [#REQ-UPLOAD-01] — `app.js` previously buffered and
  attempted to JSON/URL-decode the *entire* body of every `POST`/`PATCH` request, unconditionally,
  before any routing happened. That ran even for a multipart upload: it fully drained `cms.req`'s
  stream (leaving nothing for `formidable` to read downstream in the cmd handler) and would have
  corrupted binary file bytes by round-tripping them through a UTF-8 string decode
  [#REQ-UPLOAD-01-01]. Fixed by skipping that buffering step specifically when the request's
  `Content-Type` is `multipart/form-data` (checked via `cms.req.headers['content-type']`), leaving
  the raw stream untouched for a handler to consume directly via `formidable`. Nothing previously
  parsed a multipart body out of `cms.body`/`cms.bodyText` anyway, so this changes no existing
  behavior for any other request [#REQ-UPLOAD-01-02]. This is shared, per-request logic in `app.js`
  itself — the single most central file in the platform — so any future multipart-consuming
  handler, on any site, benefits from this same fix with no further changes needed.
- **Implemented** [#REQ-RICHTEXT-01-06]: "browse already-uploaded images" — Jodit's `FileBrowser`
  module, the free-tier equivalent of the old CKFinder "Browse Server" button, backed by
  `cmsCommon/cmd/admin/browseImages_admin.js` (`admin/browseImages`). `FileBrowser`'s expected
  backend response contract is NOT reliably documented anywhere (confirmed against Jodit's own
  docs site, which contradicts itself on action names/response shapes across pages/versions) — it
  was reverse-engineered directly from the vendored `jodit.min.js` build itself; see that file's
  own header comment for the exact response-shape gotchas (`sources` must be an array, `.files`
  entries are objects not parallel arrays, three different inconsistent readers of
  `source.path`/`baseurl`, etc.).
- **Image vs. File — separate backend folders** [#REQ-RICHTEXT-01-07]: Jodit's Image and File
  toolbar controls share exactly one global `uploader.url`/`filebrowser.ajax.url` per editor
  instance — there's no per-button backend URL anywhere in Jodit's own config surface (confirmed
  by driving a real headless Chrome against the actual vendored `jodit.min.js` and inspecting the
  real network requests: with no further setup, both buttons send an identical, indistinguishable
  request). Originally this meant the File button's Browse tab could only ever show
  `content/images/`, filtered to image extensions, and its Upload tab rejected any non-image file
  outright — the File button was effectively unusable for its own purpose.
  - **Fix**: Jodit does send one field that genuinely differs per button once nudged —
    `state.onlyImages` on the FileBrowser, which Jodit itself sets correctly (true for Image,
    false for File) before either dialog opens, but which it only ever uses to filter the
    already-fetched file list client-side, never to pick a folder or route an upload.
    `admin-editlist.js`'s `ensureJoditFileSourceControls()` wraps the public
    `Jodit.defaultOptions.controls.image/file.popup` functions (same "extend, don't replace"
    technique as `ensureJoditTableFloatControls()`, calling the original function unchanged) to
    set `editor.uploader.setSource('images'|'files')` before delegating — this is what
    `uploadImage_admin.js` reads as the multipart `source` field. `ensureJoditFileBrowserSourceHook()`
    listens for `beforeOpen` on `editor.filebrowser` (also a real, public, cached getter) and sets
    `state.currentSource` from `state.onlyImages` right before the Browse dialog's own AJAX
    request goes out — this is what `browseImages_admin.js` reads as `source`. Both were verified
    end-to-end against real captured network requests (a throwaway headless-Chrome harness against
    the real vendored `jodit.min.js`), not just read from the vendored source.
  - `source === "files"` routes to `<site>/content/files/`, with its own allowlist (pdf, doc(x),
    xls(x), ppt(x), txt, rtf, csv, zip — deliberately no `.html`/`.svg`/executables) and its own
    20MB cap; anything else (including no `source` at all, for backward compatibility with any
    future caller that doesn't set it) keeps the original `content/images/` behavior unchanged
    (image extensions only, 8MB cap, `sharp`-decoded to confirm it's a real image). The upload is
    streamed into a scratch `.tmp-uploads/` folder first (a dot-folder, already unreachable over
    HTTP under the static-file allow-list) and only moved into its real folder once the parsed
    `source` field says which allowlist/destination applies — avoids any assumption about whether
    the "source" field or the file part arrives first in the multipart body.
  - **Known residual side effect**: merely accessing `editor.filebrowser` (even just to attach the
    `beforeOpen` listener, before ever calling `.open()`) was confirmed to fire one real,
    read-only AJAX "files" listing request as a side effect of Jodit constructing its FileBrowser
    plugin — nothing to do with this fix, an internal Jodit behavior. `ensureJoditFileBrowserSourceHook()`
    is therefore deliberately NOT called right after `Jodit.make()`, but lazily from inside the
    wrapped popup functions, guarded by `__fileBrowserSourceHookAttached` — this bounds the cost to
    one harmless extra listing call per richtext field actually clicked into (not per form load),
    rather than one per field on every single form load regardless of use.
- **Standalone "Files & Images" launcher** [#REQ-RICHTEXT-01-08]: the admin dashboard tile
  (`cmsCommon/pages/admin.cfg`) and the sidebar nav item that appears on nearly every admin page
  (`cmsCommon/templates/menu_admin.cfg`, via `[[menu:admin]]`) both called `FileBrowse('~none','')`
  — a function defined in `admin-editlist.js` (loaded only on record-edit pages, so most admin
  pages got `FileBrowse is not defined`) whose body instantiates `new CKFinder()`, a commercial
  library never vendored here. 100% dead on every admin page, not a regression from this work.
  - **Fix**: new `cmsCommon/src/admin-filebrowser-launch.js`, loaded on every admin template
    (`layout_admin.cfg`, `layout_admin_dashboard.cfg` — which previously loaded neither Jodit nor
    admin-editlist.js at all — and `layout_admin_vue.cfg`). Builds one hidden Jodit instance
    (`Jodit.make()` on a `display:none` host, never shown) purely to reach its `.filebrowser`/
    `.uploader`, and exposes `BrowseMedia()`, which both call sites now use instead of the dead
    `FileBrowse()`. Confirmed live (headless Chrome against the real vendored `jodit.min.js`) that
    a hidden host still produces a fully working dialog — no toolbar/editable area ever needs to
    render.
  - **Both sources in one dialog, via Jodit's own native tree sidebar** — not two separate links.
    Confirmed live that the sidebar/tree panel (`showFoldersPanel:true` by default) renders every
    entry in `browseImages_admin.js`'s `folders` action response as its own independently
    navigable group, and that this is the *same* `folders` action already used for ordinary
    subfolder clicks (there's no separate "tree" action string, despite the internal dataProvider
    method being named `tree()`). So `folders` was changed to always return **both** "images" and
    "files" as entries — the one matching the request gets its real current path; the other
    always gets its own root — confirmed live that switching between them via the sidebar
    (clicking a subfolder under either group) correctly updates `state.currentSource` and
    re-fetches the right folder. The `files` action (main grid) is unchanged — still strictly
    scoped to one source per call, so the grid never mixes images and documents.
  - **Correction, found after deploying this to a real site**: the tree only renders actual
    subfolders as clickable nodes — the "images"/"files" group labels themselves aren't clickable
    in this build. The first version of this feature only mitigated that by opening pre-set to
    "images" and assuming admins could still reach "files" by clicking one of its subfolders — but
    a real site's `content/images/`/`content/files/` are normally flat, with no subfolders at
    all, so there was often nothing under either group to click at all: "the two options show
    up... but they are not clickable. I am stuck in just one folder" (the person this was built
    for, after deploying it). Investigated whether Jodit has its own answer: the tree's
    `openFolder.filebrowser` handler special-cases a folder literally named `"."` to mean "this
    source's root," but hardcodes the result to Jodit's own internal default source name
    regardless of which group's `"."` was clicked — can't target a *specific* source reliably,
    dead end. **Fixed** in `admin-filebrowser-launch.js` by making the group labels clickable
    ourselves, bypassing Jodit's tree click-handling entirely: one delegated click listener on
    `jodit.filebrowser.tree.container` (a stable node — confirmed in the vendored source that only
    its children get replaced on re-render, so the listener survives every source/folder switch)
    reads the clicked label's own text and writes directly to `jodit.filebrowser.state.currentPath`/
    `.currentSource` — the same reactive `state` object the richtext Image/File buttons' own
    `beforeOpen` hook already writes to. Confirmed live, with zero subfolders in either source
    (matching the real failure), that clicking "files" then "images" correctly round-trips. A
    one-time injected stylesheet rule (`cursor:pointer` + hover underline) makes the labels look
    clickable too — plain unstyled text being indistinguishable from a static label is likely why
    this didn't get caught before shipping the first version.
  - **Found along the way, not a regression**: Jodit's `permissions` check is sent as a plain GET
    request, not POST like every other action — harmless for the real platform (`CmdDispatch()` in
    `require/iesCommon.js` already falls back to the URL querystring for `cmd`, and
    `browseImages_admin.js` already reads `action` via `cms.body.action || cms.urlParam('action','')`),
    but broke every early throwaway test mock until this was accounted for.
  - **Known, deliberately-unfixed cosmetic bug, found while testing subfolder navigation live for
    the first time ever** (the file's own header comment already warned this was unverified):
    `fileURL` — a *different* getter than the one already fixed for thumbnails — double-counts the
    subfolder path in each grid item's `href`/`data-url` (e.g. `.../Contracts/Contracts/x.pdf`
    one level deep). Has an identical fix available (`fileIsAbsolute`/`file`, mirroring
    `thumbIsAbsolute`/`thumb`), not applied: `.file` is also read as a bare filename by other
    vendored code paths, and there wasn't time to confirm overloading it with a full URL is safe
    everywhere. Low impact: the reachable select flow (double-click) already builds its own URL as
    `baseurl + filename` directly, bypassing this getter entirely — only the markup is wrong.
- **Folder creation** [#REQ-RICHTEXT-01-09]: `allowFolderCreate` was deliberately `false` (the
  "Add folder" button's visibility is gated client-side by `canI("FolderCreate")`, which only
  creates the button at all when the permission is true — confirmed in the vendored source, not
  a timing/race issue as first suspected), since only `files`/`folders`/`permissions` had real
  implementations. Requested by the site owner after deploying #REQ-RICHTEXT-01-08 and finding no
  way to create a subfolder. **Implemented**: `allowFolderCreate: true`, plus a new `folderCreate`
  action in `browseImages_admin.js`. Its wire shape is nowhere near what the dataProvider method
  names suggest (the method is `createFolder()`, internally calling `this.get("create")`) —
  confirmed live, by calling `dataProvider.createFolder(name, path, source)` against a logging
  mock, that the real POST body is `action=folderCreate&source=...&path=...&name=...`; same
  lesson as the `folders`/`folder` action-name mismatch in #REQ-RICHTEXT-01-08, logged in that
  file's own header comment for the next person who assumes an internal name is the wire name.
  New folder names get real validation (`isValidFolderName()`): letters/digits/space/`._-` only,
  no path separators of either kind (blocks traversal outright, not just via `".."`), `120` char
  cap, rejects `.`/`..`/empty — same conservative-allowlist philosophy as the upload path's own
  filename sanitization. Rejects if a file or folder of that name already exists there, rather
  than silently overwriting. Confirmed end-to-end against the real handler, including through
  Jodit's own actual "Add folder" → "Create directory" prompt dialog (not just a direct
  `dataProvider` call): folder created on disk at the correct path, tree auto-refreshed to show
  it immediately. Rename/remove were left unimplemented/`false` at the time, flagged as a
  materially bigger surface than create — see #REQ-RICHTEXT-01-10 below, where they were built.
  `move` is still deliberately deferred.
- **Rename and remove** [#REQ-RICHTEXT-01-10]: requested as a follow-up ("they seem important"),
  with `move` explicitly flagged for later rather than attempted now — a materially bigger
  surface (two sources/locations involved per call, not one). `allowFileRemove`/
  `allowFolderRemove`/`allowFileRename`/`allowFolderRename` flipped to `true`; four new actions in
  `browseImages_admin.js`: `fileRemove`, `folderRemove`, `fileRename`, `folderRename`.
  - Confirmed live (calling each `dataProvider` method directly against a logging mock, same
    methodology as `folderCreate`) that these four, unlike `folderCreate`, use their own method
    names literally as the wire action: `action=fileRemove`/`folderRemove` with `path`/`name`/
    `source`; `action=fileRename`/`folderRename` with those plus `newname`.
  - **Found along the way**: Jodit's own UI never checks `success`/calls `isSuccess()` for any of
    these four — `deleteFile()`/`__remove()`/`__rename()` in the vendored source resolve with
    `getMessage(response)` unconditionally and always reload the listing after, regardless of
    what we return. So a rejection's message text still shows, but as a "success" toast (green,
    not red) — a confirmed Jodit-side cosmetic limitation, not fixable from this file. What still
    matters and is still guaranteed: the file/folder itself is genuinely untouched on rejection.
  - **Rename can't change a file's extension** (new name must end in the same extension,
    case-insensitively) — otherwise a `.jpg` quietly becomes a `.exe` sitting in a
    statically-served folder. Both file and folder new-names get the same charset validation as
    `folderCreate` (`isValidEntryName()`, generalized from that action's own validator), and
    can't collide with an existing entry.
  - **`folderRemove` refuses a non-empty folder** rather than recursively deleting its contents —
    Jodit's own "Are you sure?" confirm gives no indication of what's inside; one click destroying
    an entire nested tree behind that little warning was judged too easy to trigger by accident.
    An admin empties it first (one `fileRemove`/`folderRemove` per item), then this succeeds.
  - Confirmed end-to-end through Jodit's own real UI, not just direct `dataProvider` calls: the
    tree item's own pencil ("Rename") button → Jodit's real prompt dialog → typed new name → OK →
    folder renamed on disk, tree refreshed; then the same item's trash ("Remove") button →
    Jodit's real "Delete"/"Are you sure?" confirm → "Yes" → folder deleted on disk, tree
    refreshed. Also directly verified: non-empty-folder removal rejected, extension-change
    rejected, name collisions rejected (both file-vs-file and folder rename), type mismatches
    (fileRemove on a folder, etc.) rejected, path-traversal attempts in a name rejected,
    nonexistent-target renames/removes rejected — all with the real file/folder left untouched.
- **Bug fix: drag-and-drop upload into a subfolder landed in the source's root instead**
  [#REQ-RICHTEXT-01-11]. Reported live after deploying the rename/remove work. Root cause:
  `uploadImage_admin.js` read the multipart body's `source` field but never read its `path`
  field — always saved to `content/<images|files>/` directly, regardless of which subfolder was
  open. Jodit's Uploader always sends `path` too (confirmed in the vendored `sendFiles()`:
  `FormData.append(pathVariableName, t.path)` right alongside `source`), and the FileBrowser's
  own drag-and-drop uploader instance (a separate Uploader from the toolbar Image/File buttons'
  own one — see `initUploader()`) keeps its `.path`/`.source` in sync with whatever folder/source
  is currently open via a `state.on(["change.currentPath","change.currentSource"], ...)`
  listener — so the correct subfolder was always being sent, the backend just ignored it. Fixed
  by reading `path` the same way `browseImages_admin.js`'s actions already do (cleaned into safe
  segments via a duplicated `cleanPathSegments()`, traversal structurally impossible) and saving
  under that subfolder of the resolved source. Confirmed end-to-end with a real drag-and-drop —
  not a shortcut: navigated into a real subfolder via the tree, constructed an actual `File` +
  `DataTransfer` + `DragEvent('drop', {dataTransfer})` in-page and dispatched it on
  `filebrowser.browser` (the exact element Jodit binds drag-and-drop to), confirmed the upload
  landed on disk inside that subfolder, not the root.
- **Bug fix: "Files & Images" sidebar link only worked from the dashboard** [#REQ-RICHTEXT-01-12].
  `[[menu:admin]]`'s sidebar (and its "Files & Images" link) actually renders via
  `[[subpage:admin-shell]]`, included by **four** templates total — `layout_admin.cfg`,
  `layout_admin_dashboard.cfg`, `layout_admin_vue.cfg`, and `layout_admin_utility.cfg` (used by
  `admin-edit.cfg`, i.e. the "Pages" and "Users" screens reachable from that same sidebar).
  #REQ-RICHTEXT-01-08 only added the `admin-filebrowser-launch.js` script tag to the first three —
  missed that `layout_admin_utility.cfg` renders the identical sidebar too, so the link appeared
  there (same shared markup) but called a function that was never loaded, silently doing nothing.
  Fixed by adding the same script tag there. `.cfg` templates are mtime-cache-checked per request
  (see root CLAUDE.md's "Site Config Loading"), so this took effect with no server restart.

## DB Row → FlexJson Conversion: Date/Timestamp Columns [#REQ-DBJSON-01]

Every query result, for every table on every site, is converted from a raw `pg` row object into
a FlexJson row by `BuildJSON()` in `require/iesDB/iesDataReaderClass.js` — not specific to Message
Log or any one eclass. `node-postgres` returns `timestamp`/`date` columns as native JS `Date`
objects, and `FlexJson.add(value, key)` cannot serialize a `Date` (it has no enumerable own
properties, so it's neither a usable primitive nor something `FlexJson.FromNative` can convert —
the canonical `flex-json` library doesn't special-case `Date` either, see its `FromNative`/
`FromNativeObject`). The existing code already threw and caught this
(`catch { newJ.add(new FlexJson("null"), k); } //Invalid date values throw an error. Here we
ignore it and use NULL.`) — meaning **any timestamp column, on any table, was always silently
rendered as `null`/blank**, not a new regression. First noticed via Message Log's `SubmitDate`
being blank in both the list and the opened-record form [#REQ-DBJSON-01-01].
- **Fix** [#REQ-DBJSON-01-02]: convert a `Date` value to a plain `"YYYY-MM-DD HH:mm:ss"` string
  (same format `iesCommon.js`'s `dbDatetime()` already uses elsewhere) before handing it to
  `FlexJson.add()`, so it round-trips as an ordinary string the same way every other column type
  already did. Local helper (`dbDatetimeStr()`) added directly in `iesDataReaderClass.js` rather
  than touching `require/FlexJson/FlexJsonClass.js` — that file is a straight, un-customized
  vendored copy of the canonical `flex-json` repo (see the FlexJSON section above), so an
  iesCMS-specific fix belongs in iesCMS's own DB-row-conversion code, not inside the vendored
  library copy where it would create local drift and be lost on the next re-sync.
- Verified with a standalone simulated row (no live DB needed): a `Date`-valued column now
  serializes as `"2026-09-28 04:14:17"` instead of `null`.
- Any other table with a `timestamp`/`date` column (not just `messagelog`) was equally affected
  and is fixed by this same change — worth a general sanity check on any admin list/form that
  displays a date column, since this had been silently blank everywhere, possibly for a long time.

## Folder/Extensions per Website [#REQ-FOLDER-01]

- Each website is contained within its own folder [#REQ-FOLDER-01-01]  
- Folder name is also used as a VID (visual ID) for the website [#REQ-FOLDER-01-02]
- Optional .js extensions can be added per website; require/website_<id>.js [#REQ-FOLDER-01-03]
- If no require provided for a website, a default common engine will be used [#REQ-FOLDER-01-04]
- The website engine can replace the entire common engine OR can extend/override specific parts of it [#REQ-FOLDER-01-05] esp for things like tag definitions/functionality and api endpoints.
- API endpoints are not typical NodeJS routes. Instead there is a single command endpoint that handles all API requests. [#REQ-FOLDER-01-06] - currently "cmd" but could be changed in the future to "api" or other standard.
- Optional CustomForms() can be added per website in the custom engine to process forms that are unique to the website [#REQ-FOLDER-01-07]
- Not yet implemented? handleEvents() can be added per website in the custom engine to extend functionality for events per website [#REQ-FOLDER-01-08]
- The admin-extras.cfg in pages folder is an extension of the admin page and can be used to add custom menu options/functionality to the admin page [#REQ-FOLDER-01-09] — see `#REQ-ADMINUI-01-02a` for the expected markup shape on the dashboard template.

## Database per Website [#REQ-DB-01]

- Websites can load and run without a database (users will not be able to self-manage their accounts/content) [#REQ-DB-01-01]
- Each website that requires a database declares `databasename` in its `site.cfg` — this is the single authoritative source for the database name [#REQ-DB-01-02]
  - The presence of `databasename` in `site.cfg` is the trigger for both DB initialization at startup and DB connection in the website engine
  - Sites without `databasename` in `site.cfg` are silently skipped by both systems
- Database connection credentials (`host`, `port`, `user`, `password`) are shared across all sites and stored in `secrets/server.cfg` under the `DbConnect` key — no per-site credentials [#REQ-DB-01-03]
- At startup, `iesDbInit.js` automatically creates any missing site databases and tables [#REQ-DB-01-04]:
  - Reads `databasename` from each site's `site.cfg`
  - Connects to the PostgreSQL admin (`postgres`) database and issues `CREATE DATABASE` if the site DB does not exist
  - Connects to the site database and creates any missing tables using `.sql` files from `cmsCommon/db/` (common tables) and optionally `websites/<siteId>/db/` (site-specific tables)
- Each site can optionally extend the common table set by providing `websites/<siteId>/db/site-db.jfx` with a `tables` array listing additional table names [#REQ-DB-01-05]
  - `site-db.jfx` is not required — sites that only use common tables do not need this file
  - SQL schema for each table (common or site-specific) must exist as `table-<tablename>.sql` in either `cmsCommon/db/` or the site's `db/` folder; the site-local file takes precedence
- The website engine (`website_engine.js`) sets up the DB connection object at request time using `iesDbClass(dbName, dbCfg)` — no actual connection is made until the first DB query [#REQ-DB-01-06]
  - `dbName` comes from `cms.SITE.getStr('databasename', '')`
  - `dbCfg` comes from `cms.SERVER.i('DbConnect')` (shared credentials from `server.cfg`)
  - If either is absent, `cms.db` is not created and the site runs without a database for that request

## Config Files and Layers [#REQ-CONFIG-01]

- FlexJSON config files make it easy to read and manage - and config for each layer:
  - the server [#REQ-CONFIG-01-01]
  - each website [#REQ-CONFIG-01-02]
  - each page as a header block [#REQ-CONFIG-01-03]
- Each tag can refer to other tags using a sub-tag reference for example: site.cfg can contain a property ,HomeURL:"http://[[www]].[[URLHost]]" where [[www]] and [[URLHost]] are sub-tags that will be replaced with their actual values. [#REQ-CONFIG-01-04]
- Configs from page, site, server get merged/layered such that a tag in a page could come from any of the layers. [[page_title]] would first look in the page header config, then the site config (maybe a defualt vlaue), and then the server config. [#REQ-CONFIG-01-05]
- **TEMPORARY, during migration** [#REQ-CONFIG-01-06]: each site's config file may be named either `site.cfg` (legacy) or `site.jfx` (new) — every place that loads it (`app.js` startup site discovery, `app.js` per-request `cms.SITE` load, `iesDbInit.js`, `util/listSites.js`) resolves through the shared `require/resolveSiteConfig.js` helper. If a site has both files, `site.jfx` wins and `site.cfg` is ignored. Once all sites are migrated to `site.jfx`, this dual-lookup and the helper should be removed and the `.jfx` name hardcoded again.
- **`cms.SITE` is loaded once at startup and kept fresh via a cheap per-request `fs.statSync().mtimeMs` check**, not a full re-parse every request [#REQ-CONFIG-01-07]. Same pattern as `cms.SECRETS` (REQ-SECRETS-01-02), and revisited for the same reason: `require/iesCommon.js`'s `overrideMinViewLevel` ("used for locking website") lets `OverrideMinViewLevel` in a single site's `site.cfg`/`site.jfx` be hand-edited on a live server to lock/unlock just that one site — the mtime check means an edit is still picked up on the very next request, with no app restart, because editing the file changes its mtime and invalidates the cache entry for that one site only. Restarting the shared Node process to lock one site would interrupt every other site's live users, which is why a plain read-once-forever cache was rejected.
  - **History**: a full re-parse on every request was the original behavior specifically to support this live-lock workflow; a startup-only cache (no reload check at all) was evaluated and explicitly rejected (2026-08-12) for the same reason. The mtime-check middle ground was adopted immediately after, once the same pattern was proven out for `cms.SECRETS` (2026-08-12) — it gets the caching benefit without losing the live-edit capability.
  - The startup parse (`app.js`'s site-discovery loop) is reused directly as the initial cache entry rather than parsing the file twice.
  - A site with no cache entry at all (e.g. `mimic` targeting a siteId that wasn't successfully discovered at startup) falls back to a direct, uncached read via `resolveSiteConfigPath()` — the same live lookup the platform always did before caching was added — rather than failing outright.
  - If a reload attempt fails to parse, the last-known-good cached config is kept and served rather than going blank, and the failure is logged via `console.log()` (reaches `pm2 logs iescms` — PM2 captures all console output, see "Logging" below).
  - **Every `FlexJson` instance used to load/reload a site's `site.cfg`/`site.jfx` or `secrets.jfx` is constructed with `ThrowOnError:false`** (`new FlexJson(undefined, undefined, false)`, `require/FlexJson/FlexJsonClass.js`'s 3rd constructor param, default `true`) [#REQ-CONFIG-01-08]. With this flag, a parse failure sets `.Status`/`.statusMsg` (the exact line/position of the problem, e.g. `"Expected : symbol in key:value pair @Line:1 @Position:0"`) instead of throwing a `FlexJsonError` — verified directly against the class (`StatusErr()` only calls `throw` when `this._throwOnError` is true). This replaced an earlier version that wrapped `DeserializeFlexFile()` calls in `try/catch` to guard against exceptions on malformed content; the `ThrowOnError:false` flag is the correct, purpose-built mechanism for this and was adopted once it was confirmed to exist, removing the need for exception handling as the primary signal.

## Per-Site Secrets [#REQ-SECRETS-01]

Allows a website to keep credentials (API keys, tokens, etc.) out of its `site.cfg`/`site.jfx`, which is typically committed to that site's own git repo (see README's "Install each website" — each website is normally its own repo).

- Each website can optionally provide `websites/<siteId>/secrets/secrets.jfx` — a FlexJSON file structured however that site needs [#REQ-SECRETS-01-01]
  - Not required — a site with no secrets simply omits the file
  - Always named exactly `secrets.jfx`. This is unrelated to the `site.cfg`/`site.jfx` dual-naming migration in REQ-CONFIG-01-06 — there is no `.cfg` fallback for secrets.
- Loaded once at server startup into an in-memory cache, kept fresh via a cheap per-request `fs.statSync().mtimeMs` check rather than a full re-read/re-parse every request [#REQ-SECRETS-01-02]
  - **Revised 2026-08-12** — originally cached forever (a rotated token required a full app restart, same as adding a brand-new site folder). That was rejected once flagged: a shared Node process serves every site, so restarting it to rotate ONE site's leaked/rotated key would interrupt every other site's live users too — the same reasoning behind `cms.SITE`'s per-request reload for `OverrideMinViewLevel` (see REQ-CONFIG-01-07). The mtime check adds only a `statSync` call (not a re-parse) on the common unchanged-file case, and only for sites that actually have a `secrets.jfx` — a site with none pays zero extra cost.
  - A site whose `secrets.jfx` didn't exist at startup still needs a restart if one is added later — only edits/rotations to an *already-present* file are picked up live. Adding a brand-new site folder still requires a restart regardless, same as before.
- Exposed at request time as `cms.SECRETS` — a FlexJson object, always defined (an empty one for a site with no secrets file) [#REQ-SECRETS-01-03]
  - Read via `cms.SECRETS.getStr('someKey', '')` / `getNum(...)` / `getBool(...)`, the same accessor pattern as `cms.SITE`/`cms.SERVER`
- **`cms.SECRETS` is deliberately excluded from the HEADER → SITE → SERVER tag-lookup chain** (`getParam()` in `require/iesCommon.js`) [#REQ-SECRETS-01-04]
  - A page/template `[[someTag]]` never resolves from `cms.SECRETS` — a secret can only be read by code that explicitly calls `cms.SECRETS.getXxx(...)`, so it can never be accidentally rendered into HTML output the way a `cms.SITE` value could be
- Any website that adopts this feature must add its own `/secrets/*` ignore rule to its own `.gitignore` [#REQ-SECRETS-01-05]
  - Convention: `/secrets/*` + `!/secrets/.gitkeep` (keeps the empty folder tracked in git while ignoring its contents) + a committed `secrets-example.jfx` template at the site root documenting the expected shape
- First adopted by the `chatbot` site (`websites/chatbot/secrets/secrets.jfx`, holding `anthropic.apiKey` / `openai.apiKey`) [#REQ-SECRETS-01-06]

## Per-Site Hot Reload [#REQ-HOTRELOAD-01]

A single site's `website_engine.js`/`cmd/**/*.js` code changes must be deployable without restarting the shared `iescms` process, which would otherwise interrupt every other site's live users for a one-site deploy — the same motivation as the `cms.SITE`/`cms.SECRETS` live-reload above, extended to code rather than config.

- Opt-in local-only HTTP control endpoint (`127.0.0.1` only, via `AdminControlPort` in `secrets/server.cfg`) lets a CI/CD deploy script or server admin on the box trigger a reload of one site, or of every site plus discovery of brand-new site folders — not exposed as a site-facing/authenticated API, since the caller already has shell access to the server.
- Full design, endpoints, and known limitations: `docs/site-hot-reload.md`. Operator-facing usage: README's "Reloading a single website". Code reference: CLAUDE.md's "Per-Site Hot Reload" section.

## Common support functions to handle standard functionality across websites [#REQ-COMMON-01]

- Common support functions are provided to handle standard functionality across websites [#REQ-COMMON-01-01]
    - Reaplcetags() - replaces [[tags]] in content with values from the config (or in some cases a custome process)
    - getParamStr() - gets a parameter from the configs
    - LoadHTMLfile() - loads an HTML file and processes it with Reaplcetags()
- **Tag collision warning** [#REQ-COMMON-01-02]: The tag processor scans ALL content in `.cfg` files (pages, templates, partials) for `[[...]]` sequences. Any literal `[[` in page content — including JavaScript, JSX, or HTML — will be treated as a tag substitution and may corrupt the output. **To include a literal `[[` in page content, insert a space: write `[ [` instead of `[[`.** Common trigger: JavaScript array-of-arrays literals inside JSX `.map()` calls.

## Tag Replacement in JS/CSS Static Files [#REQ-TAG-02]

Opt-in only, to avoid the REQ-COMMON-01-02 collision problem in third-party/minified files.

- A `.js`/`.css` file is only considered for tag processing if its first 3 characters are exactly `[[{` — anything else is streamed raw, untouched [#REQ-TAG-02-01]
- That header runs from `[[{` to the first `}]]`, parsed as FlexJson, and is always stripped from the response regardless of its contents [#REQ-TAG-02-02]
- `ReplaceTags:true` in the header runs the remaining file body through the normal `ReplaceTags()` (same as page/template tags, just with no layout template wrapped around it); default is `false` if the key is omitted [#REQ-TAG-02-03]
- If `}]]` is missing or the header fails to parse, the file is served completely as-is (no strip, no error) [#REQ-TAG-02-04]
- Example: `cmsCommon/src/ckFinderLogin.js` starts with `[[{ ReplaceTags: true }]]` to substitute `[[userObjID]]`, `[[world]]`, `[[sessionID]]` [#REQ-TAG-02-05]

## /orig Folder — Protected Original Site Reference [#REQ-ORIG-01]

Allows a web developer to drop a complete original HTML website into a site's `/orig` subfolder and access it through the CMS with password protection. Useful during active CMS development: the developer can compare the in-progress CMS pages against the original HTML design.

- Each website folder can optionally contain an `orig/` subfolder [#REQ-ORIG-01-01]
- The `orig/` folder is intended to hold a complete original HTML website (typically with `index.html` as the default/home page) [#REQ-ORIG-01-02]
- `site.cfg` can include an optional `origMinViewLevel` parameter (integer 0–9) [#REQ-ORIG-01-03]
  - If absent from `site.cfg`, defaults to `1` (requires any logged-in user)
  - `0` = publicly accessible (no login required)
  - `1`–`9` = requires a user with that minimum access level
- All requests whose URL path begins with `/orig` are intercepted in `app.js` before the website engine is invoked [#REQ-ORIG-01-04]
  - If `origMinViewLevel == 0`, the file is served directly (publicly accessible) [#REQ-ORIG-01-05]
  - If `user.userLevel >= origMinViewLevel`, the requested file is served as-is [#REQ-ORIG-01-06]
  - If `user.userLevel < origMinViewLevel`, the user is redirected to the site's `LOGIN_PAGE` with the original URL passed as a `deeplink` query parameter [#REQ-ORIG-01-07]
- Requests to `/orig` or `/orig/` (no file specified) serve `/orig/index.html` [#REQ-ORIG-01-08]
- Path traversal outside the `orig/` folder is blocked (returns 404) [#REQ-ORIG-01-09]
- Files are served with the correct MIME type using the standard CMS mime table [#REQ-ORIG-01-10]
- Implemented entirely in `app.js` — no per-site engine changes needed [#REQ-ORIG-01-11]

## Legacy .ashx/.aspx Permanent Redirect [#REQ-LEGACY-ASHX-01]

For a site migrated from the old .NET-era iesCMS, old content URLs (`<oldSiteId>/<page>.ashx` or `.aspx`) still get hit via search engines and cached links. Opt-in per site, 301-redirects them to the new equivalent page.

- Opt-in: `LegacyAshxRedirect:true` in `site.cfg`/`site.jfx` [#REQ-LEGACY-ASHX-01-01]. Missing/false = zero behavior change.
- `LegacyUrlPrefix` (default `""`) names the old site's folder/SiteID segment to strip — old and new SiteID are often different (e.g. upvnews: old `news`, new `upvnews`) [#REQ-LEGACY-ASHX-01-02]
- Applies to `.ashx` and `.aspx` identically, same two fields, no separate flag [#REQ-LEGACY-ASHX-01-03]
- Strips the matching leading path segment (case-insensitive) and the trailing extension, preserves the query string verbatim, issues a true `301` [#REQ-LEGACY-ASHX-01-04]
- Only works for "one physical page per file" old URLs (the `.ashx` pattern) — a site that routed many pages through a single `.aspx` dispatcher (`default.aspx?page=X`) would need an actual page-name lookup, which this doesn't provide; such a site should simply not set the flag [#REQ-LEGACY-ASHX-01-05]
- Implemented entirely in `app.js`, before the static allow-list check — no per-site engine changes needed [#REQ-LEGACY-ASHX-01-06]
- Added an optional `cms.redirectStatusCode` (defaults to `302`) to both of iesCMS's existing redirect mechanisms, so a true `301` is now available anywhere, not just here [#REQ-LEGACY-ASHX-01-07]
- Only acts on `GET` requests — a redirect response to a `POST` always drops the body, which would silently eat form submissions aimed at an old `.ashx`/`.aspx` form action instead of letting them fail normally [#REQ-LEGACY-ASHX-01-08]

## Mobile / API Client Authentication [#REQ-MOBILE-AUTH-01]

The standard auth flow issues the JWT as an `HttpOnly` cookie (`Set-Cookie: token=<jwt>`) and reads it back from `Cookie: token=<jwt>` on subsequent requests. Browser clients handle this automatically. Native mobile apps (e.g. React Native / Expo) cannot rely on cookie jars in the same way, and secure-storage best practice is to hold the token in the OS keychain (iOS Keychain / Android Keystore) and send it as a header.

To support this without changing the JWT payload, secret, or expiry:

- **Login endpoint** [#REQ-MOBILE-AUTH-01-01]: a per-site `pubcmd` handler (e.g. `cmd/align/auth-login_pub.js`) can accept JSON credentials (`username`, `password`) and return the signed JWT in the **response body** (`{ success:true, token:"eyJ..." }`) rather than as a cookie. The handler uses the same `cms._isHashed()` / `cms._verifyPassword()` helpers and `jwt.sign()` call as the browser login path — the resulting token is identical.
- **Bearer token fallback in `app.js`** [#REQ-MOBILE-AUTH-01-02]: after the existing `Cookie: token` check, `app.js` also checks the `Authorization: Bearer <token>` request header. If the cookie check left the user unauthenticated and a valid Bearer token is present, it is verified with the same `jwt.verify()` / `cms.setUser()` call. The existing siteId cross-site rejection runs afterwards and applies equally to Bearer tokens.
- **No change to JWT internals** [#REQ-MOBILE-AUTH-01-03]: payload shape, `JWT_SECRET`, and `JWT_EXPIRES_IN` are shared between cookie and Bearer paths. A token issued by the mobile login handler is accepted by the cookie path and vice versa.
- **Security properties unchanged** [#REQ-MOBILE-AUTH-01-04]: scrypt password verification, timing-safe comparison, and site-scoped token validation all apply. The mobile app is responsible for storing the token in the OS keychain (not `AsyncStorage`) and transmitting it only over HTTPS.
- **Android Google OAuth client ID, per-site** [#REQ-MOBILE-AUTH-01-05]: Android OAuth tokens carry the Android client ID as the `aud` claim rather than the web client ID — a per-site `auth-google` handler must validate against both. `GOOGLE_ANDROID_CLIENT_ID` is read from that **site's own `site.cfg`** via `cms.SITE.getStr('GOOGLE_ANDROID_CLIENT_ID', '')`, not from the server-wide `secrets/server.cfg` — each mobile app has its own Android package name and signing key, and therefore its own Android client ID, so a single server-wide value could only ever validate tokens from one mobile app across the whole CMS server. `GOOGLE_CLIENT_ID` (web) keeps a server-wide default in `secrets/server.cfg` (`cms.GOOGLE_CLIENT_ID`, loaded in `app.js`) for sites that don't need their own, but a site can override it the same way via its own `site.cfg` — both `SessionLoginGoogle()` (browser flow, `iesCommon.js`) and per-site `auth-google` handlers check the site-scoped value first and fall back to the server default. See `websites/delta_align/site.cfg` for the first real example of a site setting both keys.

*First implemented for the delta_align site's MAR (Med Reminder) mobile app — see `websites/delta_align/docs/MED-Security.md` for the full design.*

## Password Hashing & Self-Service Account Management [#REQ-AUTH-02]

- Passwords are hashed with scrypt: `cms._hashPassword(plain)` / `cms._verifyPassword(plain, stored)` / `cms._isHashed(stored)` (`require/iesCommon.js`), stored as `$1$<base64-salt>$<base64-hash>` in `users.pwd` [#REQ-AUTH-02-01]
  - Legacy plain-text passwords (no `$1$` prefix) are matched by direct string compare and auto-upgraded to a hash on next successful login [#REQ-AUTH-02-02]
  - Any code path that reads or writes `users.pwd` must reuse these three helpers rather than re-implementing hashing [#REQ-AUTH-02-03]
- `cms.user` (an `iesUser`, `require/iesUser.js`) is the only source of the current session's identity — fields `userid`, `userName`, `loginid`, `userEmail`, `userLevel`, `siteId` — rebuilt from the verified JWT on every request [#REQ-AUTH-02-04]
- A "user manages their own record" cmd handler (e.g. self-service change-password) uses `auth:'user'` and must key every query off `cms.user.userid` from the session — never an id supplied in the request body [#REQ-AUTH-02-05]
- `minViewLevel` on a page header is enforced automatically by the website engine: below-level requests redirect to the site's login page (deep-link preserved), or get a JSON `401` if the page header sets `noRedirect:true` [#REQ-AUTH-02-06]
- No password complexity rules exist beyond a minimum length check (currently 6 characters, enforced server-side) — client-side checks are UX-only and never authoritative [#REQ-AUTH-02-07]
- Login id/email matching is case-insensitive (`LOWER(loginid)=LOWER(...)` / `LOWER(userEmail)=LOWER(...)`, both the normal login query and the bdadmin backdoor query in `SessionLogin()`, `require/iesCommon.js`) [#REQ-AUTH-02-08]
  - **Known future issue, not yet addressed**: `users.loginid`'s uniqueness index (`CREATE UNIQUE INDEX ... ON users (loginid)`, `cmsCommon/db/table-users.sql`) is still case-sensitive, and nothing enforces case-insensitive uniqueness when a user is created (the admin eclass's `UniqueCheck` config key isn't actually implemented anywhere in `saveRecord_admin.js`) — so `Bob` and `bob` can still both exist as separate accounts today, and a case-insensitive login would then match whichever row Postgres' unordered `SELECT` happens to return first. Revisit if this ever causes a real collision; the likely fix is a case-insensitive unique index (`CREATE UNIQUE INDEX ... ON users (LOWER(loginid))`) plus actually implementing `UniqueCheck` in the save handler.
- **Known future issue, not yet addressed**: the generic admin-edit screens (`cmsCommon/pages/admin-edit.cfg`, `MinViewLevel:5`, shared by the "Pages"/"Users"/"Site Settings"/etc. nav links — see `#REQ-ADMINUI-01`) and every eclass behind it (`eclass-edit-wikipage.cfg`, `eclass-edit-members.cfg`, `eclass-edit-sitecfg.cfg`, `eclass-messagelog.cfg`, `eclass-edit-galleries.cfg`) consistently require `ViewSecLevel:5`/`EditSecLevel:5`/`AdminSecLevel:7` — a 0/1/5/7 scheme ported from the old .NET-era CMS. This conflicts with the `cmd/**/*.js` handler convention documented above ("0=public, 1=user, 3=admin"), where userLevel 3 is meant to mean "admin" — a level-3 user is "admin" by one convention and not by the other. Compounding it, `menu_admin.cfg` only gates the sidebar's visibility at `MinViewLevel:1`, so a level 1-4 user sees "Pages"/"Users"/"Reports"/"Site Settings" links that all bounce them to the login page instead of being hidden or actually working — confirmed 2026-12-22 with a real level-3 user ("stus"), worked around for now by raising that user to level 5 rather than changing any of these files. Revisit and pick one: lower the admin-edit screens' required level to 3 to match the cmd-handler convention, or gate `menu_admin.cfg`'s individual links to the level each actually requires so the mismatch stops being user-visible.

## Google SSO Per-Site Mode: native / parent / disabled [#REQ-GOOGLESSO-01]

Full design/rationale/risk writeup: `docs/google-sso-site-mode-plan.md`. Summary here is the
authoritative current-state spec.

- A site's `site.jfx`/`site.cfg` can set `GoogleSSO` to `"native"` (default if absent — today's
  behavior, unchanged), `"parent"`, or `"disabled"` [#REQ-GOOGLESSO-01-01]
- **`native`**: exactly today's client-side Google Identity Services button flow
  (`SessionLoginGoogle()`, `require/iesCommon.js`) — this site's own domain must be registered as
  an Authorized JavaScript origin on a Google Cloud OAuth client (the server-wide default, or this
  site's own `GOOGLE_CLIENT_ID` override) [#REQ-GOOGLESSO-01-02]
- **`disabled`**: the login page (`cmsCommon/pages/login.cfg`) omits the Google tab
  button/pane entirely — `[[google_login_tab_button]]`/`[[google_login_tab_pane]]` tags render
  empty strings, built by `BuildGoogleLoginTabButton()`/`BuildGoogleLoginTabPane()` in
  `require/iesCommon.js`. `SessionLoginGoogle()` also refuses a Google credential for a disabled
  site as a backend-side backstop, even though the UI is the primary control
  [#REQ-GOOGLESSO-01-03]
- **`parent`**: a server-driven OAuth 2.0 Authorization Code flow that lets many sites share ONE
  Google Cloud OAuth client/domain registration (the "broker") instead of each site needing its
  own domain added to it [#REQ-GOOGLESSO-01-04]
  - `secrets/server.cfg`'s `GoogleBroker: { ClientSecret, RedirectDomain }` — reuses the existing
    server-wide `GOOGLE_CLIENT_ID` as the client id (no second Google Cloud client); only the
    secret and the broker's redirect domain are new. `RedirectDomain` must exactly match the one
    redirect URI (`https://<RedirectDomain>/auth/google/callback`) added to that existing client's
    Authorized redirect URIs list in Google Cloud Console (manual, one-time, outside this
    codebase) [#REQ-GOOGLESSO-01-05]
  - Flow: `cmsCommon/pages/auth-google-start.cfg` (this site's own domain) builds a signed `state`
    token (`BuildGoogleBrokerAuthorizeUrl()`) and redirects to Google → Google redirects to the
    broker's shared callback, intercepted in `app.js` BEFORE normal per-site domain
    resolution/abort (since the broker's Host header is not necessarily any individual site's
    registered domain) → the callback exchanges the code for tokens server-to-server
    (`ExchangeGoogleBrokerCode()`), validates `state.siteId` against the server's real,
    currently-known site list (`getSiteConfig()` — the open-redirect guard), mints a short-lived
    single-use "handoff" token, and redirects to that site's own primary domain →
    `cmsCommon/pages/auth-google-finish.cfg` (back on the real site) verifies the handoff
    (`FinishGoogleBrokerLogin()`) and completes the login, same `redirect_after_login` cookie
    convention as every other login path [#REQ-GOOGLESSO-01-06]
  - The last redirect hop (broker → real site) is structurally required, not a design choice: a
    `Set-Cookie` from a response whose Host is the broker domain can never be scoped to a
    different registrable domain, even though every site and the broker route share one Node
    process [#REQ-GOOGLESSO-01-07]
  - `state`/handoff tokens are signed with `cms.JWT_SECRET` (`SignBrokerToken()`/
    `VerifyBrokerToken()`), carry a `purpose` claim so one can never be replayed as the other, and
    the handoff token is tracked for single-use via an in-memory nonce set
    (`_consumeGoogleBrokerNonce()`, module-scope in `require/iesCommon.js` — sufficient because
    this whole platform already runs as one Node process, same assumption `#REQ-HOTRELOAD-01`
    makes) [#REQ-GOOGLESSO-01-08]
  - **Known risk, not yet mitigated**: one shared OAuth client used across many unrelated-looking
    business domains is a pattern Google's abuse/Trust & Safety systems do watch for (resembles a
    phishing-kit pattern superficially). The broker's OAuth consent screen needs a clear, honest
    app name, real support email, and a published, accurate privacy policy disclosing the shared
    broker relationship before `parent` mode is enabled for any real (non-test) site — drafting
    this language with the user is an explicitly deferred TODO (see
    `docs/google-sso-site-mode-plan.md`), not yet done [#REQ-GOOGLESSO-01-09]
  - **Known UX tradeoff, not a bug**: every `parent`-mode site's users see the SAME app identity
    on Google's consent screen, not that site's own branding — a real cost of this mode a
    white-labeled client site should weigh before opting in [#REQ-GOOGLESSO-01-10]
- Mobile/native-app Google Sign-In (`#REQ-MOBILE-AUTH-01`) is a different OAuth client type
  (Android package name + signing key, not web origin) and is entirely unaffected by any of this
  [#REQ-GOOGLESSO-01-11]
- Pilot site for `parent` mode: palmaire (not yet enabled — awaiting the Google Console
  redirect-URI/secret setup and the consent-screen copy TODO above) [#REQ-GOOGLESSO-01-12]

## OTP Phone Verification (Telnyx) [#REQ-OTP-01]

Platform-level phone number verification via SMS or WhatsApp OTP codes, built on Telnyx's Verify
API (`https://api.telnyx.com/v2`). Generic and reusable by any site on the platform — this layer
only proves phone ownership at a point in time; deciding what "verified" means for a given site,
and persisting that fact, is entirely up to that site.

- One shared, server-wide Telnyx account/Verify Profile is used by every opted-in site — not a
  per-site credential [#REQ-OTP-01-01]. Credentials (`apiKey`, `verifyProfileId`) live in
  `secrets/server.cfg`'s `Telnyx` block, read via `cms.SERVER.getStr('Telnyx.apiKey','')` /
  `cms.SERVER.getStr('Telnyx.verifyProfileId','')` — same pattern as the SMTP `email_*` keys. See
  `secrets_SAMPLE/server-PUBLIC-SAMPLE.cfg`. A Telnyx account needs, at minimum: an API key
  (Mission Control Portal → API Keys) and a Verify Profile (Portal → Verify → Profiles, with the
  WhatsApp channel enabled if that's needed — Telnyx handles the WhatsApp Business integration
  internally for Verify, no separate Meta/WABA setup is required).
- `require/telnyxVerify.js` is the only code that talks to Telnyx (plain `axios` REST calls, no
  SDK dependency) [#REQ-OTP-01-02]. It exports:
  - `toE164(countryCode, rawPhone)` — normalizes a calling code (digits only, no `+`) + raw digits
    into E.164 (`+15550100`); returns `null` if the result doesn't look like a real phone number.
    If `rawPhone` already starts with `+`, it's used as-is and `countryCode` is ignored.
  - `sendVerification(cms, phoneE164, channel)` — `channel` is `'sms'` or `'whatsapp'`; triggers a
    Telnyx Verify send. Returns `{ success, error? }`.
  - `checkVerification(cms, phoneE164, code)` — checks a user-submitted code against Telnyx.
    Returns `{ success }`.
  - `issueVerifiedReceipt(cms, phoneE164, channel)` / `checkVerifiedReceipt(cms, token, phoneE164)`
    — see the receipt pattern below.
- **No OTP code is ever generated or stored by this platform** — Telnyx's Verify API is itself the
  system of record for code generation, expiry, and attempt-limiting [#REQ-OTP-01-03]. The only
  thing this platform persists is a short-lived (10-minute) signed JWT **receipt**
  (`issueVerifiedReceipt()`, signed with `cms.JWT_SECRET`, claims `{purpose, phone, channel,
  siteId}`), minted once Telnyx confirms a submitted code was correct — proof that exact phone
  number was verified, without the platform needing to store anything about the OTP code itself.
  Consuming code must validate the receipt server-side with `checkVerifiedReceipt(cms, token,
  phoneE164)` before trusting it (it checks the signature, `purpose`, an exact phone match, and
  `siteId`) — **never trust a client-submitted "this phone is verified" flag on its own.**
- Two generic `pubcmd` endpoints, auto-available to every site because `cmsCommon/cmd/**` is
  merged into every site's command registry by `cmdRegistry.js` [#REQ-OTP-01-04]:
  - `otp/send` — `POST /pubcmd { cmd:'otp/send', phone, countryCode, channel }` →
    `{ success:true }` or `{ success:false, error }`.
  - `otp/verify` — `POST /pubcmd { cmd:'otp/verify', phone, countryCode, code, channel }` →
    `{ success:true, receipt:"<jwt>" }` or `{ success:false, error }`.
  - Both are `auth:'public'` — they must be callable before a session exists (e.g. during
    registration, where there is no logged-in user yet).
- **A site must explicitly opt in** — both endpoints check `cms.SITE.getBool('OtpEnabled', false)`
  and refuse to run otherwise [#REQ-OTP-01-05]. Because the Telnyx account is shared and billed
  centrally across the whole platform, this stops an unrelated or test site from silently running
  up per-verification charges just because the handlers exist in its registry (which they do,
  automatically, for every site, opt-in or not — the flag only gates whether they'll actually run).
- `otp/send` enforces a small in-process rate limit: 10 sends per phone number per hour, 40 sends
  per IP address per hour [#REQ-OTP-01-06]. This is a narrow limiter local to that one handler
  file (`cmsCommon/cmd/otp/send_pub.js`), not a reusable platform module — a shared
  `require/rateLimit.js` was deliberately not built (see `websites/chatbot/CLAUDE.md`'s
  rateLimit.js incident note for why a generic reusable rate-limit module was avoided a second
  time here).

### Adding OTP verification to a new site [#REQ-OTP-01-07]

1. Add `OtpEnabled: true` to the site's `site.cfg`/`site.jfx`.
2. From the client, call `otp/send` with the phone number, a country calling code (digits only,
   no `+`), and a channel choice (`'sms'` or `'whatsapp'` — typically a user-facing toggle).
3. Prompt the user for the code they received, then call `otp/verify` with the same
   phone/countryCode plus the submitted code. On success this returns a `receipt` string, valid
   for 10 minutes.
4. Pass that `receipt` (plus the phone number and country code used) into whichever handler in the
   site's own `cmd/` needs to act on "this phone is verified" — e.g. account creation, a profile
   update, unlocking a feature. That handler validates the receipt itself before trusting it:
   ```javascript
   const { toE164, checkVerifiedReceipt } = require(path.resolve('./require/telnyxVerify.js'));
   const phoneE164 = toE164(cms.body.countryCode, cms.body.phone);
   const receipt = checkVerifiedReceipt(cms, cms.body.phoneVerifyReceipt, phoneE164);
   if (receipt) { /* phoneE164 is verified — receipt.channel is 'sms' or 'whatsapp' */ }
   ```
   `checkVerifiedReceipt()` returns `null` for anything invalid, expired, phone-mismatched, or
   issued under a different `siteId`.
5. Decide, and persist, what "verified" means for that site. This platform layer only proves phone
   ownership at the moment `otp/verify` succeeded — it is not stored anywhere as an ongoing fact
   by the platform itself. See `websites/chatbot/require/workspace.js`'s `setPhoneVerified()` /
   `getPhoneVerified()` for a real example: chatbot stores it in its own `workspace.jfx`, not the
   shared `users` table, because verification status there is that site's business logic (gating a
   feature), not platform-wide identity.
6. Always re-verify on change. Whenever the site later lets a user submit a *different* phone
   number, re-run this same flow rather than assuming a prior verified state still applies — see
   `websites/chatbot/cmd/account/updateProfile_user.js` for the pattern (any phone change resets
   that site's own verified flag unless a fresh, matching receipt comes with the change).

See `websites/chatbot/CLAUDE.md`'s "Phone Verification (OTP via Telnyx)" section for the full,
real end-to-end consumer of this (registration + Account Settings, gating free-tier bot creation
on a verified phone) — the concrete worked example to copy from when wiring this into another site.

## Contact-Form Message Log + Notification Throttling [#REQ-FORMNOTIFY-01]

Every site using the default `form_submit` handling (`cmsCommon/require/website_engine.js`)
previously emailed the site admin immediately on every form submission, with no way to hold back
spam/garbled-junk without also holding back real messages [#REQ-FORMNOTIFY-01-01]. This platform
feature makes notification throttled and spam-aware by default, without adding any cron/scheduler
process to the codebase — it is purely event-driven, triggered by requests that were already
happening (a form submission, an admin visiting the messages list).

- **`wlog` → `messagelog`** [#REQ-FORMNOTIFY-01-02]: form submissions used to log to a table
  called `wlog` that had no schema file and wasn't auto-created by `iesDbInit.js` (unlike every
  other common table) — it only worked because it happened to already exist in a shared database
  from the original iesCMS architecture, where one database/table was shared across every site. On
  this platform, each site now gets its own database (`databasename` in `site.cfg`), so a
  per-site id column inside a table already scoped to one site's database is redundant. `wlog` was
  replaced with `messagelog` (`cmsCommon/db/table-messagelog.sql`, listed in
  `cmsCommon/db/all-sites-db.jfx`) — identical shape, minus the site-id column, auto-created for
  every site the same way as `users`/`jobjects`/`jobjhist`/`app_log`. This is intentionally a
  narrow cleanup: other common tables that still carry a legacy `WorldID` column (e.g. `jobjects`)
  were left untouched.
  - Kept distinct from `app_log` (`cmsCommon/db/table-app_log.sql`), which is a generic
    system/developer diagnostics log (`cms.appLog(...)`) with no admin-facing review UI — different
    purpose, different shape. `messagelog` is the form-submission log with an existing admin review
    page built around its exact shape (`cmsCommon/config/eclass-messagelog.cfg` — mark-as-spam,
    `Comments`, `Status`, reachable at `/admin-edit?eclass=messagelog`).
- **Spam filtering** [#REQ-FORMNOTIFY-01-03]: unchanged mechanism, `require/iesSpamFilter/iesSpamFilterClass.js`,
  enabled per-site via that site's own `spam/spam.cfg` (`SpamFilterOn:true`). When a submission
  scores `SpamLevel > 0`, the real-time-email path (`EmailFormFlag`) is already suppressed
  (`website_engine.js`); the message is still always logged to `messagelog` with its `SpamLevel`/
  `SpamReason`, and its count is folded into the next legitimate notification's summary.
- **Event-driven notification throttle** [#REQ-FORMNOTIFY-01-04]: on every **non-spam** form
  submission, `cms.checkAndSendForm(SpamObj)` (`require/iesCommon.js`) decides whether to notify
  the site admin right now:
  1. Count non-spam `messagelog` rows with `SubmitDate` after the site's `FormLastAdminVisit`
     value (includes the message just submitted).
  2. If that count is **1** (first unread message since the admin last opened the messages list)
     → send now.
  3. Else if the time since `FormLastNotificationSent` is at least `NotifyAgainDays` (site.cfg key,
     default `7`) → send now (a reminder).
  4. Otherwise → do nothing.
  The notification email reports both counts since `FormLastAdminVisit` (e.g. *"3 new messages and
  5 spam messages since your last review"*) plus a link to `/admin-edit?eclass=messagelog`.
  `FormLastNotificationSent` updates whenever a send happens; `FormLastAdminVisit` updates
  separately, whenever the admin actually opens the messages list (hooked into
  `GenerateJsonData()`'s `editlist-json` handler in `iesCommon.js`, gated to the `messagelog`
  table only) — visiting the page never sends anything by itself, it only resets the "unread
  since" baseline.
  - **Known limitation**: because this only runs on non-spam submissions, a site that receives
    only spam and never a single legitimate message will never get any reminder email, even as
    spam accumulates in `messagelog`. This matches the stated intent ("spam doesn't count as a
    message to notify") but is worth revisiting if it surprises anyone in practice.
- **Per-site opt-out** [#REQ-FORMNOTIFY-01-05]: `NotifyOnEveryMessage` (site.cfg, bool, default
  `false`). Set `true` to fully restore the old behavior — immediate `cms.goSendEmail()` on every
  non-spam submission, throttle logic skipped entirely.
- **`params` table** [#REQ-FORMNOTIFY-01-06]: `FormLastAdminVisit`/`FormLastNotificationSent` are
  stored as rows in a new generic per-site key/value table, `params` (`id` primary key, `value`
  text; `cmsCommon/db/table-params.sql`, listed in `all-sites-db.jfx`) — no site-id column, same
  reasoning as `messagelog`. Read/write via `cms.getDbParam(id, defaultVal)` /
  `cms.setDbParam(id, value)` (`require/iesCommon.js`). This table is intentionally generic and
  reusable for future site-level settings beyond this feature — it isn't a single-purpose table.
- **Out of scope / not done here**: no migration of any pre-existing data from a live `wlog` table
  into `messagelog` — this only defines the new table going forward. If historical form-submission
  data needs to be preserved on a given server, that's a separate one-time manual migration.

See `docs/form-notification-plan.md` for the implementation-plan writeup this section supersedes.

## Admin Panel UI — Dashboard & Utility Templates [#REQ-ADMINUI-01]

The default admin panel (`cmsCommon/pages/admin.cfg` and the `admin-edit*` family) was a
table-based, ASP.NET-era layout carried over from the original CMS — hard to use, not
mobile-friendly, and not visually consistent page to page [#REQ-ADMINUI-01-01]. It now runs on
two templates sharing one nav block, replacing `cmsCommon/templates/layout_admin.cfg` as the
default for `admin.cfg`/`admin-edit.cfg` (the old template/menu files are untouched and still
used by anything still pointed at `Template:admin`):

- **`templates/layout_admin_dashboard.cfg`** [#REQ-ADMINUI-01-02] — the home page
  (`pages/admin.cfg`): site-config summary + Launch tile grid + `[[subpage:admin-extras]]`.
  - **`admin-extras` markup shape** [#REQ-ADMINUI-01-02a] — this is the pre-existing per-site
    "Admin Extras" extension point (`#REQ-FOLDER-01-09`), unchanged mechanism — a site adds its
    own `websites/<siteId>/pages/admin-extras.cfg` to override `cmsCommon`'s empty-state default
    and it gets inlined into the dashboard's `.tile-grid` via `[[subpage:admin-extras]]`. To look
    right there, each item should be a `<div class="tile extra-tile">` containing a
    `<span class="tile-icon">` (an inline SVG — `cmsCommon/pages/admin-extras.cfg`'s default stub
    uses a generic "sparkle" icon so a site doesn't have to pick one per item) and a
    `<p class="tile-title">`/`<p class="tile-desc">` pair; an optional `<span class="extra-badge">`
    can label where the link goes (e.g. "Specific to un0"). These classes come from
    `cmsCommon/src/admin2.css` — solid-fill orange, white text, no per-site CSS needed.
- **`templates/layout_admin_utility.cfg`** [#REQ-ADMINUI-01-03] — list/edit pages
  (`pages/admin-edit.cfg`, i.e. every `eclass=` screen: Pages, Users, Message Log, Settings,
  etc.): breadcrumb + card chrome wrapping `[[content_area]]`. Keeps the full legacy
  jQuery/jQuery-UI/DataTables/CKEditor head block the eclass editor depends on; the dashboard
  template doesn't load any of that.
- **Shared chrome** [#REQ-ADMINUI-01-04] — both templates include `pages/admin-shell.cfg` via
  `[[subpage:admin-shell]]` for the topbar + sidebar/drawer. This is exactly the existing
  subpage-include mechanism (no new plumbing), chosen because tag replacement already runs over
  the whole assembled template, not just page content, so a template can pull in a page-folder
  partial the same way a page can. Nav *links* still come from `[[menu:admin]]` →
  `templates/menu_admin.cfg` as before, just regrouped/iconed — unchanged mechanism.
- **Per-site override** [#REQ-ADMINUI-01-05] — this lives entirely in `cmsCommon/`, so any site
  can override any piece of it (`admin-shell.cfg`, `menu_admin.cfg`, either `layout_admin_*.cfg`,
  `admin.cfg`, `admin-edit.cfg`) the same way a site overrides any other cmsCommon file: drop a
  same-named file in its own `templates/`/`pages/` folder.
- **Theming** [#REQ-ADMINUI-01-06] — `src/admin2.css` / `src/admin2.js` (new, namespaced under
  `#app-shell` so none of this touches the legacy `admin.css`/`admin.js` used elsewhere). Dark/light
  toggle persists via `localStorage`, default dark. Mobile breakpoint turns the sidebar into an
  off-canvas drawer (same DOM, CSS transform — not a second nav render).
- **`admin-editlist-wide.cfg` re-skinned, not rebuilt** [#REQ-ADMINUI-01-07] — this file holds the
  DOM `admin-editlist.js` (the jQuery eclass list/edit engine) depends on by id:
  `editlist_title`, `editlist_search`, `editlist_form`, `editlist_loading`, `buttons_search1/2`,
  `buttons_save1/2`, `editlist_add1/2`, `editlist_refresh1/2`, `fltSearch`, `fltHistory`,
  `editlist_searchform`, plus the `remove_ok` class — and the result table it generates at
  runtime is `table.tabletext` / `tr.EditListTitles` (not a class anyone would guess from the old
  markup). All of these were kept exactly; only the surrounding HTML/classes were restyled. Any
  future touch to this file must keep those exact ids/classes or `admin-editlist.js` breaks.
- **`[[admin_block]]` removed from both templates** [#REQ-ADMINUI-01-08] — it's a floating
  "edit this page" overlay (`templates/admin_block.cfg`) meant for regular site pages, not the
  admin panel itself; the original `layout_admin.cfg` included it too but that was never
  appropriate here. `ShowAdminMenuLink:false` in `admin.cfg`'s header does not actually suppress
  it (dead flag), so simply dropping the tag was the fix, not restyling the overlay.
- **Known gotcha hit during this work** [#REQ-ADMINUI-01-09] — an explanatory HTML comment inside
  `admin-shell.cfg` that mentioned `[[subpage:...]]`/`[[menu:...]]` as literal prose got
  tag-processed for real (tag replacement doesn't know about HTML comments — see "Escaping `[[`"
  under FlexJSON in `CLAUDE.md`), corrupting the rendered page. General rule going forward:
  explain the "why" of admin-panel template changes here in PRD.md, not in comments inside the
  `.cfg`/template files themselves.
- **Not done here / out of scope** [#REQ-ADMINUI-01-10]: no other `admin-*` page beyond
  `admin.cfg`/`admin-edit.cfg` was migrated (e.g. `adminReports`, `admin-bkstg` still render on
  whatever template they already used); no real multi-site "switcher" dropdown was built (the
  topbar only shows the current site's identity/status, no cross-site session switching —
  that would be a separate, larger feature with real access-control behind it).

## Request Handling Must Survive a Bad Request [#REQ-CRASH-01]

One shared Node process serves every site on the server — a crash in request handling for one
site's visitor takes every other site down with it, not just that one request. Found concretely,
2026-12-17: a request with a malformed path (a stray leading `//`, e.g. `//?mimic=mmm`) threw an
uncaught `TypeError: Invalid URL` out of `cms.url = new URL(req.url, 'http://localhost')` in
`app.js`'s `http.createServer` callback — nothing caught it, so it crashed the whole process.
Surfaced by accident (a test script's own request), not a security scan, but the same thing would
happen from any bot/scanner/bad link hitting that same URL shape in production.

- **Root-cause fix** [#REQ-CRASH-01-01]: that specific `new URL()` call is now wrapped in
  `try/catch` — a malformed path gets a `400 Bad Request` response instead of propagating
  uncaught. Verified directly: resent the exact byte-for-byte request that crashed the process
  before (a raw socket, since `curl` itself normalizes away a leading `//` before the request
  ever reaches the server) and confirmed a clean `400` with the process staying up.
- **Backstop for anything else like it** [#REQ-CRASH-01-02]: `process.on('uncaughtException', ...)`
  and `process.on('unhandledRejection', ...)` now log and keep the process alive, rather than
  letting *any* request-triggered exception (known or not yet discovered) take the whole server
  down. Node's own docs caution that resuming "normal operation" after `uncaughtException` isn't
  always safe (something mid-mutation when the exception hit could be left inconsistent) — but
  for an HTTP server handling many independent, unrelated requests, logging and continuing is
  still clearly better than crashing every other site's visitors over one bad request whose own
  local state is moot anyway once that request has failed.
- Both changes are in `app.js` only — no per-site or `cmsCommon` changes needed.

## Case-Insensitive & Reorganized Page Lookup [#REQ-CASEPAGE-01]

`website_engine.js`'s page-file lookup (`CreateHtml()`) is an exact `fs.existsSync()` match —
case-sensitive on Linux (production) even though Windows local dev masks that, and with no
concept of a page having moved under a subject-folder prefix. Both gaps surfaced migrating `mmm`
(mastermathmentor.com): thousands of old links/bookmarks/search-engine-cached URLs use every
casing imaginable for the same page, and many never carried the page's `/calc/`-style old
subfolder segment at all (a flat `/abcalc.ashx`, not `/calc/abcalc.ashx`) — the Legacy
`.ashx`-redirect gatekeeper only strips the extension/configured prefix, it doesn't know a page
moved or that casing varies. Two new opt-in `site.jfx`/`site.cfg` flags, both default-off (zero
behavior change for every other site):

- **`CaseInsensitivePages: true`** [#REQ-CASEPAGE-01-01] — lowercases the page filename (not
  `cms.pageId` itself, so anything else keyed off pageId downstream still sees the URL's real
  case) before the lookup, so `/calc/RUReady`, `/calc/RuReady`, `/calc/ruready` all resolve to one
  real, lowercase-named file regardless of which casing the inbound link used.
- **`LegacyPagePrefixes: ["calc_"]`** [#REQ-CASEPAGE-01-02] — if the plain page name isn't found,
  retries it under each listed prefix in order (e.g. `abcalc` -> `calc_abcalc`) until one exists.
  Deliberately **not** a maintained old-name -> new-name table — explicitly rejected as an
  approach (a hidden map "all over the place" to keep in sync is its own maintenance burden,
  exactly the kind of thing that silently rots). This has nothing per-page to maintain at all:
  the answer is just "which file actually exists on disk," so a page added or renamed under one of
  these prefixes later works automatically, with no corresponding table entry to remember.
- First real use: `mmm`'s ~90 old `/calc/<ashx-or-flat>`-style links (absolute and relative, with
  and without a `/calc/` segment) all resolve correctly after renaming the 58 affected pages to
  `calc_<name>.cfg` and setting both flags — verified end-to-end through the full redirect chain
  for both link styles, plus confirmed a genuinely nonexistent page still 404s (the fallback
  doesn't swallow real 404s).

## CmdDispatch: a Handler Can Return a Non-JSON Response [#REQ-API-13]

`/runcmd`/`/pubcmd` cmd handlers were, in practice, unable to return anything but a JSON response
— even though `app.js` already has a fully working `resultType == 'file'` branch (raw
`createReadStream(...).pipe(res)`, used for ordinary static files), a handler setting
`cms.resultType = 'file'` (+ `fileFullPath`/`mimeType`) had it silently overwritten back to
`'json'` immediately afterward. Root cause, in `require/iesCommon.js`:
`CmdDispatch()` always does `ret.ReturnJson = this.ReturnJson` after any handler runs (success or
not), and `ReplaceTags()` (the generic `[[tag]]` engine every tag goes through, not something
`cmd`-specific) has its own unconditional step: `if (ret.ReturnJson) { cms.ReturnJson = ...;
cms.resultType = 'json'; }`. Since `this.ReturnJson` starts as `{}` (truthy in JS even when
empty) and most handlers never need to touch it when they're taking over the response
themselves, that check fired every time, regardless of what the handler had just set
`resultType` to.

Found and fixed while building `websites/upvnews/cmd/backup/download_pub.js` (streams a DB backup
zip back as a raw file, see that site's own `CLAUDE.md` for the full feature) — the first cmd
handler on any site to ever try returning something other than JSON through this path. **Fix**,
narrowly scoped inside `CmdDispatch()` itself (not the generic `ReplaceTags()` logic every other
tag relies on): only propagate `ReturnJson` (and let `ReplaceTags()`'s own json-forcing check
fire) when the handler left `resultType` as the `'json'` `CmdDispatch()` itself set by default:

```js
await entry.handler(this);
if (this.resultType === 'json') { ret.ReturnJson = this.ReturnJson; }
```

Every pre-existing handler, on every site, leaves `resultType` as `'json'` — this changes nothing
for any of them; confirmed by re-testing `websites/upvnews/cmd/articles/upload_pub.js` (a normal
JSON-returning handler) after the fix, still returns identical JSON as before. Confirmed the fix
itself works end-to-end: `backup/download`'s response came back byte-identical to the real file
on disk, with the correct `Content-Type: application/zip`, after the fix — and reproduced the
original bug first (`{}`/`application/json`) to be sure the diagnosis was right before changing
anything.

## Long-Lived Cookies via cms.newCookies [#REQ-COOKIE-01]

`cms.newCookies` (the generic mechanism any engine/handler uses to ask `app.js` to set a cookie on
the response) only ever produced a **session cookie** — no `Max-Age`/`Expires` at all — no matter
which site or code path set it. Every existing caller sets a plain string value
(`cms.newCookies.someKey = 'someValue'`), and `app.js`'s cookie-writing code built the
`Set-Cookie` header as `key=value; Path=/` with nothing else. That's fine for things like
`redirect_after_login` (meant to live only long enough to survive one login round-trip), but there
was no way for any site to ask for a cookie that survives the browser closing.

**Found needing this:** `websites/mmm`'s "free download" feature (`#MMM-FREE-DOWNLOAD-01` in that
site's own `CLAUDE.md`) — a cookie that remembers "this visitor already typed a name/email once"
so they're not asked again on every future download, for as long as realistically possible, not
just for the current browser session.

**Fix**, in `app.js`: a new helper, `buildCookieHeaders(cms)`, replaces the three near-identical
inline loops over `Object.entries(cms.newCookies || {})` that previously lived separately in the
`'html'`, `'redirect'`, and (newly) `'file'` `resultType` branches. It accepts two value shapes on
any `cms.newCookies` entry:
- A **plain string** (unchanged, existing behavior) → session cookie, `key=value; Path=/`.
- An **empty string** (unchanged, existing behavior) → clears the cookie, `key=; Max-Age=0; Path=/`.
- A **`{ value, maxAge }` object** (new) → persistent cookie, `key=value; Path=/; Max-Age=<maxAge
  in seconds>`. Example: `cms.newCookies.mmmFreeInfo = { value: '1', maxAge: 60 * 60 * 24 * 365 };`
  for a one-year cookie.

Zero impact on any existing caller — every current use of `cms.newCookies` anywhere in the
codebase (`cms.newCookies.mimic`, `.redirect_after_login`, etc.) passes a plain string, which
`buildCookieHeaders()` handles exactly as the old inline code did.

**Also extended cookie-setting to the `'file'` resultType branch**, which previously didn't apply
`cms.newCookies` at all (only `'html'`/`'redirect'` did) — a handler/engine that sets
`cms.resultType = 'file'` (see `#REQ-API-13` above for that mechanism) can now also set a cookie
in that same response, via `res.setHeader('Set-Cookie', [...])` (Node supports an array value for
multiple `Set-Cookie` headers in one response). This is what lets mmm's free-download gate set the
long-lived cookie and stream the file in a single request/response, rather than needing a
redirect round-trip just to get both to happen.

## Ideas

- Make FlexJson object iterable + easy way to convert to a traditional JSON object
