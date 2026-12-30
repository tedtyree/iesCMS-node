var eClass,fDirty,fSingleRecord,urlObj,world,sworld,urlParent,eCmd,SearchConfig,recType,RemoveOK=false,currPageNum="&page=1";
// gUserEntersNewKey: mirrors the eclass config's UserEntersNewKey (server default "true" when
// absent — see require/iesCommon.js's "editlist-info" case). false = DB generates the primary
// key on INSERT (bigserial/sequence), so GenForm() hides/defaults that field when adding a
// record. Set from SetHeader()'s editlist-info response below.
var gUserEntersNewKey=true;
// joditInstances: Jodit (WYSIWYG) editor instances created for "richtext" fields, keyed by the
// rt_-prefixed textarea id they replace. Jodit.instances exists too, but its key format isn't
// documented, so we track our own mapping instead of relying on it.
var joditInstances={};

// ensureJoditTableFloatControls: adds "Float left"/"Float right" toggle buttons to the popup
// toolbar Jodit shows when a table/cell is selected (...popup.cells — an array Jodit itself
// builds at script-load time, already holding its own built-in controls like valign/addcolumn/
// addrow/deleteTable). Pushed onto that array from here rather than patched into the vendored
// cmsCommon/src/vendor/jodit/jodit.min.js file itself, so a future Jodit version bump there needs
// no re-patching.
//
// IMPORTANT: this vendored build (v4.22.3) does NOT expose "Jodit.Config" publicly at all — only
// internal webpack modules reference the Config class directly. The one confirmed-real public
// static is "Jodit.defaultOptions", a lazy-singleton getter (`e.__defaultOptions ||
// (e.__defaultOptions = new e)`) whose own constructor never own-sets `.popup`, so
// `Jodit.defaultOptions.popup` resolves via the prototype chain to the exact same shared `popup`
// object every other internal module reads — mutating `.cells` here is globally visible the same
// way patching Config.prototype would have been. (A first attempt at this used
// "Jodit.Config.prototype.popup.cells", which is silently undefined in this build — the guard
// below returned early every time, adding nothing, with no visible error.)
//
// Each control's exec(editor, target) is called with `target` already the selected <table>
// element (confirmed in the vendored build: the cell-selection plugin resolves the closest
// <table> before firing "showPopup", not just the clicked cell) — no DOM traversal needed here.
//
// Float + margin are plain inline styles written straight onto the saved <table> (baked into the
// richtext field's HTML on Save, not a stylesheet rule) — deliberately so no site-wide CSS file
// needs to exist, or be remembered, for a floated table to render correctly on any site. Each
// button is a toggle, mirroring Jodit's own built-in "headerrow" control: clicking the active one
// again clears the float (satisfies "turn the float off" with no separate button needed);
// clicking the other one switches directly from one side to the other.
function ensureJoditTableFloatControls() {
	if (typeof Jodit === 'undefined' || !Jodit.defaultOptions || !Jodit.defaultOptions.popup || !Jodit.defaultOptions.popup.cells) { return; }
	var cells = Jodit.defaultOptions.popup.cells;
	if (cells.some(function (c) { return c && c.name === 'floatleft'; })) { return; } // already added

	function setTableFloat(table, value) {
		table.style.float = value;
		// A floated table with no margin runs text right up against it — these gutters are a
		// reasonable default "frame" look, not a precise match to any one existing article.
		table.style.margin = value === 'left' ? '0 15px 10px 0'
			: value === 'right' ? '0 0 10px 15px'
			: '';
	}

	// Deliberately NOT icon:"left"/"right" — those are the exact icon names the built-in "align"
	// control (cell text-align) already uses, which is why the first version of these buttons
	// looked identical to the text-align icons. Jodit's Icon.getIcon() passes through literal
	// inline SVG markup as-is (`if (/<svg/i.test(t)) return t;` — confirmed in the vendored
	// build), so no icon-registration step is needed; these two arrow glyphs are written in the
	// same stroke style as Jodit's own bundled icons (viewBox 0 0 24 24, stroke="currentColor",
	// stroke-width 2.5) so they read as native rather than a mismatched add-on.
	var ARROW_LEFT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 5l-7 7 7 7"/></svg>';
	var ARROW_RIGHT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>';

	cells.push(
		{
			name: 'floatleft',
			icon: ARROW_LEFT_SVG,
			tooltip: 'Float table left (click again to remove)',
			isActive: function (editor, target) { return target && target.style && target.style.float === 'left'; },
			exec: function (editor, target) { setTableFloat(target, target.style.float === 'left' ? '' : 'left'); }
		},
		{
			name: 'floatright',
			icon: ARROW_RIGHT_SVG,
			tooltip: 'Float table right (click again to remove)',
			isActive: function (editor, target) { return target && target.style && target.style.float === 'right'; },
			exec: function (editor, target) { setTableFloat(target, target.style.float === 'right' ? '' : 'right'); }
		}
	);
}

// ensureJoditFileSourceControls: makes Jodit's Image and File toolbar buttons land in separate
// backend folders (content/images/ vs content/files/) instead of sharing one. Jodit gives the
// Image and File controls exactly one global `uploader.url`/`filebrowser.ajax.url` per editor
// instance — there's no per-button backend URL in its own config surface (confirmed by driving a
// real headless Chrome against the actual vendored jodit.min.js and inspecting the real network
// requests: with no further setup, both buttons send the exact same, indistinguishable request).
// What genuinely differs per button, confirmed the same way, is `state.onlyImages` on the
// FileBrowser — Jodit itself sets that correctly (true for Image, false for File) before either
// button's dialog opens, but never acts on it beyond filtering the already-fetched file list
// client-side.
//
// Two separate, independent hooks are needed — one per dialog tab — because they're two separate
// code paths inside Jodit with no shared signal between them:
//
//   1. Upload tab: wrap the public `Jodit.defaultOptions.controls.image/file.popup` functions
//      (same "extend, don't replace" technique as ensureJoditTableFloatControls() above — the
//      wrapped function is called with the exact same arguments and its return value passed
//      through unchanged) to call `editor.uploader.setSource('images'|'files')` right before
//      delegating to Jodit's own, untouched control function. `editor.uploader` (`Jodit.
//      prototype.uploader`, a real cached getter) is the SAME Uploader instance both controls'
//      Upload tab ends up using, so setting `.source` here is what makes the resulting upload
//      POST's "source" field — read by uploadImage_admin.js — come out "images" or "files".
//   2. Browse tab: listen for `beforeOpen` on `editor.filebrowser` (`Jodit.prototype.filebrowser`,
//      also a real cached getter, with its own event emitter and reactive `state`) and set
//      `state.currentSource` from `state.onlyImages` right before the dialog's own AJAX "files"/
//      "folders" request goes out — which is what browseImages_admin.js reads as `source`.
//
// Both were verified end-to-end against the real network requests (not just read from the
// vendored source) before being wired in here.
function ensureJoditFileSourceControls() {
	if (typeof Jodit === 'undefined' || !Jodit.defaultOptions || !Jodit.defaultOptions.controls) { return; }
	var controls = Jodit.defaultOptions.controls;
	if (!controls.image || !controls.file || controls.image.popup.__fileSourceWrapped) { return; } // already wrapped

	var origImagePopup = controls.image.popup;
	controls.image.popup = function (editor) {
		try { editor.uploader.setSource('images'); ensureJoditFileBrowserSourceHook(editor); } catch (err) { console.log(err); }
		return origImagePopup.apply(this, arguments);
	};
	controls.image.popup.__fileSourceWrapped = true;

	var origFilePopup = controls.file.popup;
	controls.file.popup = function (editor) {
		try { editor.uploader.setSource('files'); ensureJoditFileBrowserSourceHook(editor); } catch (err) { console.log(err); }
		return origFilePopup.apply(this, arguments);
	};
	controls.file.popup.__fileSourceWrapped = true;
}

// Attaches the Browse-tab half of the fix above to one specific Jodit instance (the FileBrowser,
// unlike the Image/File controls, is per-instance, not shared editor-wide — each richtext field's
// own Jodit instance needs its own listener). Deliberately called from inside the two wrapped
// popup functions above — the first time the admin actually clicks that field's Image or File
// button — rather than eagerly right after Jodit.make(): merely touching the `editor.filebrowser`
// getter (even just to attach a listener, without ever calling `.open()`) was confirmed, against
// a real browser session, to fire a real, immediate AJAX "files" listing request of its own — a
// genuine Jodit-internal side effect of constructing the FileBrowser plugin, nothing to do with
// this listener. Touching it unconditionally after every Jodit.make() would mean one wasted
// network round-trip per richtext field on every single form load, even for a field whose
// Image/File buttons are never touched. Deferring to first click bounds that cost to fields the
// admin actually uses, and the `__fileBrowserSourceHookAttached` guard keeps a second/third click
// on the same field from registering the listener more than once.
function ensureJoditFileBrowserSourceHook(jodit) {
	if (jodit.__fileBrowserSourceHookAttached) { return; }
	jodit.__fileBrowserSourceHookAttached = true;
	try {
		var browser = jodit.filebrowser;
		browser.e.on('beforeOpen', function () {
			browser.state.currentSource = browser.state.onlyImages ? 'images' : 'files';
		});
	} catch (err) { console.log(err); }
}

$.extend({
  getUrlVars: function(){
    var vars = [], hash;
    var hashes = window.location.href.slice(window.location.href.indexOf('?') + 1).split('&');
    for(var i = 0; i < hashes.length; i++)
    {
      hash = hashes[i].split('=');
      vars.push(hash[0]);
      vars[hash[0]] = hash[1];
    }
    return vars;
  },
  getUrlVar: function(name){
    return $.getUrlVars()[name];
  }
});

$(document).ready(function(){
   // On Page Load...
   // Getting eclass URL parameter...
	eClass = $.getUrlVar('eclass');
	sworld="";
	world = $.getUrlVar('world'); if (!(world)) { world=""; } else { sworld="&world=" + world }
	urlObj = $.trim($.getUrlVar('obj'));
	urlParent = $.trim($.getUrlVar('parent'));
	if (eClass) { $('#editlist_search').html("eclass=" + eClass); }
	else { $('#editlist_search').html("&nbsp;<br/>&nbsp;<br/>Class not specified.&nbsp;<br/>&nbsp;<br/>&nbsp;<br/>"); }
	$('#editlist_loading').show();
	$('#editlist_search').hide();
	$('#editlist_form').hide();
	
	//Bind this keypress function to the search field...
	$('#fltSearch').keypress(function (evt) {
		var charCode;     
		if(evt.keyCode) charCode = evt.keyCode; //IE
		else charCode = evt.which; //firefox	  
		if (charCode  == 13) { return false; } //Disable Enter key
		});

	GetSearchFields();  //*** This will keep the form from thinking we entered a search.
		
	// Setup Header - the initial list/record query below must wait for this to finish
	// (SetHeader sets the global SearchConfig that ReturnSearch()/OpenItem() both read):
	// these used to fire as two independent, unordered AJAX calls, and whichever request
	// happened to come back first decided whether SearchConfig was populated yet -
	// SearchConfig losing that race threw "Cannot read properties of undefined (reading
	// 'SearchList')" inside ReturnSearch's try/catch (silently logged, grid fell back to
	// "No rows found"). Nesting the query inside SetHeader's own $.post callback below
	// removes the race instead of guessing at a delay.
	ts=new Date().getTime();
	$.post("/runcmd?cmd=editlist-info&ts=" + ts,{ eclass: eClass },
		function(data) {
			SetHeader(data);

			// Query Initial
			ShowPanel('loading');
			if (urlObj=="") {
			  SendSearch();
			  FormClean();
			  fSingleRecord=false;
			  }
			else {
			  fSingleRecord=true;
			  OpenItem(urlObj,"OBJ")
			  }
		});
 });
 
  function SetHeader(sData) {
    var vData={},s1,s2,k,t,uTableName,vTableName;
	try {
		vData = JSON.parse(sData);
	} catch {}
	vTableName=vData['Title'];
	if ($.getUrlVar('TableName')) {uTableName = unescape($.getUrlVar('TableName') + '');}
	if ($.trim(uTableName)!="") {vTableName=uTableName;}
    $('#editlist_title').html(vTableName);
	if ('AddLink' in vData) {
			$('#editlist_add1').attr('onClick','window.location="' + vData['AddLink'] + '"');
			$('#editlist_add2').attr('onClick','window.location="' + vData['AddLink'] + '"');
		}
	SearchConfig = vData;
	if (!SearchConfig) {SearchConfig = {};}
	if (!SearchConfig.SpecialFlags) {SearchConfig.SpecialFlags = "";}
	gUserEntersNewKey = (('' + (SearchConfig.UserEntersNewKey === undefined ? 'true' : SearchConfig.UserEntersNewKey)).toLowerCase() == 'true');
	RemoveOK=false;
	try {
		if (vData['RemoveOK'].toLowerCase()=='true') { RemoveOK=true; $('#remove_ok').show(); }
	} catch (err3) { }
	
	t="";
	try { t=vData['RecType'];  } catch (err4) { }
	if (t) {recType=t;}
	
	}
	
function SearchPage(npage) {
	ShowPanel('loading');
	SendSearch("",npage); //FUTURE: determine reloadFlag?
}
	
function SendSearch(reloadFlag,newpage) {
	var sReload,ts;
	sReload="";
	//currPageNum is preset to the default and retains the most recent page number
	if (reloadFlag) { sReload="&reload=" + reloadFlag; }
	if (newpage) { currPageNum="&page=" + newpage; }
	//alert(currPageNum);
	ts=new Date().getTime();
	$.post("runcmd?cmd=editlist-json&ts=" + ts + "&eclass=" + eClass + "&parent=" + urlParent + sworld + sReload + currPageNum,$('#editlist_searchform').serialize(),
		function(data) { ReturnSearch(data); });
	//ShowPanel('loading');
}

function ReturnSearch(sData) {
	let newHtml = '<table width="100%" class="tabletext" style="with:100%;">';
	let rows = 0;
	try {
		if (SearchConfig.SearchList) {
			// first build header row
			newHtml += '<tr class="EditListTitles">';
			for (var k of SearchConfig.SearchList) {
				let alias = k.Alias || k.Field;
				// future: hide column if width=0? Or special flag set?
				newHtml += '<th>' + $('<div>').text(alias).html() + '</th>';
			}
			newHtml += '</tr>';
			if (sData.data) {
				// build each data row
				for (var row of sData.data) {
					newHtml += '<tr>';
					// build link to open/edit record
					let pk = "";
					if (SearchConfig.PrimaryKey) { pk = row[SearchConfig.PrimaryKey] !== undefined ? row[SearchConfig.PrimaryKey] : row[SearchConfig.PrimaryKey.toLowerCase()]; }
					let link1a = "";
					let link1b = "";
					if (pk) { 
						link1a = '<a href="#" onclick="OpenItem(\'' + pk + '\',\'ROW\');return false;">';
						link1b = '</a>'; 
					}
					let link2a = "";
					let link2b = "";
					for (var k of SearchConfig.SearchList) {
						let field = (k.Field + '').replace(/\`/g,'');
						let j = row[field] !== undefined ? row[field] : row[field.toLowerCase()];
						if (j) { j = j + ''; } else { j = ''; }
						let flagsLower = k.Flags ? k.Flags.toLowerCase() : '';
						if (flagsLower.indexOf('l')>=0) {
							link2a = link1a;
							link2b = link1b;
						} else {
							link2a = "";
							link2b = "";
						}
						if (flagsLower.indexOf('u')>=0 && j) {
							// Field value is a URL, not display text - render a safe "View" link
							// (href attribute-escaped via jQuery, not HTML-escaped as text) instead
							// of showing the raw URL string.
							let viewLink = $('<a>', { href: j, target: '_blank', text: 'View' });
							newHtml += '<td>' + viewLink.prop('outerHTML') + '</td>';
						} else {
							newHtml += '<td>' + link2a + $('<div>').text(j).html() + link2b + '</td>';
						}
					};
					newHtml += '</tr>';
					rows=rows +1;
				}
			} // end if sData.data
		} // end if SearcList
		newHtml += '</table>';
	} catch (e) { console.log(e); rows=0;}
	if (rows == 0) {newHtml = '<table><tr><td>No rows found.</td></tr></table>';}

	$('#editlist_search').html(newHtml);
	ShowPanel('search');	
}
var vSearch,vHistory;
var RepeatTimer=false, SameCount=0, DirtyFlag=false, TimerID=-1;

function SetSearchTimer(SetRepeatTimer) {
	// Set timer to check the filter value every .2 seconds ...
	ResetSearchTimer();
	RepeatTimer=SetRepeatTimer;
	TimerID = setInterval("CheckSearch();",200);
	SameCount=0;
   }

   function ResetSearchTimer() {
	// Reset timer
	if (TimerID != -1) {
		// Clear Timer
		clearInterval(TimerID);
	}
   }

   function CheckSearch() {
	var changed=false, ResetTimer=false;

	ResetSearchTimer();
	if (vSearch != $('#fltSearch').val()) { changed=true; }
	if (vHistory != $('#fltHistory').is(':checked')) { changed=true; }
	if (changed) {
		SameCount=0;
		DirtyFlag=true;
		GetSearchFields();
		} 
	else {SameCount=SameCount+1;}
	if (SameCount>=4) {
		//*** Time to requery...
		if (DirtyFlag) {SendSearch();}
		SameCount=0;
		DirtyFlag=false;
		//Only restart timer if we are in continuous mode (cursor is in Search text box)
		if (RepeatTimer) {ResetTimer=true;}
		}
	else { ResetTimer=true; }  //We always have to reset timer if the .8 sec is not up yet.
	if (ResetTimer) {TimerID = setInterval("CheckSearch();",200);}
   }
   
   function GetSearchFields() {
   		vSearch = $('#fltSearch').val(); 
		vHistory = $('#fltHistory').is(':checked');
		}
		
function OpenItem(sItem,sType,worldOpt) {
	var ts;
	$('#editlist_form').html("");
	ShowPanel('loading');	
	if (arguments.length < 3) {worldOpt="";}
	if (worldOpt=="") {worldOpt=sworld;}
	//FUTURE: Account for multiple primary key fields.  Current method only allows for one primary key field.
	if(sType) {recType=sType;}
	ts=new Date().getTime();
	if (recType=="OBJ") {
	  $.post("/runcmd?cmd=editlist-obj&ts=" + ts,{ "objworld": worldOpt, "eclass": eClass, "id": sItem, "parent": urlParent },
		function(data) { SetItem(data); });
	} else {
	  $.post("runcmd?cmd=editlist-record&ts=" + ts,{ "objworld": worldOpt, "eclass": eClass, "id": sItem, "parent": urlParent },
		function(data) { SetItem(data); });
	}
}

function SetItem(sData,sItem) {
	var form = GenForm(sData.editfields, sData.data, sData.PrimaryKey, sData.id, sData.defaults || {});
	$('#editlist_form').html(form);
	$('#editlist_form :input').change( function() {FormDirty();} );   // DEBUG DEBUG DEBUG - fix here!!! WORK FUTURE

	//*** REPLACE/CONVERT all rt_ text boxes to become a Jodit WYSIWYG editor...
	var $textareas = $("textarea");
	if ($textareas.length) {
       $textareas.each(function () {
	     if (this.id.substring(0,3)=='rt_') {
		  		try {
					ensureJoditTableFloatControls();
					ensureJoditFileSourceControls();
					var jodit = Jodit.make('#' + this.id, {
						uploader: {
							url: '/runcmd?cmd=admin/uploadImage',
							withCredentials: true,
							// Must match the field name cmsCommon/cmd/admin/uploadImage_admin.js
							// reads from the parsed multipart body (files.file).
							filesVariableName: function () { return 'file'; },
							error: function (e) { alert('Image upload failed: ' + (e && e.message ? e.message : e)); }
						},
						// Setting filebrowser.ajax.url is what makes the Image-insert dialog show
						// a "Browse" tab at all (confirmed in the vendored jodit.min.js itself —
						// see cmsCommon/cmd/admin/browseImages_admin.js's header comment for how).
						// filebrowser.permissions.url is checked separately/literally (it does
						// NOT inherit from ajax.url the way items/folder do) — set it explicitly
						// so the UI actually asks our connector what it's allowed to do and hides
						// the Upload/Remove/Rename/Create-folder buttons our connector doesn't
						// implement, instead of showing them and erroring on click.
						filebrowser: {
							ajax: { url: '/runcmd?cmd=admin/browseImages' },
							permissions: { url: '/runcmd?cmd=admin/browseImages' }
						}
					});
					jodit.value = $(this).val(); // seed from the textarea's current content
					joditInstances[this.id] = jodit;
					} catch (err) { console.log(err); }
			}
       });
	}

	//*** Attach jQuery UI's Datepicker to every Type:date field, and wire its "reset" link...
	try {
		$('.datepicker').datepicker({ dateFormat: 'mm/dd/yy' });
		$('.cleardate').off('click').on('click', function (evt) {
			evt.preventDefault();
			$('#' + $(this).data('target')).val('').datepicker('refresh');
		});
	} catch (err) { console.log(err); }

	FormClean();
	eCmd="Save";

	ShowPanel('form');
	//alert('sflags=' + SearchConfig.SpecialFlags); //*** DEBUG
	if (SearchConfig.SpecialFlags) {
	  if ((SearchConfig.SpecialFlags.toLowerCase().indexOf('copybutton')>0) && (sItem!="*new*")) {
			$('#copy_panel1').show();
			$('#copy_msg1').show();
			$('#copy_msg1').html("");
		}}
	if (sItem!="*new*") {
		// Item is not 'new' so allow 'delete' or 'remove'
		$('#btn_delete1').removeAttr('disabled'); 
		$('#btn_delete2').removeAttr('disabled'); 
		if (RemoveOK==true) { $('#remove_ok').show(); } else { $('#remove_ok').hide(); }
		// FUTURE: need to fix this, but for now, SAVE is enabled here or disabled below
		$('#btn_save1').removeAttr('disabled');
		$('#btn_save2').removeAttr('disabled');
	} else {
		// Item is 'new' so there is no 'delete'/'remove' (just cancel form if you don't want to save new record)
		$('#btn_delete1').attr('disabled', 'disabled'); 
		$('#btn_delete2').attr('disabled', 'disabled');
		$('#remove_ok').hide();
		// FUTURE: Currently cannot support 'save' feature for a NEW item! (we would need the ObjID returned to us!)
		$('#btn_save1').attr('disabled','disabled');
		$('#btn_save2').attr('disabled','disabled');
	}
}

function gotoTop() {
	$('html, body').animate({ scrollTop: 160 }, 'fast');  // Scroll to the top
}

function ShowPanel(sPanel) {
    //First we hide everything
	$('#editlist_loading').hide();
	$('#editlist_search').hide();
	$('#editlist_form').hide();
	
	//Then we show what was requested
	switch(sPanel) {
		case "loading": //Loading panel - leave buttons - leave search
			$('#editlist_loading').show();
			break;
		case "search": //Load search panel and associated buttons + search form
			$('#editlist_search').show();
			$('#buttons_search1').show();
			$('#buttons_search2').show();
			$('#editlist_searchform').show();
			$('#buttons_save1').hide();
			$('#buttons_save2').hide();
			$('#copy_panel1').hide();
			$('#copy_msg1').hide();
			gotoTop();
			break;
		case "form": //Load form panel and associated buttons - NO search form
			$('#editlist_form').show();
			$('#buttons_save1').show();
			$('#buttons_save2').show();
			$('#editlist_searchform').hide();
			$('#buttons_search1').hide();
			$('#buttons_search2').hide();
			//$('#buttons_save1 > :input[name="Delete"]').attr('disabled', 'disabled'); // CURRENTLY NO DELETE - Change status=delete - FUTURE add this feature.
			//$('#buttons_save2 > :input[name="Delete"]').attr('disabled', 'disabled'); // CURRENTLY NO DELETE - Change status=delete - FUTURE add this feature.
			gotoTop();
			break;
		}

}

function clearRichTextEditors() {
	//*** First destroy all Jodit instances created for rt_ textareas...
	var $textareas = $("textarea");
	if ($textareas.length) {
       $textareas.each(function () {
	     if (this.id.substring(0,3)=='rt_') {
		  try { if (joditInstances[this.id]) { joditInstances[this.id].destruct(); } } catch (err) { }
		  delete joditInstances[this.id];
			}
       });
	}
}

function SaveItem(CloseAfter) {
    //**** NOTE: eClass and Item must be included it the form as a field (usually hidden).
	try {
	//*** First capture RichText text boxes and copy the content into the corresponding hidden field
		var $textareas = $("textarea");
		if ($textareas.length) {
			$textareas.each(function () {
				if (this.id.substring(0,3)=='rt_') {
					var instance = joditInstances[this.id];
					if (instance) { $(this).val(instance.value); }
					}
				});
			}
		if (recType=="OBJ") {
			$.post("/admin/EditWObj/EditList-SaveObj.aspx?cmd=" + eCmd + "&eclass=" + eClass + sworld,$('#editlist_form :input').serialize(),
				function(data) { SaveComplete(data,CloseAfter); })
					.error(function(jqXHR, status, error) { alert("Failed to save record. (err247)");
				//alert(status + ": " + error);
				});
			} else {
				// POST to runcmd — eclass in body, sworld dropped (server uses cms.siteId)
				var saveData = $('#editlist_form :input').serialize() + '&cmd=admin/saveRecord&eclass=' + encodeURIComponent(eClass);
				$.post('/runcmd', saveData,
					function(data) { SaveComplete(data, CloseAfter); })
					.error(function() { alert('Failed to save record. (err248)'); });
			}
		}
	catch (err) {
		alert('Failed to save record. (err312) '+err.message);
		}
	//**** FUTURE: we need some type of indicator that we are 'saving'... and also an indicator if there is an error.
}

function SaveComplete(sData,CloseAfter) {
	let ok = false;
	let errMsg = '';
	if (sData && typeof sData === 'object') {
		// JSON response from runcmd handler
		ok = (sData.success === true);
		if (!ok) { errMsg = sData.error || 'Unknown error'; }
	} else {
		// Legacy fallback: old ASPX returned plain text beginning with "Successful"
		ok = (typeof sData === 'string' && sData.substring(0,20).toLowerCase().indexOf('successful') >= 0);
		if (!ok) { errMsg = ('' + sData).replace('<br>','\n'); }
	}
	if (!ok) {
		alert('Error attempting to ' + eCmd + ' this record. (err249)\n' + errMsg);
		if (eCmd=='Delete' || eCmd=='Remove') { eCmd='Save'; }
		return;
	}
	eCmd="Save"; //*** Keeps us from making another 'copy' of the record.
	if (CloseAfter==false) { FormClean(); return; }
	if (fSingleRecord==false) {
	  ShowPanel('loading');
	  clearRichTextEditors();
	  SendSearch();  //*** requery incase the data changed while we were away.
	  FormClean();
	  }
	else { history.back(); }
}

function CancelEdit() {
 if (fDirty==true) { if (confirm("Are you sure you would like to cancel all changes?")!=true) { return false; } }
 if (fSingleRecord==false) {
   ShowPanel('loading');
   clearRichTextEditors();
   SendSearch();  //*** requery incase the data changed while we were away.
   }
 else { history.back(); }
}
 
function MakeCopy() {
	/* "Save" function will make the 'copy' based on eCmd */
	eCmd="Copy";
	
	$('#copy_panel1').hide(); // Don't need to copy this a second time.
	$('#copy_msg1').show();		
	$('#copy_msg1').html("*** COPY MADE *** &nbsp;");
	
	// *** You can't delete/remove a copy ***
	$('#btn_delete1').attr('disabled', 'disabled'); 
	$('#btn_delete2').attr('disabled', 'disabled');
	$('#remove_ok').hide();
	FormDirty(); // Indicates that we must 'save' the record before leaving the form
	
	alert('Copy made. New item will not be stored in the database until you "save" the item.');
	
	// FUTURE: Currently cannot support 'save' feature for a COPIED item! (we would need the ObjID returned to us!)
	$('#btn_save1').attr('disabled','disabled');
	$('#btn_save2').attr('disabled','disabled');
	
	/* FUTURE: WE NEED TO DISABLE THE COPY BUTTON HERE - IF IT IS VISIBLE */
}
function DeleteItem() {
			if (confirm("Are you sure you would like to DELETE this item?")!=true) { return false; }
			eCmd="Delete"; 
			SaveItem(true);
}

function RemoveItem() {
			if (confirm("Are you sure you would like to REMOVE this item?")!=true) { return false; }
			eCmd="Remove"; 
			SaveItem(true);
}

function FormDirty() {
	fDirty=true;
	$('#btn_save1').css('background','#90FF90');
	$('#btn_save2').css('background','#90FF90');
	$('#btn_saveclose1').css('background','#90FF90');
	$('#btn_saveclose2').css('background','#90FF90');
}

function FormClean() {
	fDirty=false;
	$('#btn_save1').css('background','');
	$('#btn_save2').css('background','');
	$('#btn_saveclose1').css('background','');
	$('#btn_saveclose2').css('background','');
}
// ****************************************************
// *** Routines to handle image select, etc.
// ****************************************************
var sFlag,sMid,iDist,sNext;
var iHist="";

  function RefreshMe() {
	if (self.document.RefreshForm.RefreshFlag.value=="CLOSED") { 
		// Using history.back is here to resolve a major Mozzila bug!
		if (iHist==1) { history.back(); }
		else { history.go(-iHist); }
}}

  function fullRefresh() {
  ShowPanel('loading');SendSearch('Y');
  }
  
  function CloseForm() {
	self.document.RefreshForm.RefreshFlag.value="CLOSED";
  }

  var whichbox="";

  function SetUrl(url) { 
    var txtBox=document.getElementById(whichbox);
    txtBox.value=url; 
  }

  function SetBox(theBox) {
    whichbox=theBox;
  }
  
 var fldFileBrowse;
  function FileBrowse(fldID,fldType) {
	fldFileBrowse=fldID;
						
	var finder = new CKFinder() ;
	finder.basePath = '/ckfinder/' ;
	finder.selectActionFunction = setFilePath;
	finder.popup() ;
	}
	
function setFilePath(sURL,data) {
	var e = document.getElementsByName(fldFileBrowse);
	if (e[0]) { e[0].value=sURL; }
	}

function NoBracket(sString) {  // remove qualifiers
  let noBracket=('' + sString).trim();
  //*** FOR MYSQL DATABASES...
  if (noBracket.substr(0,1)=="`") {
	  noBracket=noBracket.substr(1);
  		}
  if (noBracket.substr(noBracket.length -1,1)=="`") { noBracket=noBracket.substr(0,noBracket.length -1); }
  return noBracket;
	}

function cleanStr(sVal) {
	if (!sVal) { return ''; }
	return ('' + sVal).trim();
}
	
function GenForm(editFields, fieldData, primaryKey, id, defaults) {
	if (!defaults) { defaults = {}; }
	var ret = "";
debugger;
	//**********************************
	//******* GENERATE EDIT FORM
	//**********************************
	var bViewOnly=true;
    //If PermGen>1 Then bViewOnly=False
	bViewOnly=false; // FUTURE REMOVE THIS LINE
  	//If PermGen>1 AND (ErrMsg="") Then ... FUTURE CHECK FOR ERROR MESSAGE? IS THIS A FAILED SUBMIT?
	ret += "<table border=0 width=550 cellpadding=0><TBODY>";
	//If InStr(gParams.Param("SpecialFlags"),"CopyButton")>0 AND f_Key<>"*new*" Then _
	//Response.Write("<tr><td colspan=2 align=right>" & _
	//"<input type=submit name=Copy value='Copy to new record'>" & _
	//"</td></tr>")
	if (id.toLowerCase().trim() == "*new*") {
		ret += "<tr><td colspan=2 align=left>" +
			"<Font size=3 color=#309040><B>*** NEW RECORD ***</B>" +
			"</td></tr>";
	}

	// Hidden id field — included in serialized POST so the save handler knows which record to update
	ret += '<input type="hidden" name="id" value="' + id + '">';

    var safety=99999;
    for (const dFld1 of editFields) {
		let dValue="";
		let ShowField=true;
		let dFieldName=NoBracket(cleanStr(dFld1.Field));
		let sFlags=cleanStr(dFld1.Flags);
		if (id.toLowerCase().trim() != "*new*") { dValue=cleanStr(fieldData[dFieldName] !== undefined ? fieldData[dFieldName] : fieldData[dFieldName.toLowerCase()]); }
//	If ReshowForm=True Then
//		dValue=Request.Form("fld" & dFieldName)
//		If f_Key="*new*" AND InStr(sFlags,"p")>0 _
//			AND gUserEntersNewKey=False Then dValue="*new*"
//	End If
	if (id.toLowerCase().trim() == "*new*") {
//	   If ReshowForm<>True Then
		//*** Set PrimaryKey=*new*
		if (sFlags.indexOf("p")>=0 && gUserEntersNewKey==false) { dValue="*new*"; }
		for (const [zKey, zVal] of Object.entries(defaults)) {
		  if (NoBracket(zKey.toLowerCase().trim()) == dFieldName.toLowerCase().trim()) { dValue = zVal; }
		}
//	   End If
	   if (sFlags.indexOf("p")>=0 && gUserEntersNewKey==false) { ShowField=false; }
	   //if (('' + gParams.SpecialFlags).indexOf("ShowNew")>=0) { ShowField=true; } // DEBUG FUTURE PUT THIS BACK
	} // End If *new*

	if (ShowField==true) { ret += MakeEditRow(dFld1,dValue,"",null /*aEnv*/,null /*gParams*/,"both",bViewOnly,true); }
	
	safety=safety-1;
	if (safety<=0) { break; }
} // end for

// Additional admin fields
/* DEBUG FUTURE ADD THIS BACK INTO LOGIC
    if PermPriv >= 3 Then
      dFld2.MoveFirst
      Safety=99999
      Do While Not(dFld2.EOF)
	dValue=""
	If f_Key<>"*new*" Then dValue=rs.fGetS(NoBracket(dFld2.Item("FieldName") & "")) & ""
	If f_Key="*new*" Then
		For each zPair in Split(sDefaults,";")
		  zArr=Split(zPair,"=",2)
		  If NoBracket(lcase(trim(zArr(0))))=NoBracket(lcase(trim(dFld2.Item("FieldName") & ""))) Then dValue=zArr(1)
		Next
	End If
	'*** Assume that the primray key is not in this set.
	MakeEditRow(dFld2,dValue,"",aEnv,gParams,,bViewOnly,True)
	
        dFld2.MoveNext
	Safety=Safety-1
	If Safety<=0 Then Exit Do
      Loop
	  
    End If

	} // end do
) // end if PermPriv >= 3
*/
    ret += "</TBODY></table><br>";
	return ret;

} // end Function


//*** MakeEditRow()
//*** aFlds can be a SortedList of Parameter/Value pairs or a pParameters.pTable object
//*** also with Parameter/Value pairs available through the 'Item' method.
//***
//*** sCmd="field" - Create the field with no data
//*** sCmd="data" - add data to existing field
//*** sCmd="both" - Create the field and populate the data
//***
//*** NOTE: useFormatContent is the new method of creating fields (all text based)... EditList-Record.aspx uses this (EditList-Obj.aspx does not)
//***
function MakeEditRow(aFlds,dValue, sInterpret, objEnv, ggParams, 
	sCmd="both", bReadOnly=true, useFormContent=false) {
		defaultWidth = "150px";
		defaultHeight = "32px";
  var bld1;
  var bld2;
  var sAlias;
  var sFlags;
  var dField;
  var dField2;
  var nWidth;
  var nHeight;
  var sFieldType;
  var rsList;
  var zFlds;
  var sOpts;
  var sOpts2;
  var zObj;
  var newObj;
  var nOpt;
  var sCmd2;
  var safety;
  var eWorld;
  var mEditRow;


  bld1="";
  bld2="";
  sOpts="";
  sOpts2="";

  let ret = "";

  sCmd2=cleanStr(sCmd).trim();
// ret += "scmd=" + scmd + ", dValue=" + dValue + "<br>"; //DEBUG DEBUG DEBUG
  dField=NoBracket(aFlds.Field);
  dField2="fld" + dField;
  sFlags=cleanStr(aFlds.Flags);

  if (sFlags.indexOf("b")>=0) {
    bld1="<b>";
    bld2="</b>";
  }
  sAlias=cleanStr(aFlds.Alias);
  if (sAlias=="") { sAlias=dField; }

  sFieldType=cleanStr(aFlds.Type).toLowerCase();

  if (sFieldType != "question-yesno") {
    mEditRow="<tr><td width=200 valign=top>" + bld1 + sAlias + ":" + bld2 + "</td>";
  }

/*
  If Left(sFieldType,5)="lkup-" Then
	ON ERROR RESUME NEXT
	sOpts=""
	zFlds=Split(sFieldType,"-",3)  '*** Format: lkup-<WorldID>-<Lookup Set>
	rsList=objEnv.dbSrc.GetRS("SELECT Param, Title FROM wLookup " & _
		" WHERE WorldID='" & zFlds(1) & "' AND LookupSet='" & zFlds(2) & "' " & _
		" ORDER BY seq,Title")
	safety=999
	Do While rsList.Read()
	  If sOpts<>"" Then sOpts=sOpts & ","
                sOpts = sOpts & rsList.GetS(0) & ":" & rsList.GetS(1)
	  
	  safety=safety-1
	  If safety<=0 Then Exit Do
	Loop
	rsList.Close
	rsList=Nothing
	sFieldType="lkup"
	Err.Clear
	ON ERROR GOTO 0
  End If
  
  If sCmd2="field" OR sCmd2="both" Then
   If Left(sFieldType,6)="qlist-" or Left(sFieldType,7)="qlist2-" Then
	Dim s as string, v as String
	v=LCase(Trim(dValue & ""))
	'*** NOTE: List always starts with a blank row for qList
	sOpts2="<select name='fld" & dField & "'><option value=''></option>"
	ON ERROR RESUME NEXT
	zFlds=ggParams.Param(sFieldType)  '*** Get the SQL Statement from the specified qList parameter
	If Left(sFieldType,6)="qlist-" Then
		rsList=objEnv.dbSrc.GetRS(zFlds)  '*** Get the SQL list from the CONFIG DB
	Else
		rsList=wEnv.dbSrc.GetRS(zFlds) '*** Get the SQL list from the TARGET DB
	End If
	'sOpts="SQL=" & zFlds & "<br>" & sOpts   '**** DEBUG DEBUG DEBUG
	'sOpts="Current Value=" & v & "<br>" & sOpts   '**** DEBUG DEBUG DEBUG
	safety=999
	Do While rsList.Read()
		s=""
		If LCase(Trim(rsList.GetS(0) & ""))=v Then s=" Selected "
        sOpts2 = sOpts2 & "<option value='" & rsList.GetS(0) & "'" & s & ">" & rsList.GetS(1) & "</option>"
	  safety=safety-1
	  If safety<=0 Then Exit Do
	Loop
	rsList.Close
	rsList=Nothing
	Err.Clear
	ON ERROR GOTO 0
	sOpts2=sOpts2 & "</select>"
	sFieldType="opt2"
   End If 'Left(sFieldType,6)="qlist-" or Left(sFieldType,7)="qlist2-"
  End If ' sCmd2="field" OR sCmd2="both" 
  
  If Left(sFieldType,6)="class-" Then
	'*** Determine WORLD for EDIT CLASS (based on SESSION)
	'*** May differ from the objEnv World IF we are ADMIN
	eWorld=f_World
	If LCase(eWorld)<>LCase(Trim(Session("World") & "")) Then
		eWorld=Trim(Session("World") & "")
		'*** This is only allowed if we are using the ADMIN_WORLD
		If LCase(eWorld)<>LCase(ADMIN_WORLD) Then
			eWorld="!WORLD_NOT_FOUND!"
			'**** FUTURE: Normally there would be an error message here!
			'**** For now, we just plug ahead and let the rest fail because of the invalid eWorld
		End If
	End If

	zFlds=Split(sFieldType,"-",2)  '*** Format: class-<Class>  
	'*** Note for above: class must be in same world, but the class itself could certainly reference a class in another world

	'*** The class object can either have a hard coded list
	'*** or it can have a command to generate the list into the format...
	'***    <param>:<alias>,<param>:<alias>,...
	ON ERROR RESUME NEXT
	sOpts=""
	zObj=Nothing
 	If IsNumeric(zFlds(1) & "") Then 
		zObj=objEnv.GetObjByID(zFlds(1),eWorld)
	Else
		zObj=objEnv.WorldParamObj(zFlds(1),eWorld)
	End If
	sOpts=zObj.Param("Options")
	sFieldType="class"
	Err.Clear
	ON ERROR GOTO 0
  End If
  If Left(sFieldType,6)="plist-" Then
	sOpts=ggParams.Param(sFieldType)
	sFieldType="list"
  End If
*/
  //*** NOTE: bReadOnly may already be True (but that is OK - that means we must lock the field)
  if (sFlags.indexOf("l")>=0) { bReadOnly=true; }
  nWidth=cleanStr(aFlds.Width);
  if (nWidth=="" ) { nWidth=defaultWidth + ""; }
  nHeight=cleanStr(aFlds.Height);
  if (nHeight=="") { nHeight=defaultHeight; }

  //*** Config-driven dropdown: Type:"plist-<name>" gets its options from that same field
  //*** definition's "Options" property (set server-side by GenerateJsonRecord, resolved from
  //*** this eclass file's own top-level "plist-<name>" key) — same rendering path as the
  //*** hardcoded list- aliases just below.
  if (sFieldType.indexOf('plist-') === 0) {
    sOpts = cleanStr(aFlds.Options);
    sFieldType = 'list';
  }

  //*** For most drop-down lists we process them the same way but with a different list of options...
  //*** Here we set the option string and then change the field type to simply 'list'
  switch (sFieldType) {
    case "list-office":
		sOpts="AO,RES,CC,FAM";
		sFieldType="list";
		break;
    case "list-psn":
		sOpts="Primary,Secondary,No";
		sFieldType="list";
		break;
    case "list-yesno":
		sOpts="Yes,No";
		sFieldType="list";
		break;
    case "list-status2":
		sOpts="Active,Deleted";
		sFieldType="list";
		break;
    case "list-status3":
	case "list-status":
		sOpts="Active,Inactive,Deleted";
		sFieldType="list";
		break;
    case "list-status4":
		sOpts="New,Active,Inactive,Deleted";
		sFieldType="list";
		break;
    case "list-viewlevels1":
		sOpts="7:Hidden (Admin Only),3:Members Only,1:Members and Friends,0:Public (all website visitors)";
		sFieldType="list";
		break;
    case "list-wings-status":
		sOpts="New,GiveWings,Pending,Sold,Gone,WeKeep,Discard,Deleted";
		sFieldType="list";
		break;
  } // End switch
// ret += ">>>Add " + sFieldType + ", dValue=" + dValue + "<br>"; //DEBUG DEBUG DEBUG
  if (sCmd2=="field" || sCmd2=="both") {
   switch (sFieldType) {
    case "hidden":
		//*** NOTE: We are not creating a row this time (do not use mEditRow)
		ret += fAddHid(dValue,dField2);
		break;
    case "text":
		ret += mEditRow + "<td>";
// ret += "Add text box, dValue=" + dValue + "<br>"; //DEBUG DEBUG DEBUG
		ret += fAddTxtBox(dValue,dField2,nWidth,bReadOnly);
		ret += "</td>" + sInterpret + "</tr>";
		break;
	case "params": // *** Read-only display of a JSON-text column (e.g. messagelog.Params, the raw
	               // submitted form data). Renders no named input, so it's simply absent from the
	               // posted form and the save handler leaves the stored value untouched.
		ret += "<tr><td colspan=2 valign=top>" + bld1 + sAlias + ":" + bld2 + "<br>";
		ret += fAddParamsBox(dValue,nWidth,nHeight);
		ret += "</td>" + sInterpret + "</tr>";
		break;
	case "password":
		ret += mEditRow + "<td>";
		ret += fAddPwdBox(dField2,nWidth,bReadOnly);
		ret += "</td>" + sInterpret + "</tr>";
		break;
	case "date":
		ret += mEditRow + "<td>";
		ret += fAddDateBox(dValue,dField2,nWidth,bReadOnly);
		ret += "</td>" + sInterpret + "</tr>";
		break;
    case "list":
	case "lkup":
	case "class":
		ret += mEditRow + "<td>";
		ret += fAddDDown(dField2, ParseOptsString(sOpts), nWidth, dValue);
		ret += "</td>" + sInterpret + "</tr>";
		break;
		/*
	case "opt2"
		fAddLit(mEditRow & "<td>" & sOpts2 )
'		newObj=fAddDDown("fld" & dField, sOpts, nWidth)
'		GenerateOpts(newObj,sOpts,dValue)
		fAddLit("</td>" & sInterpret & "</tr>")
    case "question-yesno"
	'*** DOES NOT USE mEditRow
	fAddLit("<tr><td colspan=2 align=left valign=top>" & bld1 & sAlias & bld2 & "&nbsp;")
		sOpts="Yes,No"
		If useFormContent AND sOpts2="" Then 
			sOpts2=GenerateOpts2(sOpts,dValue)
			fAddDDown(dField2, sOpts2, nWidth)
		Else
			newObj=fAddDDown(dField2, sOpts, nWidth)
			GenerateOpts(newObj,sOpts,dValue)
			fAddLit("</td>" & sInterpret & "</tr>")
		End If 
		*/
    case "note": // *** NOTE: TITLE GOES ABOVE TEXT BOX
		ret += "<tr><td colspan=2 valign=top>" + bld1 + sAlias + ":" + bld2 + "<br>";
		ret += fAddNoteBox(dValue,dField2,nWidth,nHeight,bReadOnly);
		ret += "</td>" + sInterpret + "</tr>";
		break;
    case "richtext": // *** NOTE: TITLE GOES ABOVE RICH TEXT BOX
		// id is "rt_"-prefixed so SetItem()/SaveItem() upgrade it to/from CKEditor, but name
		// stays "fld<Field>" (not "rt_fld<Field>") so saveRecord_admin.js finds it when
		// serializing the form — it looks up body['fld' + fieldName] exactly.
		ret += "<tr><td colspan=2 valign=top>" + bld1 + sAlias + ":" + bld2 + "<br>";
		ret += "<textarea id='rt_" + dField2 + "' name='" + dField2 + "' cols=" + nWidth + " rows=" + nHeight + (bReadOnly ? " readonly" : "") + ">" + dValue + "</textarea>";
		ret += "</td>" + sInterpret + "</tr>";
		break;
		/*
	case "note2"  '*** NOTE: TITLE GOES TO THE LEFT OF TEXT BOX
		fAddLit(mEditRow & "<td>")
		fAddNoteBox(dValue,dField2,nWidth,nHeight,bReadOnly)
		fAddLit("</td>" & sInterpret & "</tr>")
	case "paramnote" '*** NOTE BOX w/ Vertical Bars "|" changed to carriage returns
		fAddLit("<tr><td colspan=2 valign=top>" & bld1 & sAlias & ":" & bld2 & "<br>")
		fAddNoteBox(Replace(dValue,"|",vbNewLine),dField2,nWidth,nHeight,bReadOnly)
		fAddLit("</td>" & sInterpret & "</tr>")
    case "richtext"  '*** NOTE: TITLE GOES ABOVE RICH TEXT BOX
	'*** DOES NOT USE mEditRow
	fAddLit("<tr><td colspan=2 valign=top>" & bld1 & sAlias & ":" & bld2 & "<br>")
'DEBUG EXPERIMENT WITH AJAX - TKT 12/2012 - FUTURE put this back or finish the new idea
dField2="rt_fld" & dField
fAddNoteBox(dValue,dField2,nWidth,nHeight,bReadOnly)
'	fAddHid(dValue,dField2)
'	fAddRichText(dValue,"rt_" & dField, _
'		"paragraphmenu,fontsizesmenu;bold,italic,underline|bulletedlist,numberedlist", _
'		nWidth, nHeight)
	fAddLit("</td>" & sInterpret & "</tr>")
    case "richtext2" '**** NOTE: TITLE GOES TO THE LEFT OF THE RICH TEXT BOX
	fAddLit(mEditRow & "<td>")
'DEBUG EXPERIMENT WITH AJAX - TKT 12/2012 - FUTURE put this back or finish the new idea
dField2="rt_fld" & dField
fAddNoteBox(dValue,dField2,nWidth,nHeight,bReadOnly)
'	fAddHid(dValue,dField2)
'	fAddRichText(dValue,"rt_" & dField, _
'		"paragraphmenu,fontsizesmenu;bold,italic,underline|bulletedlist,numberedlist", _
'		nWidth, nHeight)
	fAddLit("</td>" & sInterpret & "</tr>")
    case "imgurl"
	fAddLit(mEditRow & "<td>")
	fAddURL(dValue,dField2,nWidth,bReadOnly,"Image")
	fAddLit("</td>" & sInterpret & "</tr>")
	case "fileurl"
	fAddLit(mEditRow & "<td>")
	fAddURL(dValue,"fld" & dField,nWidth,bReadOnly,"File")
	fAddLit("</td>" & sInterpret & "</tr>")
	*/
    default:
		ret += mEditRow + "<td>";
//DEBUG DEBUG DEBUG
ret += "INVALID TYPE: '" + sFieldType + "'<br>";
ret += fAddTxtBox(dValue,dField2,nWidth,bReadOnly);
ret += "</td>" + sInterpret + "</tr>";
   } // End switch
 } // End If

 /*  FUTURE: IS THIS NEEDED? WE FILLED THE VALUE IN WHILE BUILDING THE FORM, CORRECT?
    if (sCmd2=="data" || sCmd2=="both") {
	//*** Populate the field with data...
	switch (sFieldType) {
	  case "hidden":
		newObj=editobjform.FindControl(dField2);
		newObj.Value=dValue;
		newObj=Nothing;
		break;
	  case "text", "note":
		newObj=editobjform.FindControl(dField2);
		newObj.Text=dValue;
		newObj=Nothing;
		break;
	case "password":
		newObj=editobjform.FindControl(dField2);
		newObj.Text="*******";
		newObj=Nothing;
		break;
	case "date":
		newObj=editobjform.FindControl(dField2);
		newObj.Text=FldDate(dValue);
		newObj=Nothing;
		break;
	case "richtext", "richtext2":
		dField2="rt_fld" & dField;
		newObj=editobjform.FindControl(dField2);
//DEBUG TKT 12/2012 - TEMP WORK AROUND
//ON ERROR RESUME NEXT
//		newObj.Value=dValue
		newObj.Text=dValue;
//ON ERROR GOTO 0
		newObj=Nothing;
		break;
	  case "list", "lkup", "class", "question-yesno":
		newObj=editobjform.FindControl(dField2);
		var bSel=false;
		for (const nOpt of newObj.Items) {
			nOpt.Selected=false;
			if (cleanStr(nOpt.Value).toLowerCase()==cleanStr(dValue).toLowerCase() && bSel==false) {
				nOpt.Selected=true;
				bSel=true;
			} // End If
  		} // end for
  		break;
  } // End switch 
} // End If
*/
	return ret;
} // End function

/* AddLit() no longer needed - just adds the literal HTML to the output
function AddLit(sText="", sID="") {
}
*/


function fAddBtn(sText="", sID="", sCommand="", 
		sCommandArg="", bVisible=true) {
			return "AddBtn";
			/*
	Dim vObj as New Button()

	AddHandler vObj.Command, AddressOf CommandBtn_Click

	If sCommand<>"" Then vObj.CommandName=sCommand
	If sCommandArg<>"" Then vObj.CommandArgument=sCommandArg
	vObj.Visible=bVisible
	If sID<>"" Then vObj.ID=sID
	If sText<>"" Then vObj.Text=sText
	editobjform.Controls.Add(vObj)
	'vObj=Nothing
	*/
		} // End function

function fAddURL(sText="", sID="", nCols=45,
		bReadOnly=false, fType="File") {
			return "fAddURL";
			/*
	//*** Create IMAGE URL TEXT BOX
	Dim vObj as New TextBox()
	
	vObj.TextMode=TextBoxMode.SingleLine
	vObj.Columns=nCols
	vObj.Wrap=False
	vObj.ReadOnly=bReadOnly
	If bReadOnly=True Then vObj.BackColor=System.Drawing.Color.LightGray
	If sText<>"" Then vObj.Text=sText
	If sID<>"" Then vObj.ID=sID
	editobjform.Controls.Add(vObj)
	vObj=Nothing

	'*** Create 'SELECT IMAGE' BUTTON
	Dim vObj2 as New LiteralControl()
	vObj2.Text="<input onClick=""Javascript:FileBrowse('" & sID & "','" & fType & "');"" type=button Value=""Select..."" name='Browse_" & sID & "' class='FileBrowse'>"
	editobjform.Controls.Add(vObj2)
	vObj2=Nothing
	*/
		} // End function

function fAddTxtBox(sText="", sID="",nCols=45, bReadOnly=false) {

			var readonly = "";
			if (bReadOnly) { readonly = " readonly "; }
			let ret="<input type='text' id='" + sID + "' name='" + sID + "' cols=" + nCols + " value='" + sText + "'" + readonly + ">"; // FUTURE HANDLE QUOTES AND SPECIAL CHARACTERS
			return ret;
			}

// fAddPwdBox() - a Type:password field box must never carry the real stored hash to the
// browser, nor pre-fill the input with a non-blank placeholder value: saveRecord_admin.js's
// "blank password = don't change it" check only works if an untouched field genuinely
// submits empty. value='' + a visual-only placeholder (never submitted) is what makes that
// true; fAddTxtBox("*******", ...) used to set that literal string as the actual VALUE,
// which got submitted back as a real (non-blank) password on every save that didn't touch
// this field, silently overwriting it with the hash of the literal text "*******".
function fAddPwdBox(sID="", nCols=45, bReadOnly=false) {
			var readonly = "";
			if (bReadOnly) { readonly = " readonly "; }
			let ret="<input type='password' id='" + sID + "' name='" + sID + "' cols=" + nCols + " value='' placeholder='********' autocomplete='new-password'" + readonly + ">";
			return ret;
			/*
	Dim vObj as New TextBox()
	
	vObj.TextMode=TextBoxMode.SingleLine
	vObj.Columns=nCols
	vObj.Wrap=False
	vObj.ReadOnly=bReadOnly
	If bReadOnly=True Then vObj.BackColor=System.Drawing.Color.LightGray
	If sText<>"" Then vObj.Text=sText
	If sID<>"" Then vObj.ID=sID
	editobjform.Controls.Add(vObj)
	vObj=Nothing
	*/
		} // End function

// Type:date — ported from the old CMS's mkDateBox(): a text input jQuery UI's Datepicker
// attaches to (SetItem() calls $('.datepicker').datepicker() after the form is in the DOM —
// jquery-ui is already loaded by layout_admin.cfg/layout_admin_vue.cfg for other widgets), plus
// a "reset" link to blank the field (old convention: class='cleardate'; wired up alongside the
// datepicker init, same place). Does not reformat an existing stored value — whatever string is
// already there (however that column's been serialized) is left as-is until the admin changes it.
function fAddDateBox(sText="", sID="", nCols=45, bReadOnly=false) {
			var readonly = "";
			if (bReadOnly) { readonly = " readonly "; }
			let ret = "<input type='text' class='datepicker' id='" + sID + "' name='" + sID + "' cols=" + nCols + " value='" + sText + "'" + readonly + ">";
			if (!bReadOnly) { ret += " <a href='#' class='cleardate' data-target='" + sID + "'>reset</a>"; }
			return ret;
} // End function

function fAddNoteBox(sText="", sID="", nCols=45, nRows=5, bReadOnly=false) {
			let ret = "";
			let readonly = "";
			if (bReadOnly) { readonly = " readonly "; }
			ret = "<textarea id='" + sID + "' name='" + sID + "' cols=" + nCols + " rows=" + nRows + "'" + readonly + ">" + sText + "</textarea>"; // FUTURE HANDLE QUOTES AND SPECIAL CHARACTERS
			return ret;
} // End function

// Read-only display for a JSON-text column (e.g. messagelog.Params — see saveFormToLog() in
// iesCommon.js, which always writes it via JSON.stringify, so a plain JSON.parse here is safe).
// Falls back to escaped raw text if a historical/migrated row isn't valid JSON.
function fAddParamsBox(sText, nWidth, nHeight) {
	var parsed = null;
	try { parsed = JSON.parse(sText); } catch (e) { parsed = null; }
	var rows = "";
	if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
		for (var key in parsed) {
			if (!Object.prototype.hasOwnProperty.call(parsed, key)) { continue; }
			var val = parsed[key];
			if (val === null || val === undefined) { val = ""; }
			else if (typeof val === "object") { val = JSON.stringify(val); }
			else { val = String(val); }
			rows += "<div style='margin-bottom:6px;'><b>" + $('<div>').text(key).html() + ":</b> " + $('<div>').text(val).html() + "</div>";
		}
	} else {
		rows = $('<div>').text(sText || "").html();
	}
	return "<div style='width:" + nWidth + "px; max-height:" + nHeight + "px; overflow:auto; border:1px solid #ccc; background:#f7f7f7; padding:8px; font-family:monospace; font-size:12.5px; white-space:pre-wrap;'>" + rows + "</div>";
} // End function

function fAddHid(sText="", sID="") {
	return "<input type='hidden' id='" + sID + "' name='" + sID + "' value='" + sText + "'>";
/*
'MODIFY-HERE: .Net 2.0 uses HiddenField???
'	Dim vObj as New HiddenField()
	Dim vObj as New HtmlInputHidden()
	If sID<>"" Then vObj.ID=sID
	If sText<>"" Then vObj.Value=sText
	editobjform.Controls.Add(vObj)
	vObj=Nothing
	*/
} // End function

function fAddDDown(sID="", sOpts=[{}], width=35, dValue="") {
	var ret="<select id='" + sID + "' name='" + sID + "' style='width: " + width + "px;'>";
	var vLower = ("" + dValue).toLowerCase(); // case-insensitive match, same as everywhere else in this codebase
	for (var i = 0; i < sOpts.length; i++) {
		var sel = (("" + sOpts[i].value).toLowerCase() === vLower) ? " selected" : "";
		ret += "<option value='" + sOpts[i].value + "'" + sel + ">" + sOpts[i].text + "</option>";
	}
	ret += "</select>";
	return ret;
} // End function

// Turns a comma-separated option-list string ("Active,Inactive,Deleted" or
// "7:Hidden,3:Members Only,...") into the [{value,text}] array fAddDDown expects.
function ParseOptsString(sOpts) {
	if (!sOpts) { return []; }
	return ("" + sOpts).split(",").map(function(item) {
		var idx = item.indexOf(":");
		if (idx >= 0) { return { value: item.substring(0,idx), text: item.substring(idx+1) }; }
		return { value: item, text: item };
	});
} // End function

function fAddRichText(sText="", sID="", sCtlConfig="", nCols=45, nHeight=5) {
			return "fAddRichText";
/*
	'*** NOTE: Leaving sCtlConfig blank does not create a box with no controls, but
	'*** instead it uses the default set of controls.
	Dim vObj as New FredCK.FCKeditorV2.FCKeditor, sToolbar as String
	'Dim CKFinderObj as new CKFinder.FileBrowser()

	'CKFinderObj.BasePath = "/ckfinder/"
	'CKFinderObj.SetupCKEditor(vObj)
	
'*** Set CKEditor config parameters
ckPATH=Trim(gParams.Param("ckConfig") & "")
ckCSS=Trim(gParams.Param("ckConfigCss") & "")

ckTOOLBAR=Trim(gParams.Param("ckToolbarSet") & "")
If ckTOOLBAR="" Then ckTOOLBAR="Basic"

'*** FUTURE: WORK NEEDED TWEEKING HEIGHT/WIDTH/LAYOUT definitions!
	'vObj.config.Toolbar=ckTOOLBAR
	vObj.Width=Unit.pixel(nCols)
	vObj.Height=Unit.pixel(nHeight)
'	If sText<>"" Then vObj.Text=sText
	If sID<>"" Then vObj.ID=sID


	editobjform.Controls.Add(vObj)
	vObj=Nothing
		
	*/
} // End function

function GenerateOpts(newObj,sOpts,dValue) {
	debugger;
	return [{}];
	/*
	'*** NOTE: sOpts is NOT used in this version
	'*** NOTE: dValue is NOT used in this version
	*/
} // End function

function GenerateOpts2(newObj,sOpts,dValue) {
	debugger;
	return [{}];
	/*
	'*** NOTE: sOpts is NOT used in this version
	'*** NOTE: dValue is NOT used in this version
	*/
} // End function