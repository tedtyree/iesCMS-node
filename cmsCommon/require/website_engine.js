// iesCommon website_engine.js
const StringBuilder = require("string-builder");
const FlexJson = require('../../require/FlexJson/FlexJsonClass.js');
const iesDbClass = require('../../require/iesDB/iesDbClass.js');
const axios = require('axios');
const { existsSync, readFileSync } = require('fs');
const { formatWithOptions } = require("util");
const _siteID = 'hostsite';
var assignedSiteID = '';

class webEngine {

    constructor(thisSiteID) {
        this.assignedSiteID = thisSiteID;
        this.errorMessage = '';
    	}
        

    invalidSiteID(cms) {
        if (assignedSiteID != _siteID) {
            cms.err = 517;
            cms.errMessage = 'ERROR: webEngine missmatch: ' + assignedSiteID + ' != ' + _siteID;
            cms.logError(cms.errMessage);
            return true;
        }
        return false;

    }

    CreateHtml(cms) { //async
        return new Promise(async (resolve,reject) => {
            try {
        // API Passthrough (if enabled - ie. only if api_passthrough_path and api_passthrough_url are defined)
        let api_passthrough_path = cms.getParamStr("api_passthrough_path","").trim().toLowerCase();
        if (api_passthrough_path) {
            if (cms.url.pathname.substr(0,api_passthrough_path.length).toLowerCase() == api_passthrough_path) {
              cms.PrepForJsonReturn();
              cms.ReturnJson = {"error":"error-001"}; // default error if we do not process the api call

              let api_passthrough_url = cms.getParamStr("api_passthrough_url","").trim();
              if (api_passthrough_url) {
                
                // FORWARD /api REQUESTS TO ANOTHER PORT OR SERVER
                try {
                    let api = await axios({
                        url: api_passthrough_url + cms.url.pathname,
                        method: cms.req.method || 'GET',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        data: cms.bodyText
                    });
                    cms.ReturnJson = api.data;
                } catch (e) { 
                    cms.ReturnJson = {"error":e.message, "data": (e.response)?e.response.data:'', "status":(e.response)?e.response.status:''};
                    resolve('error-message: ' + e.message); // this is not an actual error condition but a failed attempt. return error message as json.
                    return; 
                } // end try
              } // end if (api_passthrough_url)
              resolve(''); // success
              return; // exit and don't run any of the below
            }// end if
        }// end if (api_passthrough_path)
         

        // ================================================ BEGIN
        var fileType = '';
        let pageHead = new FlexJson();
        var pageErr = -1;
        var pageTemplate;
        var templatePath;
        this.errorMessage = "";

        cms.debugMode = cms.getParamNum("debugMode",0);
        cms.setLogFolder();

       // if (this.invalidSiteID(cms)) { reject('invalidSiteID'); return; } // Commented out because "Hostsite" handles processing for other sites
        cms.Html = _siteID + " HTML<br>";
        cms.logMessage(1, _siteID + ".CreateHTML(): for siteId=" + cms.siteId);
        cms.logMessage(4, "URL: [" + cms.completeUrl() + "]");

        let filePath = decodeURI(cms.url.pathname).replace(/\\/g,'/');
        if (filePath && filePath.substr(0,1) == '/') { filePath = filePath.slice(1); }
        if (cms.pathExt == '' || cms.pathExt == 'htm' || cms.pathExt == 'html') {
            fileType = 'html';
            filePath = filePath.replace(/\//g,'_');
        }
        if (filePath == '') {
            filePath = cms.getParamStr("DefaultPageID","home");
            fileType = 'html'
        }
        // debugger
        // cms.Html += 'Page file:[' + filePath + '][' + cms.pathExt + '] fileType=' + fileType + '<br>';
        cms.logMessage(5,"Page file:[" + filePath + "][" + cms.pathExt + "] fileType=" + fileType);
        cms.pageId = filePath;

        // Setup DATABASE for connection (if needed) ... do not connect yet
        // DESIGN: DbConnect credentials are shared across all sites — stored in secrets/server.cfg.
        //         Each site has its own database, named by 'databasename' in site.cfg.
        //         Only create cms.db when BOTH are present; sites without a database skip this.
        const dbName = cms.SITE.getStr('databasename', '');
        const dbCfg  = cms.SERVER.i('DbConnect');
        if (dbName && dbCfg) {
            cms.db = new iesDbClass(dbName, dbCfg);
            cms.logMessage(5, 'DB configured for: ' + dbName);
        } else if (!dbName) {
            cms.logMessage(5, 'DB skipped: no databasename in site.cfg');
        } else {
            cms.logMessage(1, 'DB skipped: DbConnect missing from server.cfg (databasename=' + dbName + ')');
        }

        //check for user logout
        if (cms.urlParam("logout","").trim().toLowerCase() == 'true') {
            cms.userSignedOut();
        }

        if (!cms.form) { cms.form = {}; } // Future this is not needed if main cms engine creates cms.form
        cms.form.formid = cms.body.form_id; // get the form_id from the form (if any)

        //check for user login  

        if (cms.pageId.toLowerCase() == 'login') {

            const googleCredential = cms.body.google_credential;
            let username = cms.body.username;
            let password = cms.body.password;

            if (googleCredential) {
                // Google Identity Services sign-in path
                cms.logMessage(3, 'Google SSO login attempt');
                await cms.SessionLoginGoogle(googleCredential);
                if (cms.user.userid < 0) {
                    this.errorMessage = 'Google account not authorized';
                    cms.logMessage(3, 'Google SSO login failed');
                    cms.userSignedOut();
                } else {
                    cms.logMessage(3, 'Google SSO login successful for ' + cms.user.userEmail);
                    const _ral = ((cms.cookies && cms.cookies.redirect_after_login) || '').trim();
                    const _safeRal = (_ral.startsWith('/') && !_ral.startsWith('//')) ? _ral : '';
                    cms.redirect = _safeRal || ('/' + cms.SITE.getStr('MEMBER_DEFAULT_PAGE', 'admin'));
                    if (!cms.newCookies) { cms.newCookies = {}; }
                    cms.newCookies.redirect_after_login = '';
                }

            } else if (username || password) {
                // Username/password sign-in path
                cms.logMessage(3,"Login for user [" + username + "]");
                    await cms.SessionLogin(username,password,cms.siteId);
                    if (cms.user.userid < 0) {
                        this.errorMessage = 'login not successful';
                        cms.logMessage(3,"LOGIN ERROR for user [" + username + "]");
                        cms.userSignedOut();
                    } else {
                        cms.logMessage(3,"Login successful for user [" + username + "]");
                        const _ral = ((cms.cookies && cms.cookies.redirect_after_login) || '').trim();
                        const _safeRal = (_ral.startsWith('/') && !_ral.startsWith('//')) ? _ral : '';
                        cms.redirect = _safeRal || ('/' + cms.SITE.getStr('MEMBER_DEFAULT_PAGE', 'admin'));
                        if (!cms.newCookies) { cms.newCookies = {}; }
                        cms.newCookies.redirect_after_login = '';
                    }
            }

        }

        // ***** Google SSO "parent" (broker) mode - PRD.md #REQ-GOOGLESSO-01-06 (full design/
        // rationale/risk writeup: docs/google-sso-site-mode-plan.md) *****
        // Both run on THIS site's own domain (unlike the shared broker callback, which app.js
        // intercepts earlier, before per-site routing, since its Host header may not be any
        // individual site's registered domain at all).

        else if (cms.pageId.toLowerCase() == 'auth-google-start') {
            // Kick off the broker flow: redirect to Google with a signed state token identifying
            // this site. Defense in depth - refuse if this site isn't actually in "parent" mode
            // (e.g. someone bookmarked/guessed this URL on a native/disabled site).
            const authorizeUrl = cms.BuildGoogleBrokerAuthorizeUrl();
            cms.redirect = authorizeUrl || ('/' + cms.SITE.getStr('LOGIN_PAGE', 'login'));
        }

        else if (cms.pageId.toLowerCase() == 'auth-google-finish') {
            // Last hop back from the broker: verify the handoff token and complete the login.
            // Mirrors the exact same redirect-after-login cookie SessionLogin()/SessionLoginGoogle()
            // already use, so "return to where you were" works identically for every login path.
            const handoff = cms.urlParam('handoff', '').trim();
            const success = handoff ? await cms.FinishGoogleBrokerLogin(handoff) : false;
            if (success) {
                const _ral = ((cms.cookies && cms.cookies.redirect_after_login) || '').trim();
                const _safeRal = (_ral.startsWith('/') && !_ral.startsWith('//')) ? _ral : '';
                cms.redirect = _safeRal || ('/' + cms.SITE.getStr('MEMBER_DEFAULT_PAGE', 'admin'));
                if (!cms.newCookies) { cms.newCookies = {}; }
                cms.newCookies.redirect_after_login = '';
            } else {
                cms.userSignedOut();
                cms.redirect = '/' + cms.SITE.getStr('LOGIN_PAGE', 'login') + '?googleError=1';
            }
        }

        // ******************************* PROCESS FORMS...

        else if (cms.form.formid) { // Check for form_id (not login page)
            // Form is specified. lets process the form using a generic engine

            // We need to replace tags in the emailSubject and Body...
            //var emailTags = new FlexJson("{}");
            //emailTags["World"].Value = cms.World;

            // SET DEFAULT VALUES
            cms.emailInfo = {};
            cms.emailInfo.subject = cms.getParamStr("FORM_Subject_DEFAULT", "");  // Performs tag replacement
            cms.emailInfo.sendto = cms.getParamStr("FORM_SendTo_DEFAULT", "");
            cms.emailInfo.sendfrom = cms.getParamStr("FORM_SendFrom_DEFAULT", "");
            cms.emailInfo.cc = cms.getParamStr("FORM_CC", "");
            cms.emailInfo.bcc = cms.getParamStr("FORM_BCC", "");
            cms.emailInfo.includeotherfields = "true";

            // Get data fields from the Form
            cms.readFormFields(cms.form,cms.body,cms.emailInfo);

            // CheckForSpam
            // FUTURE: Do we need to clip the FormFields? or just the message?  MaxMessageLength
            // FUTURE: Where do we check if setup indicates spam filtering yes/no
            cms.configureSpamFilter(cms.getParamStr("SpamFolder","",true,false)||cms.getParamStr("SpamFolderCommon","",true,false));
            var SpamObj = cms.spamFilter.newSpamObj(cms.emailInfo.body, 0, '', cms.body, cms.siteId);
            cms.spamFilter.debugLevel = 9; // DEBUG
            cms.spamFilter.debugMsg = ""; // DEBUG - need to clear the message because this is GLOBAL STATIC

            cms.spamFilter.CheckMessage(SpamObj);

            // Indicate SPAM level in the email message			   
            SpamObj.FullMessage += "SPAM LEVEL=" + SpamObj.SpamLevel + "<br>";
            if (SpamObj.SpamReason)
            {
                SpamObj.FullMessage += "DEBUG: SPAM REASON=" + SpamObj.SpamReason + "<br>";
            }

            // Store email Body text into JSON object						 
            cms.emailInfo.body = SpamObj.FullMessage; // Just in case message got clipped (also includes Spam Level)

            // Check for Captcha...
            var cpStatus = "";
            var cpID = (cms.form.captchaid) ? cms.form.captchaid.trim() : '';
            if (cpID)
            {
                var cpPWD = cms.form.captcha.trim();
                // cpStatus = Admin.CheckCaptcha(cpID, cpPWD, world);  // FUTURE: Add captcha check
                cms.form.captchaStatus = cpStatus;
            }

            var FormProcessedFlag = false;
            var LogFormFlag = true;
            var EmailFormFlag = true;
            var CheckSpamLevel = true;
            var FormError = "";

            // Store parameters in FormFields so they will be available to CustomForms
            //cms.form.FormID = FormID; // alread set above
            cms.form.SpamLevel = SpamObj.SpamLevel;
            cms.form.SpamReason = SpamObj.SpamReason;
            cms.form.SubmitDate = cms.datetimeNormal();

            // Custom Forms Processing (if specified)
            if (cms.thisEngine && cms.thisEngine.CustomForms) {
                FormError = cms.thisEngine.CustomForms(cms.form, cms.form.formid, FormProcessedFlag, LogFormFlag, EmailFormFlag, CheckSpamLevel, cms);
            } else if (cms.commonEngine && cms.commonEngine.CustomForms) {
                FormError = cms.thisEngine.CustomForms(cms.form, cms.form.formid, FormProcessedFlag, LogFormFlag, EmailFormFlag, CheckSpamLevel, cms);
            }
            if (FormError)
            {
                //strDefMsg+=vbNewLine + FormError + vbNewLine; // FUTURE: What is this for? Email the error to the admin?
                this.errorMessage = FormError;
            } // end if

            // Log Form (if needed)
            if (FormProcessedFlag == false && cms.pageId == "form_submit")
            {
                // Nothing to 'process' for form_submit.  Just log it and email it.
                FormProcessedFlag = true;
                LogFormFlag = true;
                EmailFormFlag = true;
            } // end if

            // If this is SPAM don't send the email. SpamLevel is a weighted tally, not a flag -
            // only suppress once it clears the configured SuppressThreshold (SpamSuppressThreshold
            // in spam.cfg, default 1) - see iesSpamFilterClass.js's CheckMessage().
            if (SpamObj.SpamLevel >= SpamObj.SuppressThreshold) { EmailFormFlag = false; }

            // LOG/EMAIL form...
            // If request was for runcmd then we don't do any of this because the CustomForm() routine already generated a response.
            if (FormProcessedFlag == true && cms.pageId != "runcmd")
            {

                if (LogFormFlag == true)
                {
                    //cms.form.FormID = FormID; // alread set above
                    //cms.form.SpamLevel = SpamLevel; // alread set above
                    //cms.form.SpamReason = SpamReason; // alread set above
                    //cms.form.SubmitDate = iesDB.dbDateTime(DateTime.Now, "DT", "", false); // already set above
                    await cms.saveFormToLog(cms.form.formid, cms.form, 2000, SpamObj.SpamLevel, SpamObj.SpamReason);
                }

                // Send Email Notification to website owner (if needed)
                // Use default for FORM_Subject, FORM_SendTo
                if (EmailFormFlag == true && (cpStatus == "" || cpStatus == "OK"))
                {
                    // NotifyOnEveryMessage:true restores the old "email every submission"
                    // behavior; default is the event-driven throttle in checkAndSendForm().
                    // See PRD.md #REQ-FORMNOTIFY-01.
                    if (cms.SITE.getBool("NotifyOnEveryMessage", false))
                    {
                        var eRet = cms.goSendEmail(cms.emailInfo);
                        //Response.Write("DEBUG: eRet=" + eRet.jsonString + "<br>");  //DEBUG
                    }
                    else
                    {
                        await cms.checkAndSendForm(SpamObj);
                    }
                }

                // Check for errors/Display results
                if (cpStatus && cpStatus != "OK")
                {
                    this.errorMessage = "Invalid verification code.";

                    cms.pageId = cms.FormOrUrlParam("OnCaptchaGoTo","").trim();
                    if (cms.pageId == "") { cms.pageId = "form_submit_captcha"; }
                }
                else
                {
                    if (this.errorMessage == "")
                    {
                        cms.pageId = cms.FormOrUrlParam("OnSuccessGoTo","").trim();
                        if (cms.pageId == "") { cms.pageId = "form_submit_ok"; }
                    }
                    else
                    {
                        cms.pageId = cms.FormOrUrlParam("OnErrorGoTo","").trim();
                        if (cms.pageId == "") { cms.pageId = "form_submit_error"; }
                        // Leave errorMessage to be included in the HTML of form_submit_error
                    } // end if (this.errorMessage=="")
                } // end if (cpStatus && cpStatus!="OK")	

                // cms.pageId was just redirected to form_submit_ok/form_submit_error/form_submit_captcha
                // (or a custom OnSuccessGoTo/OnErrorGoTo/OnCaptchaGoTo target) above - filePath must be
                // kept in sync, since it (not cms.pageId) is what the file lookup below actually uses to
                // pick which .cfg to load. Without this, every form submission re-rendered form_submit.cfg's
                // own static body text instead of the intended redirect target. [ERR-FORMREDIRECT-01]
                filePath = cms.pageId;

            } // end if (FormProcessedFlag==true && cms.pageId != "runcmd")

        }

        // ***************************************** END CODE FOR PROCESSING FORMS

        // FUTURE: Determine if path is located in root (shared common folders) or in Websites/<siteid>
        
        if (fileType=='html') {
            cms.resultType = 'html';
            cms.mimeType = 'text/html';
            // CaseInsensitivePages (opt-in, site.jfx/site.cfg — default false, zero behavior
            // change for every other site): the page-file lookup below is otherwise an exact
            // fs.existsSync() match, so it's case-sensitive on Linux even though Windows local
            // dev masks that. A site whose old URLs (e.g. redirected-but-still-mixed-case
            // "/calc/RUReady" -> "/calc/RUReady.cfg" after Legacy .ashx-redirect only strips the
            // extension, not the casing) needs to match a single, consistently-lowercased page
            // file regardless of the incoming URL's case can set this instead of needing every
            // inbound link/bookmark/search-engine-cached URL to already use the exact case on
            // disk. Only the page-file name is lowercased here, not cms.pageId itself (anything
            // else keyed off pageId downstream still sees the URL's real case).
            let pageFileName = filePath + '.cfg';
            if (cms.SITE.getBool('CaseInsensitivePages', false)) { pageFileName = pageFileName.toLowerCase(); }
            cms.fileFullPath = cms.FindFileInFolders(pageFileName,
                cms.getParamStr("PageFolder"),
                cms.getParamStr("CommonPageFolder")
                );

            // LegacyPagePrefixes (opt-in, site.jfx/site.cfg — default none, zero behavior change
            // for every other site): a plain page name not found on its own (e.g. "abcalc" from
            // an old un-prefixed link like /abcalc.ashx) is retried under each listed prefix in
            // order (e.g. "calc_abcalc") until one actually exists on disk. Deliberately not a
            // maintained old-name -> new-name table — there's nothing to keep in sync; it just
            // tries the few subject-folder prefixes a site's pages got reorganized under, and
            // whichever file is actually there (now or in the future) is what's served.
            if (!cms.fileFullPath) {
                const legacyPrefixesNode = cms.SITE.i('LegacyPagePrefixes');
                if (legacyPrefixesNode && legacyPrefixesNode.jsonType === 'array') {
                    for (const p of legacyPrefixesNode) {
                        const prefix = (p && typeof p.toStr === 'function') ? p.toStr('') : '';
                        if (!prefix) { continue; }
                        cms.fileFullPath = cms.FindFileInFolders(prefix + pageFileName,
                            cms.getParamStr("PageFolder"),
                            cms.getParamStr("CommonPageFolder")
                            );
                        if (cms.fileFullPath) { break; }
                    }
                }
            }

            if (!cms.fileFullPath) {
                // We didn't find the file - respond with a real 404 instead of rejecting
                // into app.js's generic SERVER ERROR catch-all (which always sends HTTP
                // 200) - reuses the same resultType='notfound' branch app.js already uses
                // elsewhere (plain text, real 404). [ERR1111]
                cms.resultType = 'notfound';
                resolve('');
                return;
            }

            // FUTURE: Can we read and parse this using iesCommon.LoadHtmlFile?
            var contentHtml = readFileSync(cms.fileFullPath, 'utf8').toString();
            // look for [[{ header }]]
            var p1 = contentHtml.indexOf('[[{');
            if (p1 >=0) {
                var p2 = contentHtml.indexOf('}]]');
                if (p2>p1) {
                    cms.Html += 'w/ header<br>';
                    var headJson = contentHtml.substring(p1+2,p2+1);
                    contentHtml = contentHtml.slice(p2+3);
                    cms.Html += headJson + '<br>';
                    pageHead.DeserializeFlex(headJson);
                    if (pageHead.Status ==0 && pageHead.jsonType=='object') {
                        cms.HEADER = pageHead; // store for later access
                        cms.Html += "Header object has been parsed.<br>";
                        cms.Html += "Template=" + pageHead.getStr("Template") + "<br>";
                        pageErr = 0;
                    } else {
                        cms.Html += "Header parse error: " + pageHead.statusMsg;
                        pageErr = 1;
                    }
                } else {
                    cms.Html += 'no header end-tag<br>';
                    pageErr = 2;
                }
            } else {
                cms.Html += 'no header<br>';
                pageErr = 3;
            }
            if (pageErr != 0) {
                cms.Html += "Page ERROR " + pageErr + ": pageHead.Status = " + pageHead.Status + "<br>";
                cms.logError("Page Status Error: pageErr[" + pageErr + "], pageHead.Status[" + pageHead.Status + "] [ERR5353]");
                reject('ERROR: Page status error. [ERR5353]');
                return;
            }

            // Determine page permissions
            //cms.minViewLevel = cms.SITE.i("defaultMinViewLevel").toNum(999); // default value
            //cms.minEditLevel = cms.SITE.i("defaultMinEditLevel").toNum(999); // default value
            //cms.minAdminLevel = cms.SITE.i("defaultMinAdminLevel").toNum(999);
            cms.setPermissionLevels();
            let minViewLevel = cms.HEADER.getNum("minViewLevel",cms.minViewLevel || 0);
            // The real login form (page id "login") is always exempt from a site-wide lock, so a
            // locked-out user can still authenticate. The page LOGIN_PAGE points at is ALSO
            // exempt — normally that's "login" itself (redundant with the check above), but a
            // site can repoint LOGIN_PAGE at a separate splash/"down for maintenance" page while
            // keeping the real login form at its own "login" page id (see ppyf's site.jfx for a
            // working example); without this second check, that splash page would redirect to
            // itself forever, since it isn't literally named "login".
            let _loginPageId = cms.SITE.getStr('LOGIN_PAGE', 'login').toLowerCase();
            if (cms.pageId.toLowerCase() != 'login' && cms.pageId.toLowerCase() != _loginPageId) {
                if (cms.overrideMinViewLevel > minViewLevel) { minViewLevel = cms.overrideMinViewLevel; }
            }
            let minEditLevel = cms.HEADER.getNum("minEditLevel",cms.minEditLevel || 0);
            //if (cms.HEADER.contains("minViewLevel")) { cms.minViewLevel = cms.HEADER.i("minViewLevel").toNum(cms.minViewLevel); }
            //if (cms.HEADER.contains("minEditLevel")) { cms.minEditLevel = cms.HEADER.i("minEditLevel").toNum(cms.minEditLevel); }
            if (cms.user.userLevel >= minViewLevel) {
                if (cms.HEADER.contains("ResponseType")) {
                    cms.resultType = cms.HEADER.i("ResponseType").toStr("html").trim().toLowerCase();
                }
                var template = '';
                if (cms.urlParam("contentonly","").trim().toLowerCase() == "true") {
                    template  = "[[content_area]]";
                } else {
                    // Lookup page template (if HTML response expected)
                    pageTemplate = "layout_" + pageHead.getStr("Template") + ".cfg";
                    templatePath = cms.FindFileInFolders(pageTemplate,
                        './websites/' + cms.siteId + '/templates/',
                        './cmsCommon/templates/'
                    );
                    if (!templatePath) {
                        cms.Html += "ERROR: Template not found: " + pageTemplate + "<br>";
                        cms.logError("Template not found: pageTemplate[" + pageTemplate + "] [ERR5449]");
                        reject('ERROR: Template not found. [ERR5449]');
                        return;
                    }
                    //cms.Html += "Template found: " + templatePath + "<br>";
                    template = readFileSync(templatePath, 'utf8');
                }
                //Check to see if thisEngine has CustomTags defined. (may or may not be the same as 'this')
                var thisCustom = (cms.thisEngine && cms.thisEngine.CustomTags) ? cms.thisEngine : cms.commonEngine;
                cms.Html = await cms.ReplaceTags(template, pageHead, contentHtml, thisCustom, cms);
    
            } else {
                if (cms.pageId.toLowerCase() != 'login') {
                    cms.logMessage(1,`Warning: permission denied: (${cms.user.userLevel}/${minViewLevel}) [WARN5111]`);
                    if (cms.HEADER.getBool('noRedirect', false)) {
                        // API endpoint — return JSON error instead of redirecting [noRedirect:true in page header]
                        cms.resultType = 'json';
                        cms.ReturnJson = { success: false, error: 'Unauthorized', code: 'ERR-AUTH-401' };
                    } else {
                        cms.Html += `ERROR: Permission denied. (${cms.user.userLevel}/${minViewLevel}) [ERR7571]<br>`;
                        const _loginPage = cms.SITE.i("LOGIN_PAGE").toStr("login");
                        if (!cms.newCookies) { cms.newCookies = {}; }
                        cms.newCookies.redirect_after_login = cms.url.pathname + (cms.url.search || '');
                        cms.redirect = '/' + _loginPage;
                    }
                    resolve('Warning: permission denied. [WARN5111]');
                }
                return;
            }

        } else {
            // NON-HTML/JSON RESOURCES
            // cms.Html += 'DEBUGGER: get non-html file<br>pathExt=' + cms.pathExt +'<br>cms.url.pathname=' + cms.url.pathname + '<br>urlBasePath=' + cms.urlBasePath + '<br>';
            if (cms.urlBasePath.toLowerCase() == 'cmscommon') {
                // look for file in cmsCommon
                cms.fileFullPath = cms.FindFileInFolders(cms.urlFileName,
                    './' + cms.urlPathList.join('/')
                );
            } else {
                // look for file in SITE folder
                cms.fileFullPath = cms.FindFileInFolders(cms.urlFileName,
                    './websites/' + cms.siteId + '/' + cms.urlPathList.join('/')
                );
            }
            cms.mimeType = cms.mime[cms.pathExt] || 'text/plain';
            cms.resultType = 'file';
            cms.Html += 'DEBUGGER: cms.fileFullPath=[' + cms.fileFullPath + ']<br>mimeType=' + cms.mimeType;
            cms.logMessage(5,"Success: resultType[" + cms.resultType + "] [MSG5121]");
            resolve(''); // success
            return;
        }
        cms.logMessage(5,"Success: resultType[" + cms.resultType + "] [MSG5131]");
        resolve(''); // success
        return;
        // ================================================ END
            } catch (err) {
                let errmsg = "ERROR: " + _siteID + ".CreateHtml(): " + err;
                console.log(errmsg);
                cms.logError(errmsg + " [ERR5141]");
                reject(errmsg);
                return;
            }
        });
    }

    CustomTags(ret, cms) { // async
        return new Promise(async (resolve,reject) => {
            try {
                // =========================================== BEGIN
                var content = new StringBuilder();
                ret.Processed = true;
                switch (ret.Tag.toLowerCase()) {
                    case "errmsg":
                        if (this.errorMessage) {
                            ret.ReturnContent = "<div style='background:red; padding: 20px; border:solid 3px #000;'>" + this.errorMessage + "</div>";
                        }

                        break;
                    case "tag2":
                        content.append("tag2_content");
                        break;
                    default:
                        ret.Processed = false;
                        break;
                }
                ret.ReturnContent += content.toString();
                resolve(true);
                return;
                // =========================================== END
            } catch (err) {
                let errmsg = "ERROR: " + _siteID + ".CustomTags(): " + err;
                cms.logError(errmsg + " [ERR5211]");
                reject("ERROR: [ERR5211]");
                return;
            }
        });
    }
}

module.exports = webEngine;