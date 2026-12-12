# Dewey

A Discord bot and web app for managing a book club rotation. Randomizes who picks the book each month, tracks book picks with Goodreads integration, and sends mid-month reminders.

Repository agent guidance lives in `AGENTS.md`; `CLAUDE.md` is a compatibility
pointer for tools that look for that filename.

## Features

- **Rolling schedule** across years with assignments and reminders from January through November. History can include a past December pick.
- **Randomization** that fills empty slots without overwriting existing assignments
- **Pin and assign** members to specific year+month slots
- **Book tracking** — members set their pick with a Goodreads URL, title is scraped automatically
- **Durable mid-month reminders** — queues reminders in SQLite, delivers them to the configured channel on the 15th, catches up after downtime, retries transient failures, and alerts the admin after the third failed attempt
- **Book source links** in `/next` — shows Goodreads plus Amazon, Audible, Libby, and Hoopla links for picked books
- **Member website** for viewing past picks, seeing the schedule, and setting your pick with Goodreads search or a pasted link
- **Meeting coordination** — plan dates and restaurants, vote and RSVP in Discord, and subscribe to the club calendar.
- **Slash commands** for managing the schedule

### Commands

| Command | Description | Admin |
|---|---|---|
| `/help` | Show available commands (only visible to you) | |
| `/schedule` | Show current and upcoming rotation | |
| `/current` | Show who is picking this month (with book and source links if picked) | |
| `/next` | Show who picks next month (with book and source links if picked) | |
| `/history` | Show past months and book picks | |
| `/pick <url>` | Set your book pick (Goodreads URL) | |
| `/pick <url> <month> <year>` | Set a book pick for a specific slot | Yes |
| `/randomize` | Fill empty upcoming slots with randomized assignments | Yes |
| `/randomize <month> <year>` | Same, but starting from a specific month | Yes |
| `/assign @user <month> <year>` | Assign a member to a specific month | Yes |
| `/pin @user <month> <year>` | Pin a member to a month (protected from randomize) | Yes |
| `/unpin @user` | Remove a pin | Yes |
| `/exclude @user <month>` | Exclude a member from a calendar month | Yes |
| `/unexclude @user <month>` | Remove an exclusion | Yes |
| `/swap @user1 @user2` | Swap two members' months | Yes |
| `/addmember @user [name]` | Add a member to the book club | Yes |

### Assign vs Pin

- **`/assign`** places someone in a slot. If you later run `/randomize`, it treats that slot as filled and won't touch it.
- **`/pin`** does the same thing but marks the slot as protected. Use this when someone must have a specific month.

Both respect the rolling model — you specify a month *and* a year.

### Book Picks

When a member runs `/pick` with a Goodreads URL, the bot scrapes the book title from the page and stores both the URL and title. The title appears as a clickable link in `/schedule`, `/next`, and `/history`. If Goodreads blocks the direct request, Dewey uses a text-rendering fallback to recover the title. The title also enables the Amazon, Audible, Libby, and Hoopla source links. If both lookups fail, Dewey shows the URL.

Members can only set the pick for their own upcoming slot. Admins can specify a month and year to set it for any slot.

## Web app

The web app runs inside the Dewey bot process and uses the same SQLite schedule.
Dewey automatically follows your device’s light or dark appearance.
Sign in with Discord using an account registered in Dewey with `/addmember`.
Members can view the schedule and past books. Open a month from its schedule
row to pick a book and plan its meeting. For a current or upcoming month
assigned to you, **Change book** reopens the picker after a book has been saved.
A fresh month keeps **Plan the meeting** collapsed. You can open it immediately
or save the book first. Saving a book opens the planner and leaves it visible
on future visits. Saved meeting drafts also open automatically. With Discord
meetings enabled, a new web pick is announced in the configured meeting
channel with the same book embed as `/pick`.
A Goodreads title search shows matching books with cover thumbnails
when available. You can also paste a Goodreads book page URL and preview it
before saving. If Goodreads metadata is unavailable, you can still save the
link. Search uses Goodreads’ website autocomplete and may be unavailable if
Goodreads changes that endpoint.

The schedule and past picks show a small cover alongside each selected book.
Dewey stores Goodreads cover URLs in SQLite and loads the artwork from its
original host. Picks without available artwork display a placeholder.
The deploy workflow fills in missing covers from verified URLs for older picks and looks up the rest on Goodreads.
After a manual deployment or historical import, run `npm run backfill:covers`
from the Dewey directory to do the same. The command can be rerun without
changing any picks.

Dewey serves Cormorant Garamond for its wordmark, headings, and book titles.
The bundled Latin webfont uses the [SIL Open Font License](web/fonts/cormorant-garamond-OFL.txt).

The homepage preloads the versioned font and caches it for repeat visits.
On a slow first load, the browser can keep the fallback serif for that visit.

To enable it on the Raspberry Pi, add these to the existing Dewey `.env`:

```dotenv
WEB_PUBLIC_URL=https://dewey.wesbaker.com
DISCORD_CLIENT_SECRET=your_dewey_discord_oauth_client_secret
WEB_PORT=30002
```

Use the **Client Secret** from the Dewey application’s **OAuth2** page in the
Discord Developer Portal. Add this OAuth2 redirect to the same application:

```text
https://dewey.wesbaker.com/auth/discord/callback
```

The web listener binds to `127.0.0.1:30002`. The Raspberry Pi’s Cloudflare
Tunnel serves `dewey.wesbaker.com` by forwarding to `http://127.0.0.1:30002`.
After deployment, verify the listener with
`curl -fsS http://127.0.0.1:30002/healthz` and the public route with
`curl -fsS https://dewey.wesbaker.com/healthz`. Both should return `ok`.
If you add the environment settings after deployment, run
`pm2 restart dewey --update-env` from the Pi.

For local development, use `WEB_PUBLIC_URL=http://127.0.0.1:30002`,
register `http://127.0.0.1:30002/auth/discord/callback` with your development
Discord application, and use that application’s credentials with `npm run dev`.
Omit `WEB_PUBLIC_URL` to run in bot-only mode.

## Meeting coordination

Open a month’s meeting link from the schedule. The first upcoming reading
month is marked **Next up**. The assigned picker and
administrators can save a draft, confirm one restaurant and time, or open native
Discord polls for multiple options. Past restaurants filter as you type, and
all date options use the same meeting time, which defaults to 6:00 PM. After
you pick a date, each new option starts with a suggested date in the same month.
Meetings default to two hours and polls to three days with multiple votes allowed.
Use **Advanced options** to change those settings or select seven days.
When both polls are needed, Dewey posts the restaurant poll first and the date
poll second. Date options run from earliest to latest. The month page shows
vote counts and links to Discord to vote. The page refreshes active vote
counts and highlights each winning option as its poll finishes.
Under **Manage voting**, pickers can close polls early or cancel voting from
the same row. Each override row names the poll it changes. Cancel voting
before editing the options. Each poll closes on its Discord timer. Dewey syncs finalized tallies,
sends the picker a Discord DM for ties and empty polls, and announces the
confirmed meeting in the channel once both choices are settled.
If Discord returns closing times at least five minutes apart, Dewey restarts
the pair once when there is time. If the problem persists, the picker’s
manual choices settle the polls.

Once confirmed, Dewey posts the meeting date, time, and restaurant in Discord.
Members use **Attending** or **Not attending** on the announcement to RSVP. The picker uses
the Yes headcount on the month page to make any restaurant arrangements.
A change to the start date or time opens a fresh round of RSVPs, even
if the picker switches back before Discord updates. The Discord
update links directly to the RSVP buttons on the original announcement.
Once the meeting is confirmed, use **Change meeting** to reopen the planner. Dewey sends
planning reminders to the picker. The club calendar includes confirmed meetings
and links to their Discord announcements when available. Administrators can
record or update a single restaurant and date for a historical month in **Past picks**.
When the calendar feed is enabled, use the calendar icon next to **Upcoming
schedule** to open the subscription URL.

Within 24 hours of a confirmed meeting, Dewey posts once in the meeting
channel, mentions the current picker, and reports the current **Attending**
count. Cancelled and past meetings do not send this reminder.

Dewey records the first Discord send attempt in SQLite. On retry it checks
up to 500 recent messages for a previous delivery. If those messages do
not reach back far enough to rule out a duplicate, delivery stays pending.

The local meeting preview includes book picks for a confirmed upcoming meeting
and a past meeting, plus an open month for trying the planner.

To record the known December 3, 2026 meetup at 6:00 PM at Harry's Alehouse in
Fredericksburg, run `node --env-file-if-exists=.env dist/scripts/record-november-2026-meeting.js`
from the deployed checkout after building. It records the meeting under Alan's
November pick and skips the month if it already has a meeting.

### Meeting integration settings

- Set `MEETING_CHANNEL_ID` to the existing book club channel. Grant the bot
  **View Channel**, **Send Messages**, **Send Polls**, **Read Message History**,
  and **Embed Links** there. Ensure Discord can deliver DMs from the bot to
  the picker and admin.
- Set `MEETING_MEMBER_ROLE_ID` to mention a role when a meeting is confirmed,
  rescheduled, or cancelled. Discord must allow the bot to
  mention that role. The existing gateway receives RSVP button interactions.
- `MEETING_TIMEZONE` defaults to `America/New_York`. Optional
  `MEETING_RESTAURANT_AREA` defaults to Fredericksburg, Virginia. To enable
  suggestions, use a server-side `GOOGLE_PLACES_API_KEY` restricted to
  **Places API (New)**. Dewey limits upstream lookup to 100 requests per UTC
  day. Suggestions can show an attributed address preview, and Dewey can
  retain the selected Google Place ID for directions.
- Generate `MEETING_CALENDAR_TOKEN` with
  `node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))'`.
  With it configured, signed-in members can copy the club calendar URL from
  Dewey. Treat that URL as a shared club secret and keep it out of URL access
  logs at the reverse proxy. To revoke it, replace the token and restart Dewey.
  Subscribers then add the new URL. Individual downloads are available from
  each confirmed meeting page.
- Restart the Pi process with `pm2 restart dewey --update-env` after editing
  `.env`. Test with mock integrations or a separate development guild before
  enabling the real book club channel. Administrators can view Discord
  delivery failures on the affected meeting page.

### Test Discord locally

Use a development bot and a test Discord server so announcements and
reminders stay in the test environment. Set both `MEETING_CHANNEL_ID` and
`REMINDER_CHANNEL_ID` to the test channel. Set `WEB_PUBLIC_URL` to
`http://127.0.0.1:30002`, register its OAuth callback as described above, and
set the development application's `DISCORD_CLIENT_SECRET`. Keep the test
credentials in an environment file outside this checkout.

```sh
DEWEY_DATA_DIR="$(mktemp -d)" DOTENV_CONFIG_PATH=/path/to/dewey-test.env npm run dev
```

Use `/addmember` for the test accounts and `/assign` to give a picker an
upcoming month. In Dewey, save the book and a meeting draft, then open voting
with two dates more than three days out. Cast a vote in Discord and use
**Close early** in Dewey. Verify the winning date, the channel announcement,
and the RSVP counts. Reschedule once to check that Dewey updates the
original announcement and links to the updated RSVP buttons.

## Setup

### 1. Create a Discord Application

1. Go to [discord.com/developers/applications](https://discord.com/developers/applications)
2. Click **New Application**, name it "Dewey" (or whatever you like)
3. Go to **Bot** in the sidebar
4. Click **Reset Token** and copy it — you'll need this for `DISCORD_TOKEN`
5. Under **Privileged Gateway Intents**, no special intents are needed
6. Go to **General Information** and copy the **Application ID** — this is your `APPLICATION_ID`

### 2. Invite the Bot to Your Server

Go to **OAuth2 > URL Generator** in the developer portal:

- **Scopes**: `bot`, `applications.commands`
- **Bot Permissions**: `Send Messages`

Copy the generated URL and open it in your browser to invite the bot.

### 3. Get Your Server ID

In Discord, enable **Developer Mode** (User Settings > Advanced > Developer Mode). Then right-click your server name and **Copy Server ID**. This is your `SERVER_ID`.

### 4. Configure Environment

```bash
cp .env.example .env
```

Fill in the values:

```
DISCORD_TOKEN=your_bot_token
APPLICATION_ID=your_application_id
SERVER_ID=your_server_id
ADMIN_DISCORD_ID=your_discord_user_id
REMINDER_CHANNEL_ID=your_reminder_channel_id
REMINDER_HOUR=10
```

### 5. Add Members

You can add members via the `/addmember` slash command.

On first run with Node 22.13 or newer, Dewey imports `data/schedule.json` into
`data/dewey.sqlite` in one transaction. The JSON file is left unchanged as a
recovery backup; use Discord commands rather than editing it after migration.
If startup is interrupted before the transaction commits, the next startup
retries the import.
An existing populated SQLite database is kept authoritative even if it predates
the migration marker.
On a brand-new install with no JSON backup, Dewey creates an empty SQLite
schedule; add members with `/addmember` and populate the rotation with the
Discord commands.

`data/dewey.sqlite` (and its WAL/shared-memory files) and the retained
`data/schedule.json` backup are gitignored, so live data won't conflict with pulls.
Keep `data/dewey.sqlite`, `data/dewey.sqlite-wal`, and
`data/dewey.sqlite-shm` together when making a filesystem backup. The JSON
file is retained unchanged as the first-start migration backup; after the
migration, use Discord commands such as `/addmember` and `/assign` instead of
editing either live data file directly. Configure the reminder destination with
`REMINDER_CHANNEL_ID` in `.env`.

Get Discord user IDs by right-clicking a user > **Copy User ID** (requires Developer Mode).

The member count doesn't need to match any particular number. When you `/randomize`, the bot creates a window of N upcoming months (where N = member count), and fills any empty slots in that window.

### Reminder delivery and logs

Dewey creates a uniquely keyed reminder for each active month. The worker runs
when the client starts, every five minutes, and at the configured reminder time
on the 15th. If the process was down or Discord was unavailable, due work is
delivered on the next run rather than discarded. A late reminder identifies
both the month it was intended for and the date it was actually sent.

Failed sends remain queued and use backoff delays of 1, 5, 15, and 60 minutes,
then hourly retries. After the third failed attempt, Dewey queues a durable
admin direct alert with the same retry behavior while retaining the original
reminder for later retries. The `REMINDER_HOUR` setting controls the initial
monthly due time in the server's local timezone.

Scheduler diagnostics use `[scheduler]` log entries for worker starts,
notification claims, send attempts, successful Discord message IDs, failures,
and third-attempt admin alerts. Channel-fetch failures and failed alert sends
are logged explicitly as well.

### 6. Install and Run

```bash
npm install
npm start
```

The bot should come online and register its slash commands. Then in Discord:

```
/randomize
/schedule
```

## Development

```bash
npm run dev    # watches for changes and restarts
npm run preview:next   # prints the current /next reply payload from local schedule data
npm test       # runs the source test suite in src/
```

## Production (Raspberry Pi / PM2)

```bash
git clone <your-repo> ~/dewey && cd ~/dewey
npm ci
cp .env.example .env && nano .env

# Update the cwd path in ecosystem.config.cjs to match your Pi
npm run build
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup    # follow the printed sudo command
```

Set your Pi's timezone so reminders fire at the right local time:

```bash
sudo timedatectl set-timezone America/Chicago
```

### Automatic Deploys from GitHub

```bash
cd ~/actions-runner
# install a GitHub Actions self-hosted runner here and register it to the repo
```

Then make sure:

- the runner service is running on the Raspberry Pi
- the app repo lives at `/home/wesbaker/dewey` (or update the workflow and PM2 `cwd`)
- PM2 already manages the `dewey` process at least once

On every push to `main`, `.github/workflows/deploy.yml` will:

1. `git pull --ff-only origin main` in `/home/wesbaker/dewey`
2. If `package-lock.json` changed (or it's a manual dispatch): `pm2 stop` → `npm ci` → `npm run build` → `pm2 start`
3. Otherwise: `npm run build` → `pm2 restart dewey --update-env`

If the process does not exist yet, the workflow starts it with `ecosystem.config.cjs`.

### Manual Updating

```bash
cd ~/dewey
git pull --ff-only origin main
npm ci
npm run build
pm2 restart dewey --update-env
```

## How the Rotation Works

The schedule is rolling — it spans across years rather than resetting each January.

When you run `/randomize`:

1. It looks at the next N active months starting from next month (where N = member count), skipping December. You can optionally specify a start month and year.
2. Slots that are **pinned** or have a **book pick** are kept as-is. All other slots in the window are cleared and reshuffled.
3. Remaining members are shuffled into the open slots, respecting:
   - Calendar month exclusions (via `/exclude`)
   - **3-month spacing** — no member will be assigned within 3 active months of another pick (including picks outside the window, like the prior cycle)
4. If the constraints are unsatisfiable (too many exclusions + spacing), it tells you

Re-running `/randomize` produces a different result each time (unless constraints force only one valid arrangement).

Swapping two members clears their pin flags since they're no longer in their pinned slots.
