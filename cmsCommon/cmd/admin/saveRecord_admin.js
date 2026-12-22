// cmsCommon/cmd/admin/editlistSaveRecord_admin.js
// API Endpoint: POST /runcmd  { cmd:"admin/saveRecord", eclass:"...", id:"...", fld*:"..." }
//
// Saves one record to the database table defined by the eclass config - OR, when the
// eclass defines WriteToFiles (e.g. the "pages" eclass), to the record's actual file on
// disk instead (see saveRecordToFile() below).
//   id="*new*"  → INSERT (DB generates primary key via bigserial/RETURNING)
//   id=<value>  → UPDATE WHERE primaryKey = id
//
// Form fields arrive as fld<FieldName>=<value> (serialized by jQuery from #editobjform).
// Only fields declared in EditFields config are written — unknown POST keys are ignored.
//
// FUTURE: implement Delete/Remove as a separate cmd → admin/editlist-delete
//
// Test: POST /runcmd { cmd:"admin/editlist-save", eclass:"edit-members", id:"*new*",
//         fldUserName:"Test User", fldStatus:"Active", fldSiteID:"k4k" }

const { existsSync, writeFileSync } = require('fs');

// Resolves {{tag}} placeholders using a plain-object tag map (case-insensitive key match -
// same {{ }} convention the eclass MasterFiles/WriteToFiles config entries already use).
function resolveTags(str, tags) {
    return ('' + (str || '')).replace(/\{\{(\w+)\}\}/g, (whole, key) => {
        const lk = key.toLowerCase();
        for (const k of Object.keys(tags)) {
            if (k.toLowerCase() === lk) { return tags[k]; }
        }
        return '';
    });
}

// Pages (and anything else whose eclass defines WriteToFiles) store their master copy as a
// [[{header}]] + body .cfg file, not a database row - write there instead of running SQL.
// Merges the submitted field values into the file's EXISTING header (never replaces it
// wholesale) so any header key this eclass doesn't expose as an EditField, or a page's own
// one-off header key, survives the save untouched.
function saveRecordToFile(cms, ej, id, isNew, fieldNames, fieldValues) {
    const writeToFiles = ej.i('WriteToFiles');
    const writeEntry = writeToFiles.i(0);
    const primaryKey = ej.getStr('PrimaryKey');
    const editFieldsArr = ej.i('EditFields').toJsonArray() || [];
    const contentField = writeEntry.getStr('Field').trim(); // e.g. "WikiHTML" - the body, not a header key

    const fieldMap = new Map();
    fieldNames.forEach((name, i) => fieldMap.set(name.toLowerCase(), fieldValues[i]));

    // pageid is derived from the actual filename, never from a (possibly edited) submitted
    // field value - renaming an existing page's underlying file isn't supported here.
    let pageId = isNew ? fieldMap.get(primaryKey.toLowerCase()) : id;
    pageId = ('' + (pageId || '')).trim();
    if (!pageId || !/^[a-zA-Z0-9_-]+$/.test(pageId)) {
        return { success: false, error: 'Invalid page id [err-els-010]' };
    }

    const baseTags = {
        pageFolder: cms.getParamStr('PageFolder'),
        contentFolder: cms.getParamStr('ContentFolder'),
        templateFolder: cms.getParamStr('TemplateFolder'),
        baseFolder: cms.getParamStr('baseFolder'),
    };
    baseTags[primaryKey] = pageId; // e.g. "pageid" / "id" - for templates like "{{pageid}}.cfg"

    // Resolve this WriteToFiles entry's own string sub-keys first (e.g. the sitecfg
    // eclass's Filename:"{{id}}.cfg"), so FilePath can reference them as tags too.
    const extraTags = {};
    for (const [key, child] of writeEntry.entries()) {
        if (['FilePath', 'Field', 'IncludeJsonHeader', 'HeaderExcludes'].includes(key)) { continue; }
        if (child.jsonType === 'string') {
            extraTags[key] = resolveTags(child.toStr(''), baseTags);
        }
    }
    const allTags = Object.assign({}, baseTags, extraTags);
    const filePath = resolveTags(writeEntry.getStr('FilePath'), allTags).replace(/\\/g, '/');

    if (!filePath) { return { success: false, error: 'eclass WriteToFiles missing FilePath [err-els-011]' }; }
    if (isNew && existsSync(filePath)) { return { success: false, error: 'A page with this id already exists [err-els-012]' }; }
    if (!isNew && !existsSync(filePath)) { return { success: false, error: 'Page file not found [err-els-013]' }; }

    // Load the file's EXISTING header/content to merge into (LoadHtmlFile returns a valid
    // empty {} jsonHeader + '' content for a not-yet-existing path, which is exactly the
    // right starting point for a brand-new page too).
    const loaded = cms.LoadHtmlFile(filePath, null, '', -1);
    const headerNode = loaded.jsonHeader;

    const excludes = new Set(
        writeEntry.getStr('HeaderExcludes').toLowerCase().split(',').map(s => s.trim()).filter(Boolean)
    );
    excludes.add(primaryKey.toLowerCase());
    if (contentField) { excludes.add(contentField.toLowerCase()); }

    for (const fldDef of editFieldsArr) {
        const fieldName = fldDef.getStr('Field').replace(/`/g, '').trim();
        if (!fieldName || excludes.has(fieldName.toLowerCase())) { continue; }
        if (!fieldMap.has(fieldName.toLowerCase())) { continue; } // not submitted this save - leave header untouched
        headerNode.add(fieldMap.get(fieldName.toLowerCase()), fieldName);
    }

    const bodyContent = contentField && fieldMap.has(contentField.toLowerCase())
        ? fieldMap.get(contentField.toLowerCase())
        : loaded.content;

    const newFileText = '[[' + headerNode.jsonString + ']]\n' + bodyContent;

    try {
        writeFileSync(filePath, newFileText, 'utf8');
    } catch (err) {
        return { success: false, error: 'Failed to write page file: ' + err.message + ' [err-els-014]' };
    }

    return { success: true, id: pageId };
}

module.exports = {
    id: 'admin/saveRecord',
    auth: 'admin',
    params: [
        { name: 'eclass', description: 'Edit-class name (e.g. edit-members). Resolves to eclass-<name>.cfg' },
        { name: 'id',     description: 'Primary key value of the record, or "*new*" to insert' },
        // Additional fld<FieldName>=<value> pairs arrive from jQuery form serialization
    ],
    handler: async (cms) => {
        const body = cms.body || {};
        const setError = (msg) => { cms.ReturnJson = { success: false, error: msg }; };

        // 1. Load eclass config
        const eclass = (body.eclass || cms.FormOrUrlParam('eclass', '')).trim().toLowerCase();
        if (!eclass) { return setError('Missing eclass parameter [err-els-001]'); }

        cms.LoadEditListIfNeeded(eclass);
        if (cms.editlisterror) {
            cms.logError('admin/editlist-save: ' + cms.editlisterror);
            return setError(cms.editlisterror);
        }

        const ej         = cms.editlistj;
        const table      = ej.getStr('Table');
        const primaryKey = ej.getStr('PrimaryKey');
        const pkNumeric        = ej.getBool('PrimaryKeyNumeric', false);
        const userEntersNewKey = ej.getBool('UserEntersNewKey', true); // false = DB generates PK on INSERT (bigserial)
        const noWorldId        = ej.getStr('SpecialFlags').toLowerCase().indexOf('noworldid') >= 0;

        if (!table)      { return setError('eclass config missing Table [err-els-002]'); }
        if (!primaryKey) { return setError('eclass config missing PrimaryKey [err-els-002]'); }

        // 2. Determine INSERT vs UPDATE
        const id  = ('' + (body.id || '')).trim();
        if (!id)  { return setError('Missing id parameter [err-els-003]'); }
        const isNew = (id.toLowerCase() === '*new*');

        // 3. Collect field values — only fields declared in EditFields are written
        const editFieldsArr = ej.i('EditFields').toJsonArray(); // array of FlexJson field objects
        const overrideObj   = ej.i('Override');
        const fieldNames    = [];
        const fieldValues   = [];
        const jsonFields    = {}; // fields with Flags:e — packed into extra JSONB column

        if (!editFieldsArr) { return setError('EditFields missing or empty in eclass config [err-els-004]'); }

        for (const fldDef of editFieldsArr) {
            const fieldName = fldDef.getStr('Field').replace(/`/g, '').trim();
            const flags     = fldDef.getStr('Flags').toLowerCase();

            if (!fieldName) { continue; }
            if (flags.indexOf('p') >= 0) { continue; } // primary key — handled by id, not written as a field
            if (isNew && !userEntersNewKey && fieldName.toLowerCase() === primaryKey.toLowerCase()) { continue; } // DB generates PK on INSERT

            // FUTURE: enforce Flags:r (readonly) server-side — currently trusting the front-end
            // if (flags.indexOf('r') >= 0) { continue; }

            const bodyKey = 'fld' + fieldName;
            if (!(bodyKey in body)) { continue; } // field not submitted — skip

            let val = body[bodyKey];

            // Apply Override — force the value regardless of what was submitted
            // getStr returns the sentinel '\x00' when the key does not exist in Override
            const overrideVal = overrideObj.getStr(fieldName, '\x00');
            if (overrideVal !== '\x00') { val = overrideVal; }

            // Password fields: hash non-empty values; skip empty (preserves existing password on edit)
            const fieldType = fldDef.getStr('Type').toLowerCase();
            if (fieldType === 'password') {
                if (!val || val.trim() === '') { continue; } // blank → don't overwrite existing password
                val = cms._hashPassword(val.trim()); // scrypt hash with random salt → $1$<salt>$<hash>
            }

            // Type:date, cleared (e.g. the "reset" link in admin-editlist.js): an empty string is
            // not valid input for a date/timestamp column — Postgres rejects it outright
            // ('invalid input syntax for type timestamp: ""'), failing the whole save. NULL is
            // the correct "no date" value here (aRemoveDate etc. are nullable columns); null is
            // handled specially at SQL-build time below, not run through dbStr() like a string.
            if (fieldType === 'date' && (val === null || val === undefined || ('' + val).trim() === '')) {
                val = null;
            }

            // Flags:e — field lives in extra JSONB column, not a real table column
            if (flags.indexOf('e') >= 0) {
                jsonFields[fieldName] = val;
                continue;
            }

            fieldNames.push(fieldName);
            fieldValues.push(val);
        }

        if (fieldNames.length === 0) { return setError('No writable fields found in submission [err-els-005]'); }

        // Pages (and similar) whose eclass defines WriteToFiles store their master copy as
        // a file on disk, not a database row - write there instead of running SQL. Also
        // means no cms.db is required at all (matters for a site with no databasename).
        if (ej.i('WriteToFiles').length >= 1) {
            cms.ReturnJson = saveRecordToFile(cms, ej, id, isNew, fieldNames, fieldValues);
            return;
        }

        // 4. Build and execute SQL
        try {
            await cms.db.Open();
            let savedId = null;

            // Merge extra JSONB fields into the regular col/val lists (INSERT) or SET clause (UPDATE)
            const hasExtra = Object.keys(jsonFields).length > 0;
            // null (e.g. a cleared Type:date field, see above) means SQL NULL, not the string "null"
            // — dbStr() would otherwise quote it as a literal '' is wrong for; NULL is unquoted.
            const sqlVal = (v) => (v === null ? 'NULL' : cms.db.dbStr(v));

            if (isNew) {
                // INSERT — primary key is bigserial, generated by the database
                if (hasExtra) { fieldNames.push('extra'); fieldValues.push(JSON.stringify(jsonFields)); }
                const colList = fieldNames.join(', ');
                const valList = fieldValues.map(sqlVal).join(', ');
                const sql = `INSERT INTO ${table} (${colList}) VALUES (${valList}) RETURNING ${primaryKey}`;
                const result = await cms.db.ExecuteSQL(sql);
                savedId = result && result.rows && result.rows[0] ? result.rows[0][primaryKey.toLowerCase()] : null;
            } else {
                // UPDATE
                let setPairs = fieldNames.map((f, i) => f + ' = ' + sqlVal(fieldValues[i])).join(', ');
                if (hasExtra) {
                    const extraClause = `extra = COALESCE(extra, '{}') || ${cms.db.dbStr(JSON.stringify(jsonFields))}::jsonb`;
                    setPairs = setPairs ? setPairs + ', ' + extraClause : extraClause;
                }
                const idSafe      = pkNumeric ? id : cms.db.dbStr(id);
                const worldClause = noWorldId ? '' : ` AND SiteID = ${cms.db.dbStr(cms.siteId)}`;
                const sql = `UPDATE ${table} SET ${setPairs} WHERE ${primaryKey} = ${idSafe}${worldClause}`;
                await cms.db.ExecuteSQL(sql);
                savedId = id;
            }

            await cms.db.Close();
            cms.ReturnJson = { success: true, id: savedId };

        } catch (err) {
            cms.logError('admin/editlist-save SQL error: ' + err.message);
            cms.ReturnJson = { success: false, error: 'Database error [err-els-006]' };
        }
    }
};
