# Per-Site Google SSO Mode — Plan (not yet built)

> **Status: planning only.** Nothing in this document has been implemented. This is a proposal
> for review before any code is written.

## Decisions confirmed with the user (2026-12-22)

- **The broker reuses the existing Google Cloud OAuth client** — the one already being used today,
  where each new site's domain gets added as an Authorized JavaScript origin. There is no new
  Google Cloud project. The only new one-time Google Console change is adding the broker's single
  redirect URI (`https://<RedirectDomain>/auth/google/callback`) to that **same** client's
  Authorized redirect URIs list, and retrieving its Client Secret (every Web-application OAuth
  client has one; it just hasn't been needed yet since the GIS button flow never uses it). This is
  the explicit point of this feature — reduce the ongoing per-site Google Console management
  burden, not add a second client to manage.
- **Consent-screen copy (app name, support email, privacy policy) drafting help is wanted, but
  explicitly deferred** — tracked as a follow-up TODO (see end of this doc), not a blocker for
  building the rest of this feature.
- **No lint/convention enforcement for a leftover `GOOGLE_CLIENT_ID` on a `parent`/`disabled` site**
  — leaving an unused value in `site.jfx` is acceptable; not worth the complexity of flagging it.
- **Pilot site for `parent` mode: palmaire.**

## Context / problem being solved

Google login today (`cmsCommon/pages/login.cfg` + `SessionLoginGoogle()` in `require/iesCommon.js`)
uses Google Identity Services' client-side "Sign in with Google" button. Google enforces an
"Authorized JavaScript origin" allow-list on that button, checked entirely in the browser before
any credential is produced — so **every site's own domain** must be individually registered in a
Google Cloud OAuth client's config before that site's users can use Google login at all. Each new
site is manual setup work in Google's console, done per real-world domain.

The platform already supports a per-site `GOOGLE_CLIENT_ID` override (`site.cfg`/`site.jfx`), so
different sites can already use different Google Cloud projects/clients — but every one of those
still needs its own domain pre-registered with Google. There is currently no way to avoid that
per-domain registration step, and no way for a site to simply turn Google login off (the login
page unconditionally renders the Google tab/button).

This plan adds a per-site **mode** that lets each site choose:

1. **`native`** — today's behavior, unchanged. The site's own domain must be registered with
   Google (directly, or via a Google Cloud project dedicated to that site).
2. **`parent`** — a new broker flow (see below) that satisfies Google's origin requirement using
   one shared, stable domain (e.g. `s6.wplot.net`) registered once, instead of every individual
   site domain. Covered in detail, with its real tradeoffs, in the feasibility analysis this plan
   follows up on (see "Prior analysis" below).
3. **`disabled`** — no Google login option at all. The login page must not render the Google
   tab/button for this site — not just leave it non-functional, actually omit it from the markup.

## Prior analysis

This plan follows a feasibility discussion (same working session) that concluded the "parent
domain" approach is architecturally sound and has real precedent (this is how Firebase
Authentication's `authDomain` works — one Firebase-hosted domain brokers Google sign-in for every
Firebase project, regardless of each app's real domain), but requires switching from the current
client-side GIS button flow to a server-driven **OAuth 2.0 Authorization Code flow** for any site
using `parent` mode. `native` mode keeps the current GIS flow entirely as-is.

## Goals

- A site operator (or whoever maintains that site's `site.jfx`) picks one of the three modes with
  a single config flag — no code changes needed per site.
- `native` is the default for any site with no flag set, or an explicit `native` value — **zero
  behavior change** for every site using Google login today.
- `disabled` fully removes the Google option from that site's login page UI, not just the backend
  acceptance of it.
- `parent` mode works for any number of sites sharing one broker domain, without each one needing
  its own Google Cloud registration.
- Mobile/native-app Google Sign-In (`#REQ-MOBILE-AUTH-01` in `PRD.md`) is unaffected by any of
  this — it's a different OAuth client type (validated by Android package name + signing key, not
  web origin) and keeps using its own per-site `GOOGLE_ANDROID_CLIENT_ID` exactly as today.

## Non-goals (not in scope for this plan)

- Building any of this yet — this is the plan only.
- Changing how password-based login works.
- A UI for *switching* a site's mode (it's a config file edit, like every other `site.jfx` flag).
- Retrofitting existing `native`-mode sites to `parent` mode automatically — an operator opts in
  per site.

## Config shape

### `site.jfx` / `site.cfg` (per site)

```javascript
// New key, optional. Default if absent: "native" (today's behavior).
,GoogleSSO: "native"   // "native" | "parent" | "disabled"
```

- `native` — current behavior. `GOOGLE_CLIENT_ID` (site-level or server-default fallback) and the
  GIS button flow apply exactly as today. Requires that site's own domain be registered with
  Google separately (outside this codebase, in Google Cloud Console) — unchanged operational
  requirement.
- `parent` — uses the shared broker flow (see Architecture below). Does **not** read this site's
  own `GOOGLE_CLIENT_ID` at all; uses the server-wide broker client ID/secret instead (see below).
  A site in this mode does not need its own Google Cloud registration of any kind.
- `disabled` — no Google option rendered or accepted for this site, full stop.

### `secrets/server.cfg` (server-wide — only needed if any site uses `parent` mode)

The broker reuses the **existing** server-wide `GOOGLE_CLIENT_ID` (already read today via
`cms.GOOGLE_CLIENT_ID = cms.SERVER.getStr("GOOGLE_CLIENT_ID")` in `app.js`, and already the
fallback `SessionLoginGoogle()` uses when a site doesn't set its own) — this directly answers
"can `GOOGLE_CLIENT_ID` be specified in `server.cfg` for server-domain login": yes, that mechanism
already exists and is exactly what `parent` mode builds on, no new client-id config needed. Only
two genuinely new values are needed:

```javascript
,GoogleBroker: {
    ClientSecret: "..."              // new credential type for this platform — never exposed client-side.
                                      // Retrieved from the EXISTING Google Cloud client (see "Decisions" above),
                                      // not a new project.
    ,RedirectDomain: "s6.wplot.net"   // must exactly match the one redirect URI registered with Google
}
```

The broker's `RedirectDomain` is deliberately a single, server-wide value (not per-site) — the
whole point is that only **one** domain + one registered redirect URI covers every `parent`-mode
site on this server.

## Architecture

### `native` mode — unchanged

No changes to `SessionLoginGoogle()`'s existing ID-token/`tokeninfo` verification path, no changes
to the GIS button markup in `login.cfg` for this mode, beyond making that markup conditional (see
"Login page behavior" below).

### `parent` mode — new broker flow

1. Site's login page (in `parent` mode) renders a "Login with Google" link/button that performs a
   normal top-level navigation (not the GIS JS button) to Google's OAuth authorize endpoint, with:
   - `redirect_uri = https://<GoogleBroker.RedirectDomain>/auth/google/callback` (the one
     registered URI, shared by every `parent`-mode site on this server)
   - `state` = a signed, short-lived token (HMAC with a server secret, or `jwt.sign`) encoding
     `{ siteId, returnPath, nonce, iat }` — **never** a raw site name or unsigned redirect target.
2. Google authenticates the user on its own domain. No per-site origin check applies here — only
   the registered `redirect_uri` matters to Google at this step.
3. Google redirects to `https://<RedirectDomain>/auth/google/callback?code=...&state=...`. A new,
   site-independent route in `app.js` (not resolved through the normal per-site routing, since the
   request's Host header is the broker domain, not any individual site's domain) handles this:
   - Verifies `state`'s signature and freshness (reject replay/expired/tampered).
   - Exchanges `code` for tokens server-to-server (`POST` to Google's token endpoint, using the
     existing server-wide `GOOGLE_CLIENT_ID` + the new `GoogleBroker.ClientSecret`) — this leg
     needs a Google OAuth client **library** capable of the Authorization Code exchange (e.g.
     `google-auth-library`'s `OAuth2Client`), since the current `https.get` call to `tokeninfo`
     only verifies an already-issued ID token, it doesn't perform a code exchange.
   - Extracts the verified email from the exchanged ID token.
   - Validates `state.siteId` against the server's actually-known site list (`listSites.js` /
     the same site-discovery `app.js` already does at startup) — reject anything not a real,
     currently-registered site. This is the open-redirect guard.
   - Mints a new, separate short-lived **handoff token** (opaque random value or signed JWT with a
     distinct `purpose` claim, a few-minutes expiry, single-use — stored server-side or encoded
     with enough claims to be self-verifying) tying the verified email to that `siteId`.
   - Redirects the browser to `https://<the real site's own domain>/auth/google/finish?handoff=...`.
4. A new per-site-reachable route/page (`auth/google/finish` — generic, lives in `cmsCommon`, not
   per-site code) on the **site's own domain** receives this, validates the handoff token
   server-side (checks signature/expiry/single-use, confirms the `siteId` claim matches the site
   actually being requested — defense in depth even though step 3 already checked this), looks up
   the matching CMS user by email in that site's own database (same `SELECT ... WHERE
   LOWER(userEmail)=...` pattern `SessionLoginGoogle()` already uses), and — only now — sets that
   site's own JWT cookie via `userSignedIn()`, exactly as every other login path does.

   This last hop is structurally required, not a design choice: a `Set-Cookie` from a response
   whose Host is the broker domain can never be scoped to a different registrable domain. Even
   though every site and the broker route live in the same Node process, the browser's own
   cookie-domain rules force this extra redirect.

### `disabled` mode

No backend changes beyond `SessionLoginGoogle()` (or the `parent`-mode finish handler) refusing to
process a Google credential/handoff for a site configured this way, as defense in depth — the real
fix is in the login page markup (see below).

## Login page behavior (`cmsCommon/pages/login.cfg`)

Currently the Google tab (`<button onclick="iesLoginTab('google',this)">Google</button>` and its
panel) renders unconditionally. This needs to become conditional on the site's `GoogleSSO` value:

- `disabled`: omit the Google tab button and its panel entirely from the rendered HTML — not
  hidden via CSS, not present-but-disabled. A page that never had the option shown is the goal,
  not one that silently 404s when clicked.
- `native`: render exactly as today (GIS button, `data-client_id="[[google_client_id]]"`).
- `parent`: render a plain link/button to the broker authorize URL instead of the GIS
  button/`g_id_onload` block — this is a real top-level navigation, not a JS-rendered widget.

This requires the page (or a new `[[tag]]`, e.g. `[[google_sso_mode]]`, alongside the existing
`[[google_client_id]]` `AdminTags()` case in `require/iesCommon.js`) to expose `GoogleSSO` from
`cms.SITE` so `login.cfg` can branch on it. If only one of the three states needs to suppress
markup rather than swap it, a `[[ifNotField:...]]`-style conditional block (already used elsewhere
in this codebase, e.g. `layout_admin.cfg`'s `[[ifNotUserLevel:1: ...]]`) may already cover the
`disabled` case without inventing a new tag mechanism — worth checking during implementation
before adding a new one.

## Known risks / operational considerations

- **Google abuse/Trust & Safety flagging.** One shared OAuth client (`parent` mode) used across
  many unrelated-looking business domains is a pattern Google's automated abuse detection does
  watch for, since it superficially resembles a phishing kit (user lands on domain A, authenticates
  via a different, unrelated-branded domain B, gets redirected back). This isn't a hard blocker,
  but it means the broker's OAuth consent screen needs to be configured carefully: a clear,
  honest app name (something like "iesCMS Hosting — Shared Login", not an individual client's
  brand), a real support email, and — importantly — **a published, accurate privacy policy** that
  discloses this is a shared authentication broker serving multiple distinct websites. Google's
  OAuth app verification process (required once the app requests more than "basic" scopes, or at
  scale) explicitly reviews the privacy policy against what the app actually does; a mismatch here
  is a verification-rejection risk, not just a cosmetic one. **TODO (deferred, tracked, not
  blocking the rest of this feature):** draft this app name/support-email/privacy-policy language
  with the user before `parent` mode goes live anywhere — explicitly wanted, explicitly not done
  yet so it doesn't slow down the rest of the build.
- **Who the consent screen and privacy policy actually are, concretely** (clarified with the user
  2026-12-22, worth keeping precise since it's easy to misread):
  - The consent screen's app name/logo/links are a property of the **OAuth Client ID / Google
    Cloud project** — not of the domain the browser happened to be on when the flow started, and
    not something passed per-request. Google deliberately does not let an app swap in a different
    display name per login; that would be trivial to abuse for the exact phishing pattern this
    whole risk section is about. So every `parent`-mode site's users see the literal same consent
    identity, always — this is structural, not a gap to configure away.
  - **The privacy policy is a normal webpage you (the broker operator — e.g. "Website Parking
    Lot," not any individual client site) write and host on a domain you control** (e.g.
    `https://wplot.net/privacy-policy`), then paste that URL into the same OAuth consent screen
    settings. That domain needs to be on the consent screen's "Authorized domains" list (a
    separate list from "Authorized JavaScript origins"/"Authorized redirect URIs"). There is
    **one** such page for the whole broker — not one per client site — since there's only one
    OAuth client underneath all of them.
  - **Audience, in order:** (1) Google's own app-verification review (automated and/or human) —
    the primary gate; it checks the policy's text actually matches what the app does with the
    data, and a mismatch is a verification-rejection risk. (2) Any end user who clicks the
    visible "Privacy Policy" link Google itself renders on the consent screen — rare in practice,
    but it's a real disclosure Google can point back to if a user ever complains.
  - **What it needs to say**: it describes *your* role as the broker operator, not the client
    site — e.g. "Website Parking Lot operates a shared Google sign-in service used by the various
    client websites we host. When you sign in with Google on one of these sites, this service
    verifies your Google account (email) on that site's behalf. We don't [store/sell/share] that
    beyond authenticating you." Never written as if Palm Aire United (or any other client site)
    is the one asking — Google has no notion that site is involved at all; that mapping exists
    only in this platform's own `state` parameter, invisible to Google.
- **Consent screen branding mismatch — structural, not a config gap.** Every `parent`-mode site's
  users see the **same** app identity on Google's consent screen, never that site's own
  name/branding (see previous bullet — this is inherent to sharing one OAuth client, not
  something more careful setup can fix). For a white-labeled client site this may look
  unprofessional or be confusing ("why does signing into `upvnews.com` show me a prompt from
  `s6.wplot.net`?"). **A client site that cares about its own brand on the consent screen must
  use `native` mode instead — full stop; there is no way to get per-site branding out of `parent`
  mode.**
- **`state`/handoff token integrity is the whole security boundary** for `parent` mode. Both must
  be signed/verified server-side and validated against the real, current site list — an attacker
  controlling either value could otherwise authenticate on Google and get redirected into logging
  in as themselves on a site they shouldn't be associated with, or (if handled sloppily) an
  open-redirect primitive. This needs careful implementation, not a quick signature check.
- **New sensitive credential.** `GoogleBroker.ClientSecret` is a new category of secret for this
  codebase (every current Google integration here is ID-token-only, no client secret) — needs the
  same handling rigor as other `secrets/server.cfg` values (never logged, never sent client-side).
- **Mobile apps are unaffected** (see Goals) — this plan only touches the browser login page flow.

## Backward compatibility / rollout

- Absent `GoogleSSO` key ⇒ treated as `native`. No existing site's behavior changes just from this
  feature landing in the codebase.
- `parent` mode is opt-in per site, and the broker infrastructure (new route, new secrets block)
  only needs to exist/be configured at all once at least one site opts in — sites that never use
  `parent` are unaffected even after the feature is built.
- Suggested rollout order once building begins: (1) add the config flag + login-page conditional
  rendering + `disabled` mode first (smallest, lowest-risk, immediately useful on its own), (2)
  add the broker's redirect URI + retrieve the Client Secret on the existing Google Cloud OAuth
  client (one-time Google Console change, no new project), (3) build the `parent`-mode broker flow
  and secrets plumbing, (4) pilot against **palmaire** before offering `parent` mode more broadly.

## Testing / verification plan (for whenever this is built)

- `disabled`: confirm the rendered login page HTML contains no Google tab/button/script tags at
  all for that site, and that a crafted request directly to the Google-credential-handling
  endpoint for that site is rejected server-side too (defense in depth).
- `native`: regression-test against an existing site already using it today — must be bit-for-bit
  unaffected.
- `parent`: exercise the full redirect chain end-to-end (site → Google → broker callback → site
  finish → cookie set) against the existing Google Cloud OAuth client, once its redirect URI and
  secret are set up per "Decisions" above; specifically test that a tampered/expired/replayed
  `state` or handoff token is rejected, and that a `state` naming a `siteId` not in the server's
  real site list is rejected.

## Outstanding TODO (tracked, not blocking)

- Draft the broker OAuth consent screen's app name, support email, and privacy-policy language
  with the user — wanted, deferred by explicit request so it doesn't slow down building the rest
  of this feature. Must happen before `parent` mode is enabled for any real (non-test) site.
