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
// themselves aren't clickable in this Jodit build. So there's no one-click "jump to this source's
// root" once inside the other one. Mitigated by picking a sensible starting source (images, since
// that's almost always the larger/more-used of the two) when the dialog first opens — from there,
// admins can still drill into "files"'s subfolders via the tree, same mechanism either way.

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

// BrowseMedia(): opens the standalone Files & Images manager. No target field, so the selection
// callback is a no-op — picking a file just lets the admin see/copy its URL via Jodit's own
// preview, nothing needs inserting anywhere.
function BrowseMedia() {
	try {
		var jodit = getAdminFilebrowserLauncher();
		jodit.filebrowser.state.currentSource = 'images'; // see "Reaching a source's bare root" above
		jodit.filebrowser.open(function () { }, false);
	} catch (err) {
		console.log(err);
		alert('Could not open the file browser: ' + (err && err.message ? err.message : err));
	}
}
