# Google and Turnstile setup (owner steps)

Jellytime v2 uses **one Google OAuth web client** for two things:

1. **Sign in with Google**, handled by GoTrue (Supabase Auth) in the `supabase-jelly` stack. Scopes `openid email profile`.
   Redirect URI: `https://jelly.neeorlab.dev/auth/v1/callback`.
2. **Connect Google Calendar & Tasks**, handled by the Jellytime server after sign-in (a separate, incremental
   consent). Scopes `https://www.googleapis.com/auth/calendar` and `https://www.googleapis.com/auth/tasks.readonly`
   (+ `openid email` to bind the Google account). Redirect URI: `https://jelly.neeorlab.dev/api/google/callback`.

The browser never talks to Google APIs. Tokens stay on the server (refresh tokens encrypted with `TOKEN_ENC_KEY`).

Time needed: about 20 minutes. You need the Google account that will own the project and a Cloudflare login for
the `neeorlab.dev` account.

---

## 1. Google Cloud project: make a new one

**Recommendation: create a new project called `Jellytime`; don't reuse the habitgame project.**

- The OAuth consent screen (app name, logo, homepage, privacy policy, authorized domains, scopes) belongs to the
  **project**, not to a client. HABIT//GAME's consent screen says HABIT//GAME and uses only basic scopes, which need no
  review. Jellytime asks for **sensitive** scopes (Calendar, Tasks). Putting them in the habitgame project would mean
  one consent screen for two apps and would send HABIT//GAME's branding through Google's sensitive-scope review.
- Verification, the Testing user list, quotas and the 100-refresh-tokens-per-account limit are all per project or
  per client. Separate projects keep the two apps from affecting each other.
- Deleting or rotating one app's credentials never breaks the other.

Steps:

1. Open https://console.cloud.google.com/projectcreate → Project name `Jellytime` → Create. Select it in the top bar.
2. **APIs & Services → Library**. Search for and **Enable** each of:
   - **Google Calendar API**
   - **Google Tasks API**

## 2. OAuth consent screen (Google Auth Platform)

Open https://console.cloud.google.com/auth/overview → **Get started**.

1. **App information**: App name `Jellytime`; User support email: your address.
2. **Audience**: **External**.
3. **Contact information**: your address. Agree to the Google API Services User Data Policy → **Create**.
4. **Branding** (left menu):
   - App logo: optional now. A logo triggers brand review, so add it when you go for verification.
   - Application home page: `https://jelly.neeorlab.dev`
   - Privacy policy: `https://jelly.neeorlab.dev/privacy`
   - Terms of service: `https://jelly.neeorlab.dev/terms`
   - **Authorized domains**: `neeorlab.dev`
   - Save.
5. **Data Access** → **Add or remove scopes**. Tick or paste these, then **Update** → **Save**:
   - `openid`
   - `.../auth/userinfo.email`
   - `.../auth/userinfo.profile`
   - `https://www.googleapis.com/auth/calendar` (sensitive: "See, edit, share, and permanently delete all the
     calendars you can access using Google Calendar")
   - `https://www.googleapis.com/auth/tasks.readonly` (sensitive: "View your tasks")

   The scopes here must match what the server requests. Before you apply for verification, consider switching
   `.../auth/calendar` to the narrower pair `.../auth/calendar.events` + `.../auth/calendar.calendarlist.readonly`
   (docs/GOOGLE-VERIFICATION.md, "Scope choice"). If the server switches, tick those instead.
6. **Audience** → Publishing status stays **Testing**. Under **Test users** → **Add users**: your own Google account
   (and anyone else who should try it; up to 100). Only listed accounts can sign in while the app is in Testing.

What Testing mode means for you:
- Google shows a "Google hasn't verified this app" screen. Click **Continue**. That's expected.
- Because the app asks for scopes beyond name/email/profile, **Google expires the refresh token after 7 days**
  (https://developers.google.com/identity/protocols/oauth2#expiration). Jellytime then marks the connection
  "needs reconnect" and shows a Reconnect button, and your calendar data stays put. Sign-in itself keeps working.
  Verification (docs/GOOGLE-VERIFICATION.md) removes the weekly reconnect.

## 3. OAuth client

**Clients** (left menu) → **Create client**:

- Application type: **Web application**. Name: `Jellytime web`.
- **Authorized JavaScript origins**:
  - `https://jelly.neeorlab.dev`
  - `http://localhost:5291` (local dev)
- **Authorized redirect URIs** (exact, no trailing slash):
  - `https://jelly.neeorlab.dev/auth/v1/callback` (Supabase sign-in; GoTrue's callback behind the app's proxy)
  - `https://jelly.neeorlab.dev/api/google/callback` (Calendar & Tasks connect, the Jellytime server)
  - optional for local dev against a local server: `http://localhost:5291/api/google/callback`
- **Create**. Copy the **Client ID** and the **Client secret** (shown once; you can add a new secret later).

## 4. Where each Google value goes

Both files are on the homelab, `chmod 600`, never in git. Edit them with any editor (for example `nano`).

| Value | File | Variable |
|---|---|---|
| Client ID | `~/docker-stacks/stacks/supabase-jelly/.env` | `GOOGLE_CLIENT_ID` |
| Client secret | `~/docker-stacks/stacks/supabase-jelly/.env` | `GOOGLE_SECRET` |
| Client ID | `~/docker-stacks/stacks/jelly/.env` (or `disabled/jelly/.env` before go-live) | `GOOGLE_CLIENT_ID` |
| Client secret | same app `.env` | `GOOGLE_CLIENT_SECRET` |

`GOOGLE_ENABLED=true` is already set in `supabase-jelly/.env`. Apply with:

```bash
cd ~/docker-stacks/stacks/supabase-jelly && docker compose up -d auth
```

The app picks up its `.env` on the next `docker compose up -d` (DEPLOY.md step 6).

Until the client ID is filled in, GoTrue answers `400 missing OAuth client ID` to a Google sign-in attempt.
That is harmless: nothing is public until the app is deployed, and Turnstile gates `/authorize` anyway.

## 5. Cloudflare Turnstile widget

1. Cloudflare dashboard (the account that holds `neeorlab.dev`) → **Turnstile** → **Add widget**.
2. Widget name `Jellytime`. **Hostnames**: `jelly.neeorlab.dev`. Leave localhost out: for local dev use Cloudflare's
   test keys (site key `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`, always pass).
3. Widget mode: **Managed**. Pre-clearance: **No**. → **Create**.
4. Copy the two keys:

| Value | File | Variable |
|---|---|---|
| Site key (public) | app `.env` | `VITE_TURNSTILE_SITE_KEY` (a **build** arg: rebuild the image after changing it) |
| Secret key | app `.env` | `TURNSTILE_SECRET` |

GoTrue's own captcha stays **off** (`GOTRUE_SECURITY_CAPTCHA_ENABLED=false`): the Jellytime server checks the
Turnstile token (`POST /api/turnstile`) and only then lets `/auth/v1/authorize` through.

## 6. Checks after filling everything in

- `https://jelly.neeorlab.dev/` shows the sign-in page with the Turnstile widget (no "not configured" note).
- Sign in → Google account chooser shows **Jellytime** and only name/email/profile.
- Settings → Connect Google Calendar & Tasks → a second consent screen lists Calendar and Tasks (read-only).
- Your calendars appear in the picker, and your Google Tasks lists appear in the tray picker.

If Google says `redirect_uri_mismatch`, compare the URI it shows against section 3, character by character
(https, no trailing slash, `/auth/v1/callback` vs `/api/google/callback`).
