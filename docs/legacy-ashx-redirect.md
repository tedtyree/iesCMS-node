# Legacy .ashx/.aspx Permanent Redirect

> **This is a brief rationale doc, not the spec.** For the authoritative, current spec, see
> `PRD.md`'s "Legacy .ashx/.aspx Permanent Redirect" section (`#REQ-LEGACY-ASHX-01`).

## Why this exists

Sites migrated from the old .NET-era iesCMS (e.g. upvnews) served every page as a `.ashx` file
under a `/<oldSiteId>/` URL, like `upvnews.com/news/contact.ashx`. Years of Google indexing and
other sites' cached links point at URLs in that exact shape. Once migrated, those URLs just
404'd — real traffic and search ranking lost for no reason, since the equivalent page almost
always already exists on the new site under a plain name (`/contact`).

## Why it needed a core change, not a site-level one

The obvious first guess was the existing per-site static allow-list (`StaticAllowFolders` in
`site.jfx`) — it already lets a site widen which folders/files `app.js` will serve. But that
mechanism only ever streams a *real file that exists on disk*. A `.ashx` URL has no such file —
it was always server-rendered by the old .NET app, never a static asset — so allow-listing the
old folder name just trades one 404 for another. There was no way to make the old URL *redirect*
without new logic in `app.js` itself, upstream of that allow-list.

Along the way, we also found neither of iesCMS's two existing redirect mechanisms could issue
anything but a `302` — a real problem for an SEO-motivated permanent redirect. Fixed by adding
an optional `cms.redirectStatusCode` (defaults to `302`, so every existing caller is unaffected).

## Why it's opt-in, and shared with .aspx

Built as a single new gatekeeper in `app.js`, gated behind `LegacyAshxRedirect:true` in a site's
own `site.jfx` — every other site's behavior is untouched unless it deliberately turns this on.
`.aspx` was folded into the exact same flag/logic rather than adding a second one: the old
iesCMS's `.aspx` sites used the identical "one page per file" URL shape `.ashx` did, so the same
strip-prefix-and-extension rewrite applies unchanged. (It won't help a site that instead routed
many pages through one shared `.aspx?page=X` dispatcher — that needs an actual page-name lookup,
not a URL rewrite.)
