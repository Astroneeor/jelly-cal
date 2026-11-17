# Google Calendar setup

Jelly Calendar talks to Google straight from the browser: Google Identity Services (token model) plus the Calendar REST API v3, scope `https://www.googleapis.com/auth/calendar`. There is no server and no client secret. The only configuration is a public OAuth **client id**.

Without a client id the app is a complete local calendar and shows a "Connect Google Calendar" card explaining what is missing.

## 1. Create the OAuth client (Google Cloud Console)

1. Go to https://console.cloud.google.com, create (or pick) a project.
2. **APIs & Services > Library**: enable **Google Calendar API**.
3. **APIs & Services > OAuth consent screen** (Google Auth Platform > Branding/Audience):
   - User type **External**, publishing status **Testing**.
   - Add the scope `https://www.googleapis.com/auth/calendar` (a sensitive scope; fine while in Testing).
   - **Test users**: add the Google account(s) you will sign in with. Only listed accounts can sign in while the app is in Testing. Tokens/consent in Testing mode expire after 7 days, so expect to reconnect weekly.
4. **APIs & Services > Credentials > Create credentials > OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins** (exact origins, no path, no trailing slash):
     - `http://localhost:5183` (dev server) and/or `http://localhost:4183` (preview), and/or
     - `https://your-domain.example` for a deployed copy.
   - **Authorized redirect URIs**: leave empty (the token model uses a popup, not a redirect).
5. Copy the **Client ID** (`123456789-abc...apps.googleusercontent.com`). Do not create or use a client secret.

### Origin restriction (important for the LAN test container)

Google only accepts `https://` origins, or `http://localhost` (and `http://127.0.0.1`), as authorized JavaScript origins. A plain-HTTP LAN address such as `http://10.0.0.201:18103` is **rejected**, so Google sign-in cannot work from it. Options:

- Run locally and use `http://localhost:5183`: `VITE_GOOGLE_CLIENT_ID=<id> npm run dev`.
- Put the container behind an HTTPS hostname (a reverse proxy or tunnel with a real domain) and add that origin.
- Tunnel the LAN port to localhost on your own machine: `ssh -L 18103:127.0.0.1:18103 <host>`, then open `http://localhost:18103` and add that origin.

The app detects an insecure origin and says so on the Google card.

## 2. Give the build the client id

The id is read at build time from `VITE_GOOGLE_CLIENT_ID` (same mechanism as the Supabase values).

```bash
VITE_GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com npm run dev
# container
docker build --build-arg VITE_GOOGLE_CLIENT_ID=123456789-abc.apps.googleusercontent.com -t jelly-timeline:test .
```

`deploy/check-public-config.mjs` refuses a value that is not shaped like a client id. The Caddy CSP already allows `accounts.google.com` (script, style, frame, connect) and `www.googleapis.com`, and sends `Cross-Origin-Opener-Policy: same-origin-allow-popups` so the sign-in popup works.

## 3. What the app does with Google

- **Sign in** opens Google's consent popup. The access token (about 1 hour) lives in memory only. A "was connected" hint in localStorage lets the next page load try a silent reconnect; if that needs interaction you get a visible **Reconnect** button.
- Lists your calendars (colours, names, read-only ones marked) with show/hide toggles.
- Reads events for the visible range (recurring events are expanded by Google with `singleEvents=true`).
- Creating, editing, moving, resizing and deleting an event on a Google calendar calls Google (optimistic in the UI, rolled back with an error if Google refuses). Editing a recurring instance changes that occurrence only.
- Errors are visible: token expiry (Reconnect), offline (cached events stay, Retry), rate limits and 5xx (automatic backoff with Retry-After, then a Retry banner), permission errors, deleted-elsewhere events.

## Verification status

The Google code is tested against a mocked `fetch` and an in-memory fake API (unit tests and a Playwright run against a `VITE_GOOGLE_MOCK=1` build). It has **not** been run against live Google.
