// cmsCommon/src/admin-filebrowser-launch.js
//
// Backend for the admin dashboard's "Files & Images" tile (cmsCommon/pages/admin.cfg) and the
// matching sidebar nav item (cmsCommon/templates/menu_admin.cfg, via [[menu:admin]] — present on
// nearly every admin page). Both used to call a dead `FileBrowse('~none','')` defined in
// admin-editlist.js, which only loads on record-edit pages and instantiates `new CKFinder()` — a
// commercial library never vendored into this project (see PRD.md's #REQ-RICHTEXT-01: Jodit
// replaced CKEditor/CKFinder entirely). So on every admin page this was 100% dead: either
// `FileBrowse is not defined` (pages that don't load admin-editlist.js, including the dashboard
// itself) or `CKFinder is not defined` (the few that do). This file replaces it with a real,
// working implementation — loaded on every admin template (see layout_admin.cfg,
// layout_admin_dashboard.cfg, layout_admin_vue.cfg) rather than tucked inside admin-editlist.js,
// since the dashboard tile specifically needs it and the dashboard never loads that file.
//
// *** Standalone launch, no toolbar ***
// A richtext field's Jodit instance opens its FileBrowser only as a side effect of clicking that
// field's own Image/File toolbar button (see admin-editlist.js's ensureJoditFileSourceControls()/
// ensureJoditFileBrowserSourceHook()). This "Files & Images" launcher has no richtext field, no
// toolbar, and nothing to insert into — it's pure "manage & upload media" (per admin.cfg's tile
// description). Confirmed live (headless Chrome against the real vendored jodit.min.js) that a
// Jodit instance built on a hidden, never-displayed host element still produces a fully working
// `.filebrowser`/`.uploader` pair whose `.filebrowser.open(callback, onlyImages)` opens the exact
// same real dialog, with no toolbar/editable-area ever needing to render.
//
// *** Both sources, one dialog, via Jodit's native tree sidebar ***
// Confirmed live: the tree/sidebar panel (shown by Jodit's own default `showFoldersPanel:true`)
// renders every entry browseImages_admin.js's `folders` action returns in `data.sources` as its
// own labeled, independently-navigable group — and that action now always returns BOTH "images"
// and "files" (see that file's own header comment) specifically so this one dialog can show both
// without a second link. Clicking a subfolder under either group correctly switches
// `state.currentSource`, confirmed via a real captured request.
//
// *** Reaching a source's bare root ***
// The tree only renders actual subfolders as clickable nodes — the "images"/"files" group labels
// themselves aren't clickable in this Jodit build, and on a real site content/images/ and
// content/files/ are usually flat (no subfolders at all), so there may be NOTHING to click under
// either group — confirmed by the person this was built for, hitting exactly that after deploying
// it: "the two options show up... but they are not clickable. I am stuck in just one folder."
//
// Investigated whether Jodit has its own mechanism for this: the tree's "openFolder.filebrowser"
// event handler special-cases a folder literally named "." to mean "this source's root" — but it
// hardcodes the result to `DEFAULT_SOURCE_NAME` (Jodit's own internal default source name, not
// necessarily "images" or "files") regardless of which group's "." was clicked, so it can't
// switch to a SPECIFIC source reliably and was a dead end.
//
// Fixed by making the "images"/"files" group labels clickable ourselves, bypassing Jodit's tree
// click-handling entirely: `jodit.filebrowser.tree.container` is a stable DOM node (built once at
// FileBrowser construction, confirmed in the vendored source — only its children get replaced on
// every re-render, so one delegated listener survives across source/folder switches). A click
// there, that lands on a `.jodit-file-browser-tree__source-title` label, reads that label's own
// text ("images"/"files") and writes directly to `jodit.filebrowser.state.currentPath`/
// `.currentSource` — the exact same reactive `state` object admin-editlist.js's `beforeOpen` hook
// already writes to for the richtext Image/File buttons, confirmed live there to correctly
// trigger a real re-fetch. Confirmed live here too before shipping this fix.

var adminFilebrowserLaunchInstance = null;

function getAdminFilebrowserLauncher() {
	if (adminFilebrowserLaunchInstance) { return adminFilebrowserLaunchInstance; }
	var host = document.createElement('div');
	host.style.display = 'none';
	document.body.appendChild(host);
	adminFilebrowserLaunchInstance = Jodit.make(host, {
		uploader: {
			url: '/runcmd?cmd=admin/uploadImage',
			withCredentials: true,
			// Must match the field name cmsCommon/cmd/admin/uploadImage_admin.js reads from the
			// parsed multipart body (files.file).
			filesVariableName: function () { return 'file'; },
			error: function (e) { alert('Upload failed: ' + (e && e.message ? e.message : e)); }
		},
		filebrowser: {
			ajax: { url: '/runcmd?cmd=admin/browseImages' },
			permissions: { url: '/runcmd?cmd=admin/browseImages' }
		}
	});
	return adminFilebrowserLaunchInstance;
}

// Makes the sidebar's "images"/"files" group-label text clickable, switching the dialog straight
// to that source's root — see "Reaching a source's bare root" above for why this exists and how.
// Idempotent per Jodit instance (checked via a flag on the tree container itself) since
// BrowseMedia() calls this every time it opens, but getAdminFilebrowserLauncher() only builds
// one Jodit instance total, reused across every open.
function ensureAdminFilebrowserSourceLabelsClickable(jodit) {
	var treeContainer = jodit.filebrowser.tree.container;
	if (treeContainer.__sourceLabelClickAttached) { return; }
	treeContainer.__sourceLabelClickAttached = true;
	treeContainer.addEventListener('click', function (ev) {
		var titleEl = ev.target.closest && ev.target.closest('.jodit-file-browser-tree__source-title');
		if (!titleEl) { return; }
		jodit.filebrowser.state.currentPath = '';
		jodit.filebrowser.state.currentSource = titleEl.textContent.trim();
	});

	// Plain text with no visual cue is exactly how this bug got missed — add one, once, globally
	// (the label elements themselves get recreated on every tree re-render, so a per-element
	// style wouldn't survive; a global stylesheet rule does).
	if (!document.getElementById('admin-filebrowser-source-title-style')) {
		var style = document.createElement('style');
		style.id = 'admin-filebrowser-source-title-style';
		style.textContent = '.jodit-file-browser-tree__source-title { cursor: pointer; } ' +
			'.jodit-file-browser-tree__source-title:hover { text-decoration: underline; }';
		document.head.appendChild(style);
	}
}

// BrowseMedia(): opens the standalone Files & Images manager. No target field, so the selection
// callback is a no-op — picking a file just lets the admin see/copy its URL via Jodit's own
// preview, nothing needs inserting anywhere.
function BrowseMedia() {
	try {
		var jodit = getAdminFilebrowserLauncher();
		jodit.filebrowser.state.currentSource = 'images'; // see "Reaching a source's bare root" above
		jodit.filebrowser.open(function () { }, false);
		ensureAdminFilebrowserSourceLabelsClickable(jodit);
	} catch (err) {
		console.log(err);
		alert('Could not open the file browser: ' + (err && err.message ? err.message : err));
	}
}
