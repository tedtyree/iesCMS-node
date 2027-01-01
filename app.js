const _startBanner = '========================================\n========================================\n#### iesCMS Startup Process\n';
process.stdout.write(_startBanner);
process.stderr.write(_startBanner);

var http = require('http');
//var axios = require('axios');
const jwt = require('jsonwebtoken');
const crypto = require('crypto'); // Google SSO broker mode - handoff token nonce, docs/google-sso-site-mode-plan.md
const { parse, stringify } = require('querystring');// form submission 
const { Console } = require('console');

//const querystring = require('querystring');
const { readdirSync, statSync, existsSync, createReadStream, appendFileSync, readFileSync, openSync, readSync, closeSync } = require('fs');
const path = require('path');
const FlexJson = require('./require/FlexJson/FlexJsonClass.js');
const jsonConstants = require('./require/FlexJson/FlexJsonConstants.js');
const iesCommonLib = require('./require/iesCommon.js');
const iesUser = require('./require/iesUser.js');
const initSiteDatabases = require('./require/iesDB/iesDbInit.js');
const { buildCommonHandlers, buildSiteCmdRegistry } = require('./require/cmdRegistry.js');
const { resolveSiteConfigPath } = require('./require/resolveSiteConfig.js');
const { clearRequireCacheUnderDir, clearRequireCacheForFile } = require('./require/hotReload.js');

// Last-resort safety net [#REQ-CRASH-01]: this one Node process serves every site on the
// server, so an uncaught exception or unhandled promise rejection anywhere in request handling
// must never be allowed to crash it — that takes every other site down too, not just whichever
// request triggered it. Confirmed concretely: a single request with a malformed URL (a stray
// leading "//") threw an uncaught `TypeError: Invalid URL` out of `new URL(req.url, ...)` in the
// http.createServer callback below, with nothing catching it, and killed the whole process.
// That specific case is also fixed at its source (see the try/catch around that `new URL()`
// call) — this is the backstop for any other request-triggered exception, known or not. Node's
// own docs caution that resuming "normal operation" after uncaughtException isn't always safe
// (something mid-mutation when the exception hit could be left inconsistent) — but for an HTTP
// server handling many independent, unrelated requests, logging and continuing is still far
// better than taking down every other site's visitors over one bad request whose own local
// state is now moot anyway.
process.on('uncaughtException', (err) => {
    console.log('[FATAL-CAUGHT] Uncaught exception (process kept alive): ' + (err && err.stack ? err.stack : err));
});
process.on('unhandledRejection', (reason) => {
    console.log('[FATAL-CAUGHT] Unhandled promise rejection (process kept alive): ' + (reason && reason.stack ? reason.stack : reason));
});

var httpQueryId = 0;

var websiteEngines = {};
var websiteEnginePaths = {}; // siteId -> resolved absolute engine path actually require()'d at
                              // load time (site override or legacy fallback) — needed by
                              // reloadSite() below since the legacy path lives OUTSIDE the
                              // site's own folder [#REQ-HOTRELOAD]. No entry = pure cmsCommon site.
var debugLog = "";
var debugMode = 99;
var debugFile = "";
var debugHttpFile = "";
var forwardedHost = false;  // For PRODUCTION set this to true :: forces us to read x-forwarded-host instead

let vStatic = null;
let vDynamic = null;

var serverPort = 8118; // default port can be overridden in server.cfg
const serverSecretsFolder = "./secrets/";
const serverConfig = serverSecretsFolder + "server.cfg";

function requireDynamically(path) {
      path = path.split('\\').join('/'); // Normalize windows slashes
      return eval(`require('${path}');`); // Ensure Webpack does not analyze the require statement
}

function timestamp() {
      function pad(n) { return n < 10 ? "0" + n : n }
      let d = new Date();
      let dash = "-";
      return d.getFullYear() + dash +
            pad(d.getMonth() + 1) + dash +
            pad(d.getDate()) + dash +
            pad(d.getHours()) + dash +
            pad(d.getMinutes()) + dash +
            pad(d.getSeconds())
}


// Get list of websites [#REQ-FOLDER-01-01]
var sitesPath = './websites'
var dlist = readdirSync(sitesPath).filter(function (file) {
      return statSync(sitesPath + '/' + file).isDirectory();
});
var iesDomains = {};
var siteList = [];
var siteSecrets = {}; // siteID -> { cfg: FlexJson, path, mtimeMs }, from websites/<siteID>/secrets/secrets.jfx — see getSiteSecrets() below [#REQ-SECRETS-01]
var siteConfigs = {}; // siteID -> { cfg: FlexJson, path, mtimeMs }, from each site's site.cfg/site.jfx — see getSiteConfig() below [#REQ-CONFIG-01-07]

// Static file allow-list [#REQ-STATIC-ALLOW-01] — see CLAUDE.md "Static File Allow-List".
// Default-deny: any request that would otherwise fall into website_engine.js's generic
// "NON-HTML/JSON RESOURCES" branch (any extension other than '', htm, html, cfg) is blocked
// unless its top-level folder (or, for a root-level request, its exact filename) is on one
// of these two lists, or a site's own StaticAllowFolders/StaticAllowFiles (site.cfg/site.jfx)
// extends it. Kept hardcoded here, not in server.cfg, deliberately — this is security
// policy, reviewed via normal code review, not an ops-editable, git-ignored setting.
const STATIC_ALLOW_FOLDERS = [
      'images', 'img', 'css', 'js', 'styles', 'src', 'assets', 'fonts', 'modules',
      'require', 'cmd', 'spam', 'content', 'blogs'
];
const STATIC_ALLOW_ROOT_FILES = [
      'favicon.ico', 'robots.txt', 'sitemap.txt', 'manifest.json', 'sw.js',
      'apple-touch-icon.png', 'humans.txt'
];

// Reads a FlexJson array value (e.g. cms.SITE.i('StaticAllowFolders')) into a lowercased
// Set of strings. Safe against a missing key: FlexJson.i() on a missing key returns a
// truthy jsonType:"null" stub whose own [Symbol.iterator] yields itself once rather than
// zero times, so this deliberately checks jsonType === 'array' before iterating at all.
function flexArrayToSet(flexNode) {
      const set = new Set();
      if (flexNode && flexNode.jsonType === 'array') {
            for (const item of flexNode) {
                  const v = (item && typeof item.toStr === 'function') ? item.toStr('').trim() : '';
                  if (v) { set.add(v.toLowerCase()); }
            }
      }
      return set;
}

// Load SERVER parameters [#REQ-CONFIG-01-01]
let serverCfg = new FlexJson();
serverCfg.DeserializeFlexFile(serverConfig); // Cannot log the error yet, log file has not been created.
if (serverCfg.Status == 0) {
      serverPort = serverCfg.getNum('serverPort', serverPort);
      debugMode = serverCfg.getNum('debugMode', debugMode);
      forwardedHost = serverCfg.getBool('forwardedHost', forwardedHost);
} else {
      throw new Error('Error :failed to parse server config1 ' + serverCfg.statusMsg);
}


// This runs during startup. The debugMode is coming from server.cfg above
if (debugMode > 0) {
      var ts = timestamp();
      debugFile = "./log/app_log_" + ts + ".txt";
      appendFileSync(debugFile, "app.js Start: " + ts + "\n");
}

// Now that the log file is set, log the error that may have occurred when opening server.cfg above.
if (serverCfg.Status != 0 && debugMode > 0) {
      appendFileSync(debugFile, "ERROR: Failed to load server.cfg. [ERR9417]\n");
}

const commonDir = 'cmsCommon';
try {
      // Load/Reqiure Common engine - should always exist...
      var commonEnginePath = './' + commonDir + '/require/website_engine.js';
      if (existsSync(commonEnginePath)) {
            try {
                  var newCEngine = require(commonEnginePath);
            } catch (errWebCEngine) {
                  console.log("!!! ERROR LOADING COMMON ENGINE: " + commonEnginePath);
                  console.error(errWebCEngine);
            }
            websiteEngines[commonDir] = new newCEngine(commonDir);
            console.log("LOAD/REQUIRE COMMON ENGINE: " + commonEnginePath);
       } else {
            console.log("!!! ERROR COMMON ENGINE NOT FOUND: " + commonEnginePath);
       }

} catch (err) {
      console.error(err);
}

// Common handlers scanned once, independently of siteList — a per-site cmd registry is
// just a clone of this plus that site's own cmd/ folder (see buildSiteCmdRegistry)
// [#REQ-API-06-01]. A common handler that fails to load is logged by buildCommonHandlers
// itself (it's a shared platform concern, not a per-site one) — commonHandlersErrors
// isn't used further here, but is kept so a future startup-summary log has it on hand.
const { handlers: commonHandlers, errors: commonHandlersErrors } = buildCommonHandlers();
const cmdRegistry = {}; // siteId -> that site's handler registry, populated by loadSite() below

// Registers one site for the first time: parses its site.cfg/site.jfx (if present),
// caches it, loads its optional secrets.jfx, registers its domains, requires+instantiates
// its website_engine.js (site override or legacy fallback), and builds its cmd registry
// entry. Used both by the startup loop right below and later by discoverNewSites() for a
// site folder added after boot, without restarting the process [#REQ-HOTRELOAD].
function loadSite(dDir) {
      var dPath = resolveSiteConfigPath(sitesPath, dDir);
      try {
            if (dPath) {
                  //file exists
                  // ThrowOnError=false: a parse failure sets Status/statusMsg with the exact
                  // line/position of the problem instead of throwing — see the Status==0 check below.
                  let thiscfg = new FlexJson(undefined, undefined, false);
                  thiscfg.DeserializeFlexFile(dPath);
                  if (thiscfg.Status == 0 && thiscfg.jsonType == 'object') {
                        let siteID = thiscfg.i("SITEID").toStr();
                        if (siteID != '' && siteID == dDir) {
                              console.log('>>> SITEID: ' + thiscfg.i("SITEID").toStr());
                              if (!siteList.includes(siteID)) { siteList.push(siteID); }

                              // Cache the already-parsed site config (avoids a second parse of the
                              // same file), kept fresh via a cheap per-request mtime check rather
                              // than a full re-parse every request — see getSiteConfig() below [#REQ-CONFIG-01-07]
                              try {
                                    const siteCfgStat = statSync(dPath);
                                    siteConfigs[siteID] = { cfg: thiscfg, path: dPath, mtimeMs: siteCfgStat.mtimeMs };
                              } catch { /* shouldn't happen — dPath was just read above — fall through to per-request live lookup */ }

                              // Optional per-site secrets, loaded once at startup and kept fresh via
                              // a cheap per-request mtime check (see getSiteSecrets() below) [#REQ-SECRETS-01]
                              // NOT part of the site.cfg/site.jfx dual-naming resolver above — this
                              // filename is always exactly secrets.jfx.
                              const secretsPath = `./websites/${dDir}/secrets/secrets.jfx`;
                              let secretsStat = null;
                              try { secretsStat = statSync(secretsPath); } catch { /* no secrets.jfx for this site — optional, fine */ }
                              if (secretsStat) {
                                    // ThrowOnError=false: reports Status/statusMsg (with the exact
                                    // line/position of a syntax problem) instead of throwing.
                                    let secretsCfg = new FlexJson(undefined, undefined, false);
                                    secretsCfg.DeserializeFlexFile(secretsPath);
                                    if (secretsCfg.Status == 0 && secretsCfg.jsonType == 'object') {
                                          siteSecrets[siteID] = { cfg: secretsCfg, path: secretsPath, mtimeMs: secretsStat.mtimeMs };
                                          console.log('  +++ SECRETS loaded for [' + siteID + ']');
                                    } else {
                                          console.log('ERROR: Failed to parse ' + secretsPath + ': ' + secretsCfg.statusMsg);
                                    }
                              }

                              // loop through
                              let domainList = thiscfg.i('Domains');
                              for (const oneDomain of domainList) {
                                    let domainName = oneDomain.toStr().toLowerCase();
                                    // FUTURE: Check for duplicates - raise error
                                    if (iesDomains[domainName]) {
                                          console.log("ERROR: Duplicate Domain [" + domainName + "] ./websites/" + dDir);
                                    } else {
                                          console.log("  +++ " + domainName + " [" + siteID + "]");
                                          iesDomains[domainName] = siteID;
                                    }
                              }
                        } else {
                              // Problem with SITEID
                              console.log("ERROR: SiteID missmatch [" + siteID + "] ./websites/" + dDir);
                        }
                  } else {
                        // Problem reading config...
                        console.log(">>> Failed to read " + dPath);
                        console.log("status=" + thiscfg.Status + ", statusMsg=" + thiscfg.statusMsg); // NOTE: was "StatusMsg" (wrong case, always undefined) prior to this fix
                  }
            }

            // Load/Reqiure website engine if it exists...
            var enginePath = './websites/' + dDir + '/require/website_engine.js';
            if (!existsSync(enginePath)) {
                  enginePath = './require/website_' + dDir + '.js'; // Old location - backwards compatible
            }
            if (existsSync(enginePath)) {
                  //var newEngine = requireDynamically(enginePath);
                  try {
                        var newEngine = require(enginePath);
                  } catch (errWebEngine) {
                        console.log("!!! ERROR LOADING WEBSITE ENGINE: " + enginePath);
                        console.error(errWebEngine);
                  }
                  //websiteEngines[dDir] = newEngine; //new newEngine();
                  websiteEngines[dDir] = new newEngine(dDir);
                  websiteEnginePaths[dDir] = path.resolve(enginePath); // [#REQ-HOTRELOAD] track actual path used, for reloadSite()
                  console.log("LOAD/REQUIRE WEBSITE ENGINE: " + enginePath);
            }

      } catch (err) {
            console.error(err)
      }

      // Build this site's cmd registry entry (cheap clone of commonHandlers + that site's
      // own cmd/ folder, existsSync-guarded — see buildSiteCmdRegistry) [#REQ-API-06-02..04].
      // Only for a folder that actually turned into a registered site above — otherwise
      // (e.g. reloadOrLoadSite() probing a bogus siteId) this would leave a spurious
      // cmdRegistry[dDir] entry behind even though the site was never registered.
      let handlerErrors = [];
      if (siteList.includes(dDir)) {
            const built = buildSiteCmdRegistry(dDir, commonHandlers);
            cmdRegistry[dDir] = built.registry;
            handlerErrors = built.errors;
            if (handlerErrors.length) {
                  console.log(`[CMD] WARNING: site [${dDir}] registered with ${handlerErrors.length} cmd handler(s) that FAILED to load — see [CMD] lines above.`);
            }
      }
      return { registered: siteList.includes(dDir), handlerErrors };
}

console.log('DIR List:' + JSON.stringify(dlist));
dlist.forEach(loadSite);

// reloadSite(siteId) — hot-reloads one ALREADY-KNOWN site's website_engine.js +
// cmd/**/*.js from disk, without restarting the process [#REQ-HOTRELOAD]. Never touches
// cmsCommon (shared engine/handlers — out of scope, a bug fix there still needs
// `pm2 restart iescms`) and never discovers brand-new site folders (see discoverNewSites
// below for that). On ANY failure — a thrown error, OR one or more cmd handler files
// that failed to require() — commits NOTHING and leaves the PREVIOUS
// websiteEngines[siteId]/cmdRegistry[siteId] in place, same last-known-good philosophy
// as getSiteConfig(). This is deliberately all-or-nothing: buildSiteCmdRegistry()
// catches a bad require() internally so ONE broken handler file never blocks the rest of
// the folder from loading, but silently committing a registry that's missing that one
// handler while reporting success:true would be exactly the kind of lie a deploy script
// must not be told — so any handler load failure aborts the whole reload instead of
// partially applying it (flagged during review — a success:true next to a silently
// dropped handler is how a deploy lies).
function reloadSite(siteId) {
      if (!siteList.includes(siteId)) {
            return { success: false, error: `Unknown siteId: ${siteId}` };
      }
      const siteFolder = path.resolve('./websites/' + siteId);
      const enginePathUsed = websiteEnginePaths[siteId]; // undefined => no custom engine (pure cmsCommon)

      try {
            const clearedUnderFolder = clearRequireCacheUnderDir(siteFolder);
            if (enginePathUsed && !normalizedStartsWith(enginePathUsed, siteFolder)) {
                  clearRequireCacheForFile(enginePathUsed); // legacy ./require/website_<siteId>.js case
            }

            // Compute the new engine instance + new cmd registry WITHOUT committing either
            // yet — only written into websiteEngines/cmdRegistry below once we know the
            // whole reload is clean, so a handler-load failure can still roll back the
            // (already-succeeded) engine re-require too.
            let newEngineInstance = null;
            if (enginePathUsed) {
                  const EngineCtor = require(enginePathUsed); // fresh require — cache just busted
                  newEngineInstance = new EngineCtor(siteId);
            }
            const { registry: newRegistry, errors: handlerErrors } = buildSiteCmdRegistry(siteId, commonHandlers);

            if (handlerErrors.length) {
                  console.log(`[RELOAD] ERROR: Site [${siteId}] reload ABORTED — ${handlerErrors.length} cmd handler(s) failed to load: ${handlerErrors.map(e => `${e.file} (${e.error})`).join('; ')} — keeping previous engine/registry`);
                  return { success: false, siteId, error: `${handlerErrors.length} cmd handler(s) failed to load`, handlerErrors };
            }

            if (newEngineInstance) { websiteEngines[siteId] = newEngineInstance; }
            cmdRegistry[siteId] = newRegistry; // commonHandlers untouched

            console.log(`[RELOAD] Site [${siteId}] reloaded OK — engine=${enginePathUsed || '(none - cmsCommon only)'}, cache entries cleared=${clearedUnderFolder.length}`);
            return { success: true, siteId };
      } catch (err) {
            console.log(`[RELOAD] ERROR: Failed to reload site [${siteId}]: ${err.message} — keeping previous engine/registry`);
            console.error(err);
            return { success: false, error: err.message, siteId };
      }
}

// True if resolvedFilePath falls under resolvedDirPath (case-insensitive on win32, since
// require.cache keys preserve on-disk casing but the FS is case-insensitive there).
function normalizedStartsWith(resolvedFilePath, resolvedDirPath) {
      const norm = (p) => process.platform === 'win32' ? p.toLowerCase() : p;
      return norm(resolvedFilePath).startsWith(norm(resolvedDirPath) + path.sep);
}

// discoverNewSites() — re-lists ./websites for folders not already in siteList and
// registers each one via loadSite() (first-time onboarding: config, secrets, domains,
// engine, cmd registry). Does not touch any already-known site [#REQ-HOTRELOAD].
function discoverNewSites() {
      const currentDirs = readdirSync(sitesPath).filter(function (file) {
            return statSync(sitesPath + '/' + file).isDirectory();
      });
      const candidateDirs = currentDirs.filter(dDir => !siteList.includes(dDir));
      const beforeCount = siteList.length;
      candidateDirs.forEach(loadSite);
      // Only the siteIds that actually got registered by the loadSite() calls above (it
      // only pushes to siteList on success) — a candidate folder whose SITEID doesn't
      // match its folder name, or a leftover non-site directory, must NOT be reported as
      // newly added just because its folder name wasn't already in siteList.
      return siteList.slice(beforeCount);
}

// reloadAll() — discovers+registers any brand-new site folders, then hot-reloads every
// other already-known site's engine/cmd code [#REQ-HOTRELOAD]. The newly-discovered
// sites are skipped in the reload pass since loadSite() already loaded them fresh.
function reloadAll() {
      const added = discoverNewSites();
      const results = siteList
            .filter(siteId => !added.includes(siteId))
            .map(siteId => reloadSite(siteId));
      return { success: results.every(r => r.success), added, results };
}

// reloadOrLoadSite(siteId) — the ?site=<id> control-endpoint path: hot-reload if <id> is
// already a known site, or treat it as first-time onboarding of a just-added site
// folder otherwise [#REQ-HOTRELOAD]. success reflects whether <id> actually ended up in
// siteList after loadSite() runs (loadSite only pushes a siteId once its config parses
// and SITEID matches the folder name — see loadSite above). A first-time onboarding
// that registered the site but had one or more cmd handlers fail to load is still
// reported as success:true (the site IS now servable) but with handlerErrors attached —
// unlike reloadSite()'s all-or-nothing rollback, there's no "previous good state" to
// roll back to on a brand-new site.
function reloadOrLoadSite(siteId) {
      if (siteList.includes(siteId)) { return reloadSite(siteId); }
      const { registered, handlerErrors } = loadSite(siteId);
      return registered
            ? { success: true, siteId, added: true, ...(handlerErrors.length ? { handlerErrors } : {}) }
            : { success: false, siteId, error: `Not a known site and no valid site.cfg/site.jfx found under websites/${siteId}` };
}

// getSiteSecrets(siteId) — returns the cached FlexJson secrets for a site, reloading it if
// its secrets.jfx file has changed since the last load (cheap fs.statSync().mtimeMs check,
// not a full re-parse) [#REQ-SECRETS-01]. Sites with no secrets.jfx at startup have no entry
// in siteSecrets and always return an empty FlexJson at zero I/O cost — adding a secrets.jfx
// to a site that didn't have one at boot still requires a restart, same as adding a brand-new
// site folder; only rotating/editing an ALREADY-present secrets.jfx is picked up live.
function getSiteSecrets(siteId) {
      const cached = siteSecrets[siteId];
      if (!cached) { return new FlexJson("{}"); }
      let stat;
      try {
            stat = statSync(cached.path);
      } catch {
            return cached.cfg; // e.g. transient FS hiccup — keep serving the last-known-good copy
      }
      if (stat.mtimeMs === cached.mtimeMs) {
            return cached.cfg; // unchanged since last load — reuse cache, no re-parse
      }
      // ThrowOnError=false: a bad edit (e.g. a typo introduced while rotating a key) reports via
      // Status/statusMsg — with the exact line/position of the problem — instead of throwing, so
      // a syntax error can never crash the request handler and is always logged with full detail.
      let secretsCfg = new FlexJson(undefined, undefined, false);
      secretsCfg.DeserializeFlexFile(cached.path);
      if (secretsCfg.Status == 0 && secretsCfg.jsonType == 'object') {
            siteSecrets[siteId] = { cfg: secretsCfg, path: cached.path, mtimeMs: stat.mtimeMs };
            console.log('  +++ SECRETS reloaded for [' + siteId + ']');
            return secretsCfg;
      }
      console.log('ERROR: Failed to parse ' + cached.path + ' on reload: ' + secretsCfg.statusMsg + ' — keeping previous secrets');
      return cached.cfg; // parse failed — keep serving the last-known-good copy rather than going blank
}

// getSiteConfig(siteId) — returns { cfg, err } for a site's site.cfg/site.jfx, reloading it if
// the file has changed since the last load (cheap fs.statSync().mtimeMs check, not a full
// re-parse every request) [#REQ-CONFIG-01-07]. Unlike getSiteSecrets(), site config is REQUIRED
// (every real site has one), so a siteId with no cache entry (e.g. mimic targeting a site that
// wasn't successfully discovered at startup) falls back to a direct, uncached read via
// resolveSiteConfigPath() — the same live-lookup the platform always did before this change —
// rather than silently returning empty. err is 0 on success, 173 if the site truly can't be
// found/parsed either way (same error code/format the caller used previously).
function getSiteConfig(siteId) {
      const cached = siteConfigs[siteId];
      if (cached) {
            let stat;
            try {
                  stat = statSync(cached.path);
            } catch {
                  return { cfg: cached.cfg, err: 0 }; // e.g. transient FS hiccup — keep serving last-known-good
            }
            if (stat.mtimeMs === cached.mtimeMs) {
                  return { cfg: cached.cfg, err: 0 }; // unchanged since last load — reuse cache, no re-parse
            }
            // ThrowOnError=false: a bad live edit reports via Status/statusMsg — with the exact
            // line/position of the problem — instead of throwing, so it can never crash the
            // request handler and is always logged with full detail.
            let newCfg = new FlexJson(undefined, undefined, false);
            newCfg.DeserializeFlexFile(cached.path);
            if (newCfg.Status == 0 && newCfg.jsonType == 'object') {
                  siteConfigs[siteId] = { cfg: newCfg, path: cached.path, mtimeMs: stat.mtimeMs };
                  console.log('  +++ SITE config reloaded for [' + siteId + ']');
                  return { cfg: newCfg, err: 0 };
            }
            console.log('ERROR: Failed to parse ' + cached.path + ' on reload: ' + newCfg.statusMsg + ' — keeping previous site config');
            return { cfg: cached.cfg, err: 0 }; // parse failed — keep serving last-known-good rather than going blank
      }

      // No cache entry for this siteId — live fallback (unknown/uncached site, e.g. via mimic)
      const dPath = resolveSiteConfigPath(sitesPath, siteId);
      if (dPath) {
            let tmpCfg = new FlexJson(undefined, undefined, false);
            tmpCfg.DeserializeFlexFile(dPath);
            if (tmpCfg.Status == 0 && tmpCfg.jsonType == 'object') {
                  return { cfg: tmpCfg, err: 0 };
            }
            console.log('ERROR: Failed to parse ' + dPath + ' for uncached site [' + siteId + ']: ' + tmpCfg.statusMsg);
      }
      return { cfg: new FlexJson("{}"), err: 173 };
}

// Initialize site databases after the site list has been built.
// Runs async in the background during startup — fires and doesn't block the HTTP server.
initSiteDatabases(siteList, serverCfg, debugFile).catch(err => {
      console.error('[DB-INIT] Unhandled error:', err);
      if (debugFile) { appendFileSync(debugFile, '[DB-INIT] Unhandled error: ' + err.message + '\n'); }
});

// Local-only hot-reload control endpoint [#REQ-HOTRELOAD] — see docs/site-hot-reload.md.
// Opt-in via AdminControlPort in server.cfg (absent/0 = disabled, same "pay only if
// configured" convention as a site's optional secrets.jfx). Intended for a deploy
// script or server admin running ON this box (e.g. the last step of a CI/CD deploy) —
// NOT a site-facing API, so it is bound explicitly to '127.0.0.1' (never '0.0.0.0'),
// making it unreachable off-box at the OS/network level regardless of firewall state.
// Must never be proxied by Apache/Caddy to the public internet.
//   GET /reload             -> reloadAll()      (discovers new sites too)
//   GET /reload?site=<id>   -> reloadSite(id), or loadSite(id) if <id> is a brand-new folder
const adminControlPort = serverCfg.getNum('AdminControlPort', 0);
if (adminControlPort > 0) {
      const controlServer = http.createServer((req, res) => {
            const reqUrl = new URL(req.url, 'http://127.0.0.1');
            if (reqUrl.pathname !== '/reload') {
                  res.writeHead(404, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ success: false, error: 'Not found' }));
                  return;
            }
            const siteId = reqUrl.searchParams.get('site');
            const result = siteId ? reloadOrLoadSite(siteId) : reloadAll();
            res.writeHead(result.success ? 200 : 500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
      });
      // Without this handler, a listen() failure (e.g. the port is already taken by
      // another app on this server) is an unhandled 'error' event — Node throws and
      // takes down the ENTIRE iescms process (every site), just because this optional
      // admin feature collided with something else. Log it clearly instead (reaches
      // `pm2 logs iescms`) and keep serving every site normally without the control
      // endpoint [#REQ-HOTRELOAD].
      controlServer.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                  console.log(`[CONTROL] ERROR: AdminControlPort ${adminControlPort} is already in use by another process on this server — the local hot-reload endpoint will NOT be available. Site serving on port ${serverPort} is unaffected. Pick a different AdminControlPort in secrets/server.cfg (then restart) to enable it.`);
            } else {
                  console.log(`[CONTROL] ERROR: Failed to start local hot-reload endpoint on 127.0.0.1:${adminControlPort}: ${err.message} — site serving on port ${serverPort} is unaffected.`);
                  console.error(err);
            }
      });
      controlServer.listen(adminControlPort, '127.0.0.1', () => {
            console.log(`[CONTROL] Local hot-reload endpoint listening on 127.0.0.1:${adminControlPort}`);
      });
}

function parseCookies(str) {
      let rx = /([^;=\s]*)=([^;]*)/g;
      let obj = {};
      for (let m; m = rx.exec(str);)
            obj[m[1]] = decodeURIComponent(m[2]);
      return obj;
}

function stringifyCookies(thesecookies) {
      return Object.entries(thesecookies)
            .map(([k, v]) => k + '=' + encodeURIComponent(v))
            .join('; ');
}

// Builds 'Set-Cookie' header value strings from cms.newCookies [#REQ-COOKIE-01].
// A plain string value (the original, still-supported form) -> session cookie, unchanged
// behavior for every existing caller. An empty string -> clears the cookie (Max-Age=0), also
// unchanged. A { value, maxAge } object -> a persistent cookie with that Max-Age (seconds).
// Shared by the 'html', 'file', and 'redirect' resultType branches below so all three can set a
// long-lived cookie, not just 'html'/'redirect' as before.
function buildCookieHeaders(cms) {
      const headers = [];
      for (const [_ck, _cv] of Object.entries(cms.newCookies || {})) {
            if (_cv === '') {
                  headers.push(_ck + '=; Max-Age=0; Path=/');
            } else if (_cv && typeof _cv === 'object') {
                  const maxAge = Number(_cv.maxAge) || 0;
                  headers.push(_ck + '=' + encodeURIComponent(_cv.value || '') + '; Path=/' + (maxAge > 0 ? '; Max-Age=' + maxAge : ''));
            } else {
                  headers.push(_ck + '=' + encodeURIComponent(_cv) + '; Path=/');
            }
      }
      return headers;
}


// **************************************************************************
// **************************************************************************
// **************************************************************************
// **************************************************************************
// **************************************************************************
// **************************************************************************
// **************************************************************************

http.createServer(async (req, res) => {

      let cms = new iesCommonLib(); // Primary CMS object to hold all things CMS
      let err = 0;
      let errMessage = "";

      //const { method, url, headers } = req;
      const q = 'z'; //url.parse(req.url,true).query;
      // A malformed path (e.g. a stray leading "//") throws here — confirmed via
      // "TypeError: Invalid URL" on req.url "//?mimic=mmm". Respond 400 and stop, rather than
      // letting it escape uncaught (see the global safety net above, [#REQ-CRASH-01]).
      try {
            cms.url = new URL(req.url, 'http://localhost');
      } catch (urlErr) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            res.end('400 Bad Request');
            return;
      }
      cms.SERVER = serverCfg;
      cms.secretsFolder = serverSecretsFolder;
      cms.req = req;
      cms.setHttpQueryId(httpQueryId++);

      debugLog = "app.js:http.createServer(): url=" + req.url + "\n";

      
      cms.JWT_SECRET = cms.SERVER.getStr("JWT_SECRET");
      cms.JWT_EXPIRES_IN = cms.SERVER.getNum("JWT_EXPIRES_IN"); // seconds
      // Google web OAuth client ID — server-wide default. A site can override this via its
      // own site.cfg GOOGLE_CLIENT_ID (see cms.SITE.getStr in SessionLoginGoogle / per-site
      // auth-google handlers). There is deliberately no server-wide GOOGLE_ANDROID_CLIENT_ID:
      // each mobile app has its own Android package + signing key, so that value only makes
      // sense per-site — see websites/delta_align/site.cfg and PRD.md #REQ-MOBILE-AUTH-01-05.
      cms.GOOGLE_CLIENT_ID = cms.SERVER.getStr("GOOGLE_CLIENT_ID");

      // Get post data using query string 
      try {

            // Skip this for multipart/form-data (file uploads, e.g. admin/uploadImage): that
            // body is binary, not JSON/URL-encoded text, and a handler further down the request
            // (e.g. via formidable) needs to read cms.req's raw stream itself — reading it here
            // would both drain the stream (nothing left for that handler to read) and corrupt
            // binary bytes by decoding them as a UTF-8 string. Nothing downstream parses
            // multipart bodies out of cms.body/cms.bodyText today, so skipping this for that
            // content type changes no existing behavior [#REQ-UPLOAD-01].
            const isMultipart = (cms.req.headers['content-type'] || '').toLowerCase().startsWith('multipart/form-data');
            if (!isMultipart && (cms.req.method === 'POST' || cms.req.method === 'PATCH')) {

                  const buffers = [];
                  for await (const chunk of req) {
                        buffers.push(chunk);
                  }
                  cms.bodyText = Buffer.concat(buffers).toString();
				  
                  // Fake way to identify JSON payload vs. URL encoded payload
                  if (cms.bodyText.trim().substring(0,1) == '{') {
                        // JSON Payload
                        cms.body = JSON.parse(cms.bodyText);
                  } else {
                        // URL encoded payload
                        cms.body = parse(cms.bodyText);
                  }
                  // DEBUG
                  // console.log( cms.body );
            }
      } catch { }

      if (!cms.body) { cms.body = {}; }


      cms.noUser();
      const p = 'z'; //url.parse(req.url,true).pathname;
      const s = 'z'; //url.parse(req.url,true).search;

      // This runs for every HTTP request
      if (debugMode > 0) {
            var ts = timestamp();
            debugHttpFile = "./log/httpServer_log_" + ts + ".txt";
            appendFileSync(debugHttpFile, "httpServer Start: " + ts + "\n" +
                  "url: " + req.url + "\n");
      }


      cms.cookies = parseCookies(req.headers.cookie);
      if (!cms.cookies) { cms.cookies = {}; }

      if (!vStatic) {
            vStatic = Date.now();
      }
      vDynamic = Date.now();

      // parse URL
      /* var urlPath = req.url; ** use cms.url.pathname - includes path + file + extension (not query params)*/
      /* var urlParamString = null; */
      var pathExtPosition = cms.url.pathname.lastIndexOf('.');
      cms.pathExt = (pathExtPosition < 0) ? '' : cms.url.pathname.substr(pathExtPosition + 1).toLowerCase();
      cms.urlHost = null;
      if (!forwardedHost) { cms.urlHost = req.headers.host; }
      else { cms.urlHost = req.headers['x-forwarded-host']; }
      cms.clientIp = forwardedHost
          ? (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
          : req.socket.remoteAddress;

      // ----------------------------------------------------------------------------------
      // Google SSO "parent" (broker) mode - shared callback [PRD.md #REQ-GOOGLESSO-01-06/-07;
      // full design/rationale/risk writeup: docs/google-sso-site-mode-plan.md].
      // Intercepted here, BEFORE the per-site domain resolution/abort logic below, because the
      // broker's own Host (GoogleBroker.RedirectDomain, secrets/server.cfg) is not necessarily
      // any individual site's own registered domain at all - a request here would otherwise
      // have its connection destroyed by the "unknown domain" abort a few lines down.
      // ----------------------------------------------------------------------------------
      {
            const brokerDomain = ((cms.SERVER.i('GoogleBroker').getStr('RedirectDomain', '')) || '').toLowerCase().trim();
            const reqHostOnly = (cms.urlHost || '').toLowerCase().split(':')[0];
            if (brokerDomain && reqHostOnly === brokerDomain && cms.url.pathname.toLowerCase() === '/auth/google/callback') {
                  const fail = () => { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end('Google sign-in failed.'); };
                  try {
                        const code = cms.url.searchParams.get('code');
                        const stateToken = cms.url.searchParams.get('state');
                        const stateErr = cms.url.searchParams.get('error'); // e.g. user denied consent on Google's own page

                        if (stateErr || !code || !stateToken) { fail(); return; }

                        const state = cms.VerifyBrokerToken(stateToken, 'google_broker_state');
                        if (!state || !state.siteId || !state.nonce) { fail(); return; }

                        // state names a real, currently-known site - the open-redirect guard.
                        const { cfg: siteCfg, err: siteErr } = getSiteConfig(state.siteId);
                        if (siteErr) { fail(); return; }

                        const redirectUri = 'https://' + brokerDomain + '/auth/google/callback';
                        const email = await cms.ExchangeGoogleBrokerCode(code, redirectUri);
                        if (!email) { fail(); return; }

                        // Short-lived, single-use handoff token - the only thing carried across
                        // the next (structurally required) redirect back to the real site's own
                        // domain, so that site's own response (not the broker's) can Set-Cookie
                        // its JWT. See FinishGoogleBrokerLogin() in require/iesCommon.js.
                        const handoff = cms.SignBrokerToken(
                              { email, siteId: state.siteId, nonce: crypto.randomBytes(16).toString('hex') },
                              'google_broker_handoff', 120 // 2 minutes
                        );

                        const primaryDomain = (siteCfg.i('Domains').i(0).toStr('') || '').trim();
                        if (!primaryDomain) { fail(); return; }

                        res.writeHead(302, { Location: 'https://' + primaryDomain + '/auth-google-finish?handoff=' + encodeURIComponent(handoff) });
                        res.end();
                  } catch (brokerErr) {
                        console.log('[GoogleBroker] callback error: ' + brokerErr.message);
                        try { fail(); } catch { }
                  }
                  return;
            }
      }

      cms.urlBasePath = '';
      cms.urlFileName = '';
      cms.fileFullPath = ''; // This should get set by the website engine
      cms.resultType = '';
      cms.mimeType = '';
      cms.redirect = null; // note: if this is set to a url and fileType = HTML or REDIRECT then CMS attempts a redirect
      cms.newCookies = {};
      cms.abort = false; // set to TRUE to abort the request
      
      cms.urlPathList = decodeURI(cms.url.pathname).split("/");  // FUTURE: Not sure this is needed
      if (!cms.urlPathList[0]) { cms.urlPathList.shift(); } // removed the initial /
      if (cms.urlPathList.length <= 1 || (!cms.urlPathList[0])) {
            // no first item in path
            cms.urlBasePath = '';
      } else {
            cms.urlBasePath = cms.urlPathList[0].trim();
      }
      if (cms.urlPathList.length >= 1) {
            cms.urlFileName = cms.urlPathList.pop();
      }

      // Parse URL Parameters TODO
      // Already parsed... cms.url.query

      // Detemrine SiteID
      cms.siteId = null;
      try { cms.siteId = iesDomains[cms.urlHost.toLowerCase()]; } catch { }
      if (!cms.siteId) {
            err = 171; // ERR171
            errMessage = "Failed to find site for domain: " + cms.urlHost + " [ERR" + err + "]";
            if (debugMode > 0) {
                  appendFileSync(debugHttpFile, "ERROR: " + errMessage + "\n");
            }
            // We were getting peppered with odd URLs... so here we end the call rather than responding with the default hostsite
            cms.abort = true;  // this will skip other response types
            res.connection.destroy();
      }
      if (debugMode > 20) {
            appendFileSync(debugHttpFile, "requested siteId: [" + cms.siteId + "]\n");
      }
      // NOTE: ALL .cfg files are forbidden within iesCMS because they may contain sensitive information
      if (cms.pathExt == 'cfg') {
            err = 993; // ERR993
            errMessage = "Invalid file extention: " + cms.pathExt + " [ERR" + err + "]";
            if (debugMode > 0) {
                  appendFileSync(debugHttpFile, "ERROR: " + errMessage + "\n");
            }
            cms.resultType = 'notfound';
            cms.abort = true;  // this will skip other response types
      }

      // GET USER TOKEN - FUTURE: Move this to other location?
      // FUTURE: Do we need to read the jwt if we are requesting a non-html file/img/resource?
      // FUTURE: Include 2 exp date/time stamps - one causes verification every 1 hour if user is still valid
      //   the other is a long-term exp that determines how often the user needs to repeat the login process.
      if (cms.cookies.token && !cms.abort) {
            let token = cms.cookies.token;
            try {
                  const decoded = jwt.verify(token, cms.JWT_SECRET); // throws if expired or invalid
                  if (decoded && decoded.user) {
                        cms.setUser(new iesUser(decoded.user));
                  }
                  // Later we verify user.siteid
            } catch (jwtErr) {
                  console.log("cms.cookies.token=[" + cms.cookies.token + "]");
                  console.log("JWT ERROR: " + jwtErr.message);
            }

      }

      // Bearer token support for mobile API clients that cannot use cookies
      if ((!cms.user || cms.user.userid < 0) && !cms.abort) {
            const authHeader = req.headers['authorization'] || '';
            if (authHeader.startsWith('Bearer ')) {
                  try {
                        const bearerToken = authHeader.slice(7);
                        const decoded = jwt.verify(bearerToken, cms.JWT_SECRET);
                        if (decoded && decoded.user) {
                              cms.setUser(new iesUser(decoded.user));
                        }
                  } catch (e) { /* invalid/expired token — stays unauthenticated */ }
            }
      }

      // This is already done above?
      //cms.SERVER = serverCfg; // FUTURE: CLONE THIS JSON SO A WEBSITE ENGINE CANNOT MESS UP THE ORIGINAL
      cms.mimic = '';
      if (cms.siteId && !cms.abort) {
            // Mimic (can only mimic on hostsite)
            // NOTE: Idea of enableMimic:true in site.cfg will not work because it is not loaded yet
            if (cms.siteId == 'hostsite') {
                  var override = '';
                  // check if mimic specified in URL
                  if (cms.url.searchParams.get('mimic')) {
                        override = cms.url.searchParams.get('mimic');
                        // set mimic cookie
                        cms.newMimic = override;
                        cms.newCookies.mimic = override;
                  } else {
                        // check for mimic cookie
                        if (cms.cookies.mimic) {
                              override = cms.cookies.mimic;
                        }
                  }
                  if (override && override.toLowerCase() != 'none') {
                        cms.siteId = override;
                        cms.mimic = override;
                  }
            }
            if (debugMode > 20) {
            appendFileSync(debugHttpFile, "effective siteId: [" + cms.siteId + "]\n");
      }
            // Verify user.siteid - if incorrect, null-out the user and related permissions
            if (cms.user.siteId != cms.siteId) { cms.noUser(); }

            // Read Site config — cached at startup, kept fresh via a cheap per-request mtime
            // check (getSiteConfig() above) rather than a full re-parse every request [#REQ-CONFIG-01-07]
            const siteResult = getSiteConfig(cms.siteId);
            cms.SITE = siteResult.cfg;
            if (siteResult.err) {
                  err = siteResult.err;
                  errMessage = "Failed to load config file for site: " + cms.siteId + " (site.cfg or site.jfx) [ERR" + err + "]";
            }
            // Cached at startup, kept fresh via a cheap per-request mtime check (getSiteSecrets()
            // above) rather than a full re-parse every request like cms.SITE. Never part of the
            // HEADER->SITE->SERVER tag-lookup chain — access explicitly via cms.SECRETS.getStr(...) [#REQ-SECRETS-01]
            cms.SECRETS = getSiteSecrets(cms.siteId);
            cms.cmdRegistry = cmdRegistry[cms.siteId] || {}; // attach per-site cmd registry [#REQ-API-06-06]

            // Get a few key parameters from SITE
            cms.debugMode = cms.getParamNum("debugMode");

            // Legacy .ashx/.aspx permanent-redirect gatekeeper [#REQ-LEGACY-ASHX-01] —
            // strictly opt-in per site via LegacyAshxRedirect:true in site.cfg/site.jfx
            // (missing/false = zero behavior change, falls through to the static allow-list
            // below exactly as before). For a migrated site whose old .NET/ASP app served
            // pages as <oldSiteId>/<page>.ashx or <oldSiteId>/<page>.aspx (iesCMS's old URL
            // scheme), this 301-redirects to the new site's equivalent page so existing
            // Google/cached links keep working instead of 404ing. LegacyUrlPrefix (default "")
            // names the old site's folder/SiteID segment to strip — the new site's own SiteID
            // is often different (e.g. upvnews' old SiteID was "news": /news/contact.ashx ->
            // /contact), so this can't just reuse cms.siteId. Query string is preserved
            // verbatim; only a leading segment that case-insensitively matches LegacyUrlPrefix
            // is stripped, and only the trailing ".ashx"/".aspx" is removed from the filename —
            // everything else in the path (and whether a page by that name actually exists) is
            // left for the normal page lookup to resolve, same as any other URL.
            // NOTE on .aspx specifically: this only helps a site whose old .aspx URLs were one
            // physical page per file (the same pattern .ashx used here). A site that instead
            // routed many pages through a single shared .aspx dispatcher (e.g.
            // default.aspx?page=X) needs an actual page-name lookup, not a URL rewrite — this
            // generic strip-and-redirect won't resolve those correctly, so such a site should
            // simply not set LegacyAshxRedirect.
            // GET only: a 301/302 redirect response to a POST always drops the request body —
            // any surviving old <form action="...ashx/aspx"> (e.g. a leftover un-migrated login
            // form) would have its submitted fields silently discarded and land on some
            // unrelated GET page instead of ever reaching a real handler. A POST to a legacy
            // URL this platform has no handler for should just fall through to its normal
            // (unrelated) outcome, not get redirected.
            if (!cms.abort && req.method == 'GET' && (cms.pathExt == 'ashx' || cms.pathExt == 'aspx') && cms.SITE.getBool('LegacyAshxRedirect', false)) {
                  const legacyPrefix = cms.SITE.getStr('LegacyUrlPrefix', '').toLowerCase();
                  let segs = decodeURI(cms.url.pathname).replace(/^\/+/, '').split('/');
                  if (legacyPrefix && segs[0] && segs[0].toLowerCase() == legacyPrefix) { segs = segs.slice(1); }
                  let last = (segs.pop() || '').replace(/\.(ashx|aspx)$/i, '');
                  segs.push(last);
                  cms.redirect = '/' + segs.join('/') + (cms.url.search || '');
                  cms.redirectStatusCode = 301;
                  cms.resultType = 'redirect';
                  cms.abort = true; // short-circuits the allow-list check below (which already respects cms.abort)
            }

            // Static file allow-list [#REQ-STATIC-ALLOW-01] — default-deny for anything
            // that would otherwise fall into the generic static-file branch. Only applies
            // to that branch (not '', htm, html — page lookups; not cfg — already blocked
            // above) and exempts /orig/* entirely, which has its own dedicated gatekeeper
            // + containment check directly below.
            if (!cms.abort && cms.pathExt && cms.pathExt != 'htm' && cms.pathExt != 'html'
                  && cms.urlBasePath.toLowerCase() != 'orig') {
                  // Rule 1: hidden (dot-prefixed) path segments are always blocked — kills
                  // /.git/*, /.github/*, /.claude/*, /.env, etc. — except the literal
                  // ".well-known" segment, which is only exempted from THIS rule and still
                  // has to pass Rule 2 below like any other folder (not relying on the
                  // reverse proxy — Apache/Caddy configs vary and aren't verified per-site).
                  const isHiddenSeg = (seg) => !!seg && seg.substr(0, 1) == '.' && seg.toLowerCase() != '.well-known';
                  const hiddenHit = isHiddenSeg(cms.urlBasePath) || isHiddenSeg(cms.urlFileName)
                        || cms.urlPathList.some(isHiddenSeg);
                  if (hiddenHit) {
                        err = 994; // ERR994
                        errMessage = "Blocked hidden path segment: " + cms.url.pathname + " [ERR" + err + "]";
                        if (debugMode > 0) {
                              appendFileSync(debugHttpFile, "ERROR: " + errMessage + "\n");
                        }
                        cms.resultType = 'notfound';
                        cms.abort = true;
                  } else {
                        // Rule 2: top-level folder (or root filename) must be allow-listed.
                        const isCmsCommon = cms.urlBasePath.toLowerCase() == 'cmscommon';
                        const folderSegments = isCmsCommon ? cms.urlPathList.slice(1) : cms.urlPathList.slice();
                        const topFolder = (folderSegments[0] || '').toLowerCase();

                        // Per-site StaticAllowFolders/StaticAllowFiles extend the shared defaults;
                        // StaticDenyFolders/StaticDenyFiles narrow them back (deny always wins).
                        // Not read for /cmscommon/* — those are shared platform files served
                        // identically to every site, so a per-site override wouldn't be meaningful.
                        const siteAllowFolders = isCmsCommon ? null : flexArrayToSet(cms.SITE.i('StaticAllowFolders'));
                        const siteDenyFolders = isCmsCommon ? null : flexArrayToSet(cms.SITE.i('StaticDenyFolders'));
                        const siteAllowFiles = isCmsCommon ? null : flexArrayToSet(cms.SITE.i('StaticAllowFiles'));
                        const siteDenyFiles = isCmsCommon ? null : flexArrayToSet(cms.SITE.i('StaticDenyFiles'));

                        let allowed;
                        if (topFolder) {
                              allowed = STATIC_ALLOW_FOLDERS.includes(topFolder) || (siteAllowFolders && siteAllowFolders.has(topFolder));
                              if (allowed && siteDenyFolders && siteDenyFolders.has(topFolder)) { allowed = false; }
                        } else {
                              const rootFile = (cms.urlFileName || '').toLowerCase();
                              allowed = STATIC_ALLOW_ROOT_FILES.includes(rootFile) || (siteAllowFiles && siteAllowFiles.has(rootFile));
                              if (allowed && siteDenyFiles && siteDenyFiles.has(rootFile)) { allowed = false; }
                        }
                        if (!allowed) {
                              err = 995; // ERR995
                              errMessage = "Blocked (not on static allow-list): " + cms.url.pathname + " [ERR" + err + "]";
                              if (debugMode > 0) {
                                    appendFileSync(debugHttpFile, "ERROR: " + errMessage + "\n");
                              }
                              cms.resultType = 'notfound';
                              cms.abort = true;
                        }
                  }
            }

            // /orig folder gatekeeper [#REQ-ORIG-01]
            // cms.url.pathname and cms.pathExt are already parsed above — no re-splitting needed.
            const _origPathNorm = cms.url.pathname.toLowerCase();
            if (!cms.abort && (_origPathNorm === '/orig' || _origPathNorm.startsWith('/orig/'))) {
                  const origMinViewLevel = cms.SITE.getNum('origMinViewLevel', 1);
                  if (cms.user.userLevel >= origMinViewLevel) {
                        // Authorized — resolve and serve the file directly [#REQ-ORIG-01-05,06]
                        const siteOrigBase = path.resolve('./websites/' + cms.siteId + '/orig');
                        let origRelPath = decodeURI(cms.url.pathname);
                        // Default to index.html when no specific file requested [#REQ-ORIG-01-08]
                        if (origRelPath === '/orig' || origRelPath === '/orig/') { origRelPath = '/orig/index.html'; }
                        const origFileFull = path.resolve('./websites/' + cms.siteId + origRelPath);
                        // Derive extension from the actual file path (origRelPath may have been defaulted to index.html)
                        const origExt = path.extname(origFileFull).slice(1).toLowerCase();
                        // Block path traversal outside the orig/ folder [#REQ-ORIG-01-09]
                        if (!origFileFull.startsWith(siteOrigBase + path.sep) && origFileFull !== siteOrigBase) {
                              cms.resultType = 'notfound';
                        } else if (origExt === 'html' || origExt === 'htm') {
                              // Serve HTML files through the html response handler so the browser renders them
                              if (existsSync(origFileFull)) {
                                    cms.Html = readFileSync(origFileFull, 'utf8');
                                    cms.resultType = 'html';
                              } else {
                                    cms.resultType = 'notfound';
                              }
                        } else {
                              cms.fileFullPath = existsSync(origFileFull) ? origFileFull : '';
                              cms.mimeType = cms.mime[origExt] || 'application/octet-stream';
                              cms.resultType = 'file';
                        }
                  } else {
                        // Not authorized — redirect to login, store return path as session cookie [#REQ-ORIG-01-07]
                        const loginPage = cms.SITE.getStr('LOGIN_PAGE', 'login');
                        if (!cms.newCookies) { cms.newCookies = {}; }
                        cms.newCookies.redirect_after_login = cms.url.pathname + (cms.url.search || '');
                        cms.redirect = '/' + loginPage;
                        cms.resultType = 'redirect';
                  }
            }

            // PROCESS REQUEST
            cms.commonEngine = websiteEngines.cmsCommon;
            cms.thisEngine = websiteEngines[cms.siteId];
            if (!cms.resultType) { cms.Html = "ERROR: nosite [ERR-14159]"; }

            try {
                  if (!cms.resultType) { // skip engine if /orig gatekeeper already handled the request
                  if (cms.thisEngine && typeof cms.thisEngine.CreateHtml == "function") {
                        debugLog += "thisEngine.CreateHtml(): " + cms.siteId + "\n";
                        cms.siteEngine = cms.siteId;
                        await cms.thisEngine.CreateHtml(cms);
                  } else {
                        if (cms.commonEngine && typeof cms.commonEngine.CreateHtml == "function") {
                              debugLog += "commonEngine.CreateHtml(): cmsCommon\n";
                              cms.siteEngine = "cmsCommon";
                              // We leave a reference to thisEngine in case it has Custom Tags
                              await cms.commonEngine.CreateHtml(cms);
                        }
                  }
                  } // end if (!cms.resultType)
            } catch (e) {
                  cms.Html = "SERVER ERROR [ERR-0001]: " + e + "<br>" + cms.Html;
                  cms.resultType = 'html';
            } finally {
                  if (cms.db) { await cms.db.Close(); } // close DB connection if needed
            }
      } // end if(cmsSiteID)

      let responseBuilt = false;
      if (cms.abort && !cms.resultType) { cms.resultType = 'abort'; }
      if (debugMode > 20) {
            appendFileSync(debugHttpFile, "resultType: [" + cms.resultType + "]\n");
      }
      if (cms.resultType == 'file') {
            if (!cms.fileFullPath) {
                  res.setHeader('Content-Type', 'text/plain');
                  res.statusCode = 404;
                  res.end('Not found');
                  responseBuilt = true;
            } else {
                  // A handler/engine that sets resultType='file' can also set cms.newCookies
                  // (e.g. a long-lived cookie via the { value, maxAge } form) in the same response
                  // [#REQ-COOKIE-01] — previously only the 'html'/'redirect' branches applied these.
                  const fileCookieHeaders = buildCookieHeaders(cms);
                  if (fileCookieHeaders.length) { res.setHeader('Set-Cookie', fileCookieHeaders); }
                  // JS/CSS tag replacement: opt-in only, via a leading [[{ ... }]] FlexJson header [#REQ-TAG-02]
                  // Files without that exact 3-byte prefix are streamed raw with zero overhead - this
                  // keeps third-party/minified files (which may coincidentally contain '[[') untouched.
                  const tagExts = ['js', 'css'];
                  let hasHeader = false;
                  if (tagExts.includes(cms.pathExt) && cms.commonEngine) {
                        try {
                              const fd = openSync(cms.fileFullPath, 'r');
                              const peekBuf = Buffer.alloc(3);
                              readSync(fd, peekBuf, 0, 3, 0);
                              closeSync(fd);
                              hasHeader = peekBuf.toString('utf8') === '[[{';
                        } catch { hasHeader = false; }
                  }
                  if (hasHeader) {
                        try {
                              const rawText = readFileSync(cms.fileFullPath, 'utf8');
                              let body = rawText; // malformed/unparsable header -> serve file untouched
                              const p2 = rawText.indexOf('}]]');
                              if (p2 >= 0) {
                                    const headJson = rawText.substring(2, p2 + 1); // keep outer '{' ... '}'
                                    const fileHeader = new FlexJson();
                                    fileHeader.DeserializeFlex(headJson);
                                    if (fileHeader.Status == 0 && fileHeader.jsonType == 'object') {
                                          body = rawText.slice(p2 + 3);
                                          cms.HEADER = fileHeader; // same role as pageHead for html pages [#REQ-TAG-02]
                                          if (fileHeader.getBool('ReplaceTags', false)) {
                                                // ReplaceTags() lives on cms itself (iesCommonLib), not on cms.commonEngine
                                                // (the site-engine object, cmsCommon/require/website_engine.js's webEngine
                                                // class, which has no such method) - this previously threw
                                                // "cms.commonEngine.ReplaceTags is not a function" on every single call,
                                                // meaning #REQ-TAG-02's whole JS/CSS tag-replacement opt-in never actually
                                                // worked for anyone who tried it. Found + fixed while wiring up
                                                // websites/barcrehab's nav JS, which needed [[pageid]] in a static .js file.
                                                body = await cms.ReplaceTags(body, cms.HEADER, '', cms.thisEngine, cms);
                                          }
                                    }
                              }
                              res.setHeader('Content-Type', cms.mimeType);
                              res.statusCode = 200;
                              res.end(body);
                        } catch {
                              res.statusCode = 500;
                              res.end('Server error');
                        }
                  } else {
                        var streamFile = createReadStream(cms.fileFullPath);
                        streamFile.on('open', function () {
                              res.setHeader('Content-Type', cms.mimeType);
                              streamFile.pipe(res);
                        });
                        streamFile.on('error', function () {
                              // FUTURE: may want to indicate or log other types of errors here?
                              res.setHeader('Content-Type', 'text/plain');
                              res.statusCode = 404;
                              res.end('Not found');
                        });
                  }
                  responseBuilt = true;
            }
      }
      if (cms.resultType == 'html') {

            let myHead = [];
            if (cms.newMimic) {
                  myHead.push(['Set-Cookie', 'mimic=' + cms.newMimic]);
            }
            if (cms.newToken) {
                  if (cms.newToken === '-') {
                        // Logout: clear the cookie immediately
                        myHead.push(['Set-Cookie', 'token=; Max-Age=0; Path=/; SameSite=Lax']);
                  } else {
                        // 7-day persistent cookie so closing the browser doesn't log the user out
                        const maxAge = cms.JWT_EXPIRES_IN || 604800;
                        myHead.push(['Set-Cookie', `token=${cms.newToken}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax`]);
                  }
            }
            for (const _ch of buildCookieHeaders(cms)) {
                  myHead.push(['Set-Cookie', _ch]);
            }
            myHead.push(['Content-Type', 'text/html']);

            if (cms.redirect) {
                  // iesCMS supports 2 types of redirects
                  // For this one just set cms.redirect = destination page or URL
                  // This one shows an HTML page (in case redirect fails), sets cookies, and then redirects.
                  // (see below for alternate redirect)
                  // cms.redirectStatusCode: optional, defaults to 302 (unchanged behavior for every
                  // existing caller) — set to 301 for a true permanent redirect [#REQ-LEGACY-ASHX-01].
                  myHead.push(['Location', cms.redirect]);
                  res.writeHead(cms.redirectStatusCode || 302, myHead);
            } else {

                  res.writeHead(200, myHead);
            }

            let DebbugerMessage =
                  'method=' + req.method + '\n'
                  + 'url Path=' + cms.url.pathname + '\n'
                  + 'url PathExtension=' + cms.pathExt + '\n'
                  + 'url Params=' + JSON.stringify(Object.fromEntries(cms.url.searchParams)) + '\n'
                  + 'host=' + cms.urlHost + '\n'
                  + 'protocol=' + req.headers.protocol + '\n'
                  + 'x-forwarded-host=' + req.headers['x-forwarded-host'] + '\n'
                  + 'x-forwarded-proto=' + req.headers['x-forwarded-proto'] + '\n'
                  + stringify(req.headers) + '\n'
                  + 'Header cookies=' + JSON.stringify(cms.cookies) + '\n'
                  //'query=' + q + '\n'
                  + 'host=' + cms.urlHost + '\n'
                  //+ 'path=' + p + '\n'
                  + 'search=' + s + '\n'
                  + 'vStatic=' + vStatic + '\n'
                  + 'vDynamic=' + vDynamic + '\n'
                  + 'siteID=' + cms.siteId + '\n'
                  + 'mimic=' + cms.mimic + '\n'
                  + 'newCookies=' + stringifyCookies(cms.newCookies) + '\n'
                  + 'Hello s53 World! [from node.js]\n'
                  + 'DIR List:' + JSON.stringify(siteList) + '\n'
                  + 'urlPathList:' + JSON.stringify(cms.urlPathList) + '\n'
                  + 'iesDomains:' + JSON.stringify(iesDomains) + '\n'
                  + 'urlBasePath:' + cms.urlBasePath + '\n'
                  + debugLog;

            if (debugMode > 0) {
                  appendFileSync(debugHttpFile, "err=" + err + ":" + errMessage + "\n" +
                        "============ DebbugerMessage =================\n" + DebbugerMessage + "\n");
            }
            if (err != 0) { cms.Html = "ERROR: " + errMessage; }
            res.end(cms.Html);
            responseBuilt = true;

      } // end if (cms.resultType=='html')
      if (cms.resultType == 'json') {

            let myHeadJ = [];
            myHeadJ.push(['Content-Type', 'application/json']);
            res.writeHead(200, myHeadJ);
            if (cms.ReturnJson) {
                  if (typeof cms.ReturnJson === 'object') {
                        if (cms.ReturnJson.constructor.name === 'FlexJson') {
                              res.end(cms.ReturnJson.Stringify());
                        } else {
                              res.end(JSON.stringify(cms.ReturnJson));
                        }
                  } else { res.end(JSON.stringify(cms.ReturnJson)); }
            } else { res.end(""); }
            responseBuilt = true;

      } // end if (cms.resultType=='json')
      if (cms.resultType == "redirect") {
            // indicate resultType='redirect' to override HTML content with brief redirect message
            cms.Html = "<HTML><BODY>Redirecting to <a href='" + cms.redirect + "'>" + cms.redirect + "</a>.<br><br>If page redirect does not occur within 60 seconds, click the redirect link.</a></BODY></HTML>"
            try {
                  // iesCMS supports 2 types of redirects
                  // For this complete redirect, set cms.redirect = destination page or URL AND set cms.resultType = 'redirect'
                  // This one does notshow an HTML page, does not set cookies, but only redirects.
                  // (see above for alternate redirect that displays an HTML page and sets cookies)
                  let myHead = [];
                  for (const _ch of buildCookieHeaders(cms)) {
                        myHead.push(['Set-Cookie', _ch]);
                  }
                  myHead.push(['Location', cms.redirect]);
                  // cms.redirectStatusCode: optional, defaults to 302 (unchanged behavior for every
                  // existing caller) — set to 301 for a true permanent redirect [#REQ-LEGACY-ASHX-01].
                  res.writeHead(cms.redirectStatusCode || 302, myHead);

            } catch (err) {
                  console.log(err.message);
            }
            res.end();
            responseBuilt = true;
      }
      if (cms.resultType == 'notfound') {
            res.setHeader('Content-Type', 'text/plain');
            res.statusCode = 404;
            res.end('Not found');
            responseBuilt = true;
      }

      if (debugMode > 0) {
            appendFileSync(debugHttpFile, "httpServer processing complete: " + timestamp() + "\n");
      }

      if (!responseBuilt) { res.end(); } // if all else fails, end the response

}).listen(serverPort, '0.0.0.0');

console.log(`iesCMS server listening on port ${serverPort}`);
if (debugMode > 0) {
      appendFileSync(debugFile, "app.js Setup complete.\n");
      appendFileSync(debugFile,`iesCMS server listening on port ${serverPort}\n`);
}