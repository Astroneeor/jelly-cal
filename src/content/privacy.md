# Privacy policy

**Last updated: 1 December 2026**

Jellytime is a calendar and flexible-task planner at **https://jelly.neeorlab.dev**. It is a personal project run by
Neeor ("we", "us") as part of neeorlab.dev, on a server we operate ourselves. This policy explains what
Jellytime collects, why, where it is kept, and how you can delete it. Questions: **support@neeorlab.dev**.

## The short version

- You sign in with Google. With your separate permission, Jellytime reads and edits your Google Calendar and
  reads your Google Tasks so it can show and plan them.
- We use your data only to run the features you see in Jellytime. We don't sell it, show ads, share it for
  advertising, or use it to train AI models.
- Your Google access is stored encrypted on our server and never sent to your browser.
- You can disconnect Google or delete your account at any time in Settings, and the data goes with it.

## What we collect and why

### 1. Your Google account basics (when you sign in)

When you choose **Sign in with Google**, Google tells us your Google account ID, email address, name and profile
picture address (scopes `openid`, `email`, `profile`). We use them to create your Jellytime account, keep you signed
in, and show your name and picture in the app.

### 2. Google Calendar (only after you click "Connect Google Calendar & Tasks")

With your permission (Google Calendar access), Jellytime:

- reads the **list of your calendars** (names, colours, whether you can edit them, whether they are hidden in Google
  Calendar), so you can choose which ones Jellytime shows;
- reads the **events** in the calendars you select, for a window of about 2 months back to 13 months ahead: title,
  start and end time, time zone, location, description, status, repeat information and the link to the event in
  Google Calendar;
- **creates, changes and deletes events** when you do that in Jellytime (for example dragging an event, or pinning a
  flexible task, which creates a real event). We only change your calendar when you ask Jellytime to;
- asks Google to notify us when your selected calendars change, so changes you make elsewhere show up quickly.

We keep a copy of the events in your selected calendars on our server so Jellytime can show them quickly, keep
devices in step, and point out when an event was changed somewhere else before overwriting it.

### 3. Google Tasks (read-only, same permission step)

Jellytime reads your **task lists** and the **tasks** in the lists you select: title, notes, due date, whether it's
completed, and its position. It shows them as flexible "jelly" blocks you can give a duration and place on a day.
Jellytime **never writes to Google Tasks**. Durations, placements and "done in Jellytime" marks are stored only in
Jellytime.

### 4. What you create in Jellytime

Your settings (theme, week start, time zones, work hours and so on), the jelly details you add to tasks, and tasks
you create in Jellytime itself.

### 5. Google access tokens

When you connect Google, Google gives our server a **refresh token** that lets Jellytime keep working without
asking you every time. We store it **encrypted (AES-256-GCM)** in our database and record which permissions you
granted. Short-lived access tokens exist only in the server's memory. Tokens are never sent to your browser and never
written to logs.

### 6. Technical data

- **IP address and request details**, used to deliver the site, limit abuse (rate limits) and keep the service
  secure. Our server logs record requests and errors, but not your event or task contents or any tokens. Logs are
  rotated automatically and kept only for a limited time.
- **In your browser**, Jellytime stores your Jellytime sign-in session and a copy of the calendar range you last
  loaded, so you can still look at it offline. Signing out removes them from that browser.

We don't use advertising or analytics trackers.

## Cloudflare and Turnstile

Jellytime is delivered through **Cloudflare**, which carries the traffic between your browser and our server.
Before the Google sign-in starts, we use **Cloudflare Turnstile** to check that you're a person and not a bot.
Turnstile may process your IP address and information about your browser and device to do that. Cloudflare handles
this data under its own policies: https://www.cloudflare.com/privacypolicy/ and
https://www.cloudflare.com/turnstile-privacy-policy/. We receive only a pass/fail result.

## How we use Google user data (Limited Use)

Jellytime's use and transfer to any other app of information received from Google APIs will adhere to the
[Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including
the Limited Use requirements.

The use of information received from Google Workspace APIs will adhere to the
[Google User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited
Use requirements.

In practice this means:

- We use Google user data **only to provide and improve the features you see in Jellytime**: showing, editing and
  syncing your calendar, and showing your tasks as plannable blocks.
- We **don't transfer** Google user data to anyone else, except as needed to provide those features (for example,
  sending your edits back to Google), to comply with the law, or to protect against abuse or security threats.
- We **don't sell** Google user data, and we **don't use it for advertising**, including personalised or
  interest-based ads or retargeting.
- We **don't use Google user data to develop, improve or train artificial-intelligence or machine-learning models**.
  Jellytime places flexible tasks with ordinary, deterministic code.
- **No person reads your Google data**, unless you ask us to (for example to fix a problem you report), it is
  needed for security (such as investigating abuse), or the law requires it.

## Where your data is stored and who can access it

Your data is stored in a PostgreSQL database on a server we operate at home in [country] (the "homelab"). It is not
stored with a cloud database provider. Each user's data is kept separate at the database level (row-level security),
so one account can't read another's. Traffic is encrypted in transit (HTTPS). Only the operator has administrative
access to the server.

We share data only with:

- **Google**, to perform the calendar and task actions you request;
- **Cloudflare**, which delivers the site and runs Turnstile, as described above;
- authorities, if the law requires it.

## How long we keep it

- **While your account exists**, we keep your account details, settings, Jellytime data, the copy of your selected
  calendars' events and tasks, and the encrypted Google token.
- **Deselecting a calendar or task list** stops syncing it, and its copied events or tasks are removed.
- **Disconnecting Google** (Settings) revokes Jellytime's access at Google and deletes the stored token and the copies
  of your calendar events and tasks. Your Jellytime account and settings remain until you delete the account.
- **Deleting your account** (Settings → Delete account) revokes Google access and permanently deletes your account
  and all data linked to it from our database straight away.
- **Backups**: the database is backed up nightly to a separate drive on the same premises, and backups are kept for
  14 days. Deleted data disappears from backups within 14 days.

You can also remove Jellytime's access from your Google account at any time at
https://myaccount.google.com/connections. Jellytime will then ask you to reconnect.

## Your choices and rights

You can see and change your data in Jellytime, disconnect Google, or delete your account yourself at any time. You can
also email **support@neeorlab.dev** to ask for a copy of your data, a correction, or deletion, or to ask any question about
this policy. Depending on where you live, you may have further rights under data-protection law, including the right
to complain to your local data-protection authority.

## Children

Jellytime is not meant for children under 13 (or the minimum age for consent to data processing in your country) and
we don't knowingly collect their data.

## Changes to this policy

If we change this policy, we'll update the date at the top. If a change affects how we use Google user data, we'll
tell you in the app before it takes effect, and ask for your consent again where needed.

## Contact

Neeor, neeorlab.dev, **support@neeorlab.dev**
