# Google OAuth verification: what it takes, and where Jellytime stands

Jellytime works today in **Testing** mode for up to 100 listed test users, with a weekly Google reconnect.
Verification is only needed to let anyone sign in without the "unverified app" screen and without the 7-day
refresh-token expiry. This page lists what Google asks for, how Jellytime meets each item, and what only the owner
can do. Checked against Google's pages on 2026-12-01; re-read them before submitting, because they change.

Sources:
- Sensitive scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- OAuth app verification requirements (homepage, privacy policy, domains, video): https://support.google.com/cloud/answer/13464321
- Google API Services User Data Policy (Limited Use): https://developers.google.com/terms/api-services-user-data-policy
- Google Workspace API user data and developer policy (Limited Use statement, AI/ML rule): https://developers.google.com/workspace/workspace-api-user-data-developer-policy
- Refresh token expiry in Testing, 100-token limit: https://developers.google.com/identity/protocols/oauth2#expiration
- Calendar API scopes: https://developers.google.com/workspace/calendar/api/auth

## What Google requires (summary)

1. **Brand verification first.** The consent-screen branding (name, logo, homepage, privacy policy, authorized domains)
   must be verified and published before data-access (scope) verification can be requested. Branding can't change
   while a review is running.
2. **Homepage** on a domain you have verified. It must be public, not just a login page, must describe what the app
   does, and must link the privacy policy, using the same URL as the consent screen.
3. **Privacy policy** on the same domain as the homepage, linked from the homepage and the consent screen. It must say
   how the app accesses, uses, stores and shares Google user data, and actual use must stay within what it says.
4. **Domain verification**: every authorized domain (`neeorlab.dev`) verified in Google Search Console by an Owner or
   Editor of the Cloud project.
5. **Narrowest scopes**, plus a written **justification per sensitive scope**, including why a narrower scope is not
   enough. Don't request scopes for features that don't exist yet.
6. **Demo video** (YouTube, Unlisted): the full flow, including how a user starts and grants consent. The consent
   screen must be in **English**, show the app name, and show the **OAuth client ID in the address bar**. The video
   must show each sensitive scope's feature in use.
7. **Limited Use compliance** (User Data Policy): use the data only for user-facing features; no transfers except
   the listed exceptions; no human reading without consent (except security, legal, or aggregated operations); no
   ads; no selling. The Workspace policy also forbids using the data to train generalized AI/ML models. An affirmative
   Limited Use statement must be in the app or on its website.
8. **Secure handling**: data protected in transit and at rest. The annual third-party security assessment (CASA)
   applies to **restricted** scopes (Gmail, Drive, …). Calendar and Tasks scopes are **sensitive**, not restricted,
   so no CASA is expected.
9. **Timeline**: sensitive-scope review takes up to about 10 days. After a compliant result you have 7 days to publish.

## Scope choice (decide before submitting)

| Scope Jellytime requests | Feature | Notes |
|---|---|---|
| `openid`, `email`, `profile` | Sign in, show name and avatar, bind the Google account | none (non-sensitive) |
| `https://www.googleapis.com/auth/calendar.events` | Create, edit, move, resize, delete events; recurring scopes; event push channels | chosen instead of full `calendar` |
| `https://www.googleapis.com/auth/calendar.calendarlist.readonly` | List all calendars incl. hidden ones (picker); calendar-list push channel | read-only |
| `https://www.googleapis.com/auth/tasks.readonly` | Read task lists and tasks as flexible jelly blocks | none (already read-only; no write-back by design) |

Decision (2026-12-01): **Jellytime requests `calendar.events` + `calendar.calendarlist.readonly`, not full `calendar`.** Between them they
cover what the server does: `calendarList.list`/`watch` (calendar picker, including hidden calendars) and
`events.list`/`instances`/`insert`/`patch`/`delete`/`watch` (two-way sync and push). Jellytime never creates,
shares or deletes calendars or changes ACLs, which is what full `calendar` adds. A reviewer is likely to ask why
full `calendar` is needed, and "we don't" is the honest answer. This is a server change (the scope list in
`/api/google/connect`) plus the consent screen's Data Access list; existing users reconnect once.

### Scope justifications (paste into the verification form; adjust if scopes change)

**calendar.events** (or `calendar` if kept): "Jellytime is a calendar app. Users view their Google Calendar events in
day/week/month views and create, edit, move, resize and delete events directly in Jellytime. Changes are written to
Google Calendar immediately and changes made elsewhere appear in Jellytime within seconds through push
notifications (events.watch). Users can also 'pin' a flexible task, which creates a real Google Calendar event.
Read-only access is not enough because editing events is the core feature. calendar.events.owned is not enough
because users edit events on calendars shared with them where they have writer access. calendar.app.created is not
enough because users manage their existing calendars, not a Jellytime-created one."

**calendar.calendarlist.readonly**: "Users choose which of their calendars Jellytime shows and syncs, including
calendars hidden in Google Calendar's own list. Jellytime reads the calendar list (calendarList.list) and watches it
for changes (calendarList.watch). It never modifies the list."

**tasks.readonly**: "Jellytime shows the user's existing Google Tasks as flexible 'jelly' time blocks: dated tasks
settle on their date, and undated ones wait in a tray until the user drops them onto a day. Only reading is needed:
Jellytime never writes to Google Tasks, and marking a task done in Jellytime stays in Jellytime. This is the narrowest
Tasks scope."

## Demo video script (about 4 minutes, English UI, 1080p screen recording)

1. **Homepage** (0:00): open `https://jelly.neeorlab.dev` logged out. Scroll the homepage description; click the
   **Privacy** and **Terms** links in the footer to show they're on the same domain.
2. **Sign-in** (0:30): click **Sign in with Google**, pass Turnstile, show the Google account chooser. **Pause on the
   address bar** and zoom so the `client_id=…apps.googleusercontent.com` parameter is readable. Consent shows
   "Jellytime" with name/email/profile only.
3. **Connect Calendar & Tasks** (1:00): Settings → **Connect Google Calendar & Tasks**. Again zoom into the address
   bar to show the same client ID. Hold on the consent screen so each requested scope line is readable. Grant.
4. **calendarlist** (1:40): open the calendar picker. Show that it lists all calendars, including one hidden in Google
   Calendar; toggle one on and off.
5. **events, read** (2:00): week view with real events from Google.
6. **events, write** (2:15): create an event in Jellytime, then show it in Google Calendar in a second tab. Drag it to
   another time in Jellytime and show Google update. Edit an event in Google Calendar and show Jellytime update within
   seconds (push). Delete one recurring instance with "this event only".
7. **tasks.readonly** (3:00): open the jelly tray, which shows Google Tasks lists. Set a duration on an undated task
   and drop it on a day. Show in Google Tasks that nothing changed there (read-only).
8. **Data control** (3:30): Settings → **Disconnect Google** (token revoked), then **Delete account**, and show
   the confirmation. Optionally show myaccount.google.com → Third-party connections with Jellytime gone.

## Checklist

| Item | Status | Who |
|---|---|---|
| Public homepage describing the app at `https://jelly.neeorlab.dev/` | built by the web lane (spec: public homepage for logged-out visitors) | done in code; verify live |
| `/privacy` with Google data use and the Limited Use statement (`src/content/privacy.md`) | **done** (Neeor, support@neeorlab.dev; `[country]` still open) | owner fills countrys |
| `/terms` (`src/content/terms.md`) | **done** (same placeholders) | owner fills placeholders |
| Footer links Privacy and Terms on every public page | web lane | verify live |
| In-app account + data deletion (`DELETE /api/account`), Google disconnect + revoke | server + web lanes (spec) | verify live |
| Tokens encrypted at rest (AES-256-GCM, `TOKEN_ENC_KEY`), none in browser or logs | server lane (spec) | done in code |
| HTTPS everywhere, strict CSP with no Google hosts in the browser (`deploy/SECURITY-HEADERS.md`) | **done** (spec) | — |
| Scope decision: `calendar.events` + `calendar.calendarlist.readonly` | **done** | implemented in the server's `SCOPES` |
| Google Cloud project `Jellytime`, APIs enabled, consent screen, client (docs/GOOGLE-SETUP.md) | open | **owner** |
| Support email and developer contact on the consent screen; real contact email in privacy/terms | open | **owner** |
| App logo (120×120 PNG) for branding | open | **owner** (the web lane's mascot works) |
| Verify `neeorlab.dev` in Google Search Console (DNS TXT record in Cloudflare) | open | **owner** |
| Brand verification (Branding page → submit) | open | **owner** |
| Record and upload the demo video (Unlisted) | open | **owner** (script above) |
| Submit Data Access verification with the justifications above | open | **owner** |
| Answer Google's review emails (usually within days) | open | **owner** |
| After approval: Audience → **Publish app** (In production) | open | **owner** |

### Interim option (no verification)

The 7-day refresh-token expiry is tied to the **Testing** publishing status. Publishing the app to "In production"
without verification removes the weekly reconnect, but every user then sees the "Google hasn't verified this app"
warning and the project is capped at 100 users. For an owner-only app that is a reasonable middle step. Re-check the
current rule on the expiration page above before relying on it.

## Limited Use statement (as published in `/privacy`)

> Jellytime's use and transfer to any other app of information received from Google APIs will adhere to the
> [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
> including the Limited Use requirements.

The privacy policy also carries the Workspace wording ("The use of information received from Google Workspace APIs
will adhere to the Google User Data Policy, including the Limited Use requirements") and states that Google user data
is never used to develop, improve or train AI/ML models.
