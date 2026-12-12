# Worklog

## 2026-12-12

- Refreshed RSVP buttons after a date changes back, preserved picker decisions after delayed polls, and kept rescheduling notices pending across concurrent edits.
- Recorded first send times for Discord retries and saved announcement links together with their calendar revisions so restarts preserve feed updates.
- Skipped idle historical meetings after pending Discord work and stopped rewriting unchanged meetings during poll recovery. Added offline regression tests using temporary SQLite databases.

## 2026-12-09

- Limited historical meeting forms to one restaurant and date, and linked the schedule heading to the club calendar when a subscription URL is available.

- Updated the Discord and test-tool dependency trees for all five open Dependabot PRs and newer security alerts. Restricted Vitest to source tests so local builds cannot introduce duplicate test runs.

- Added a day-before Discord reminder that mentions the current picker and reports the attending RSVP count.

- Switched Discord meeting notices to plain local date and time, removed the maps URL, and clarified the RSVP button labels.

- Used the same tally layout and Discord action styling for poll results and RSVPs.

- Linked Discord meeting updates directly to the RSVP buttons, removed visible retry markers from meeting announcements, and collapsed the planner after confirmation.

- Fetched final Discord tallies promptly after closing early, refreshed active poll results on the month page, and highlighted winners using the schedule’s Next up treatment.

- Sorted date and combined poll options chronologically, preserving vote and override mappings for existing polls.

- Matched the red outline styles for cancelling a meeting and cancelling voting.

- Named the poll in every override label, including meetings with a single poll.

- Grouped early closure and cancellation on one row, with a separate override row per poll.

- Reformatted live vote counts and moved picker actions into Manage voting. Members vote in Discord, and decisions that need the picker stay visible on the month page.

- Defaulted meetings to 6:00 PM and suggested dates in the selected month. Simplified Discord poll posts and replaced the planner form with live poll controls while voting is active.

- Removed native Discord scheduled events. Confirmed meetings still appear in Discord with RSVP buttons and in Dewey’s calendar feed, which now links to the announcement when available.

- Announced changed web book picks in Discord, kept the planner open after saving a book, and posted restaurant polls before date polls.
- Aligned the schedule columns when Next up is highlighted and documented a live Discord test with a development server.
- Kept Save pick visible before book selection and aligned both month-page action rows.
- Made meeting planning expandable for a fresh month so pickers can save a book separately or plan both at once.
- Hid the redundant Not scheduled status where the month page shows the planning form.
- Moved book picking from the standalone home panel to the assigned month page and added a Change book link for saved picks.
- Marked the first upcoming assignment as Next up, removed the separate Next meeting section, and aligned attendance with the venue.
- Added a confirmed upcoming meeting and book picks for the local preview and web tests. Separated book picks from meeting details in schedule rows and limited the breadcrumb underline to its text.
- Restored main navigation on meeting pages, added a back arrow to the schedule breadcrumb, and tightened restaurant autocomplete filtering.
- Switched the planner to one shared meeting time for all date options.

## 2026-12-08

- Simplified the planner to separate restaurant and date lists, inline past-restaurant autocomplete, and advanced voting and duration settings. Removed the standalone historical form from the schedule.
- Deferred reservation tracking and kept the affirmative RSVP count available to the picker.
- Prepared a single historical import for Alan's November pick, which met December 3 at 6:00 PM at Harry's Alehouse in Fredericksburg.
- Implemented meeting planning, native Discord voting and events, editable RSVP responses, reservation tracking, picker reminders, and a revocable calendar feed.
- Extended the existing schedule and dark-mode styles with monthly meeting details and administrator backfill.

- Documented the meeting-planning implementation sequence, including SQLite and Discord integration, calendar exports, and Google Places data handling.

## 2026-12-02

- Added a Discord-authenticated website for upcoming assignments, past picks, and setting a book for your current or future assignments.
- Added Goodreads title search with cover previews and a pasted-link fallback.
- Made web and Discord picks update the same SQLite assignment and reject writes when its picker changes during lookup.
- Documented Discord OAuth and Raspberry Pi deployment for `dewey.wesbaker.com`.
- Switched the website’s wordmark, headings, and book titles to a self-hosted Cormorant Garamond webfont.
- Preloaded and cached the heading font, with a fallback for slow first loads that avoids a late font swap.
- Added responsive cover thumbnails and a deployment step that looks up missing Goodreads cover URLs for older picks.
- Included historical December picks in the web schedule’s past picks.
- Added automatic dark mode that follows the device setting and themes the schedule, pick editor, sign-in page, and browser chrome.
- Verified the Goodreads artwork for eight editions missed on the Pi and added their cover URLs to the historical backfill.

## 2026-10-06

- Corrected agent guidance and README persistence notes to identify SQLite as the live schedule source of truth and `schedule.json` as a legacy import/recovery backup.

## 2026-08-30

- Added a Goodreads title-lookup fallback for `/pick` when Goodreads serves an empty WAF challenge, preserving book titles and source links for blocked pages.
- Consolidated the server's split PM2 state into one system-managed daemon, eliminating duplicate Dewey processes that competed to respond to Discord interactions.

## 2026-08-25

- Made monthly reminder catch-up materialize every active due month from its tracking baseline, including across December, while a December first start begins tracking in January to avoid replaying November.
- Made unavailable or invalid configured reminder channels consume the normal durable retry/backoff workflow after claiming work.
- Added a durable, retryable SQLite queue for third-failure admin alerts and corrected late-December send-date rendering.
- Raised the Node engine floor and setup documentation to Node 22.13, where `node:sqlite` no longer needs the experimental flag.
- Moved the reminder channel from persisted schedule data and `/setchannel` to required `REMINDER_CHANNEL_ID` configuration; retained member, rotation, and exclusion migration behavior.
- Documented SQLite first-start migration and backup files, Discord-only live-data operations, durable late/retry reminders, third-attempt admin alerts, and scheduler diagnostics.
- Moved schedule persistence to SQLite with one-time transactional import from `data/schedule.json`; the JSON backup is preserved unchanged and command-facing schedule reads/writes retain their existing API.
- Made incomplete first-run SQLite migrations retry safely, and updated member-assignment guidance to use `/addmember`.
- Preserved populated pre-marker SQLite schedules during startup, preventing stale JSON backups from overwriting them.
- Made new installs initialize an empty SQLite schedule without creating a JSON example backup.
- Made `AGENTS.md` the tool-neutral canonical agent instruction file and reduced `CLAUDE.md` to a compatibility pointer, so unavailable Claude-specific plugins do not block Codex diagnosis or routine work.

## 2026-05-06

- Smarter deploy: when `package-lock.json` is unchanged, skip the stop/npm ci/start cycle and use a fast `pm2 restart` instead; full stop/install/start still runs when deps change or on manual dispatch

## 2026-04-28

- Added `/help` command — lists all available commands with descriptions, ephemeral (only visible to the invoker), and filters out admin-only commands for non-admin users

## 2026-04-07

- Added `WORKLOG.md` to track ongoing work on the project
- Added test infrastructure (Vitest) with initial tests for core rotation logic (`activeMonthDistance`, `nextActiveYearMonth`, `getActiveMonthWindow`)
- Added `/current` command to show the current month's assigned picker and book
- Updated `CLAUDE.md` to require updating `WORKLOG.md` and running/writing tests after changes
- Fixed Discord client startup by switching to `clientReady` event

## 2026-03-27

- Added book source links to `/next` previews — shows Goodreads, Amazon, Audible, Libby, and Hoopla links for any picked book with a scraped title
- Added admin coverage reminders: on the 15th, the bot now notifies the admin if the next 3 active months are not all assigned
- Added Raspberry Pi auto-deploy workflow via GitHub Actions self-hosted runner — pushes to `main` now automatically pull, build, and restart via PM2

## 2026-02-21

- Removed `data/schedule.json` from git tracking (added to `.gitignore`) — live schedule data no longer conflicts with pulls
- Improved `/randomize`: now overrides non-pinned, non-book-picked slots in the window (true reshuffle), and enforces a 3-active-month spacing between any two picks by the same member
- Added Goodreads title scraping — `/pick` auto-fetches the book title from the Goodreads URL and stores it alongside the link
- Added `/addmember` command for adding members via Discord instead of editing JSON directly
- Added `/randomize <month> <year>` parameter to start the randomization window from a specific month; added `/swap` command to swap two members' assigned months
- Switched from calendar-year rotation to an 11-month rolling rotation (December is always skipped, schedule spans across years)
- Dewey 1.0 — initial release with core commands: `/schedule`, `/next`, `/history`, `/pick`, `/assign`, `/pin`, `/unpin`, `/exclude`, `/unexclude`, `/randomize`, `/setchannel`; mid-month reminders on the 15th
