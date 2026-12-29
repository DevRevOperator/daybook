# Daybook

A daily planner inspired by the uncluttered TeuxDeux workflow, with a local Mac mode and a GitHub Pages + Supabase cloud build. Requires Node.js 22.13 or newer. Run `npm ci` to install cloud build and test dependencies.

## Cloud deployment

The hosted app is [Daybook](https://devrevoperator.github.io/daybook/), published from the owner's verified personal repository. Choose **Continue with Google** and use the approved account. Routine sign-in does not send an email. See [DEPLOYMENT.md](DEPLOYMENT.md) for Supabase setup, deployment, and migration checks.

`npm run build` builds only the public interface into `dist/`, using `cloud.config.json` for the Supabase URL and publishable key. The Pages workflow checks the personal repository owner before deployment. Planner data, backups, credentials, proprietary fonts, and local design concepts are excluded from Git and the build.

Cloud saves require sign-in and database authorization. Daybook keeps tasks, lists, recurring rules, habits and dated entries in separate private tables. Each planner has one revision shared by browsers and paired agents. An unchanged refresh checks that revision without downloading your planner. Conflicting edits reload the current revision and ask you to repeat the change. Compatible check-ins can be reapplied automatically.

**Backups & data** shows the planner's JSON size and the stored snapshot payloads. Shared content counts once. These figures exclude database infrastructure, tables and indexes. Check the Supabase dashboard for total database use. The owner can download **Before database migration** to recover the original planner. Cloud snapshots stay inside Supabase. Export a backup for independent storage.

## Install on an iPhone

Open [Daybook](https://devrevoperator.github.io/daybook/) in Safari. Choose **Share → Add to Home Screen**, enable **Open as Web App** if shown, and select **Add**. Launch the new icon and sign in with the approved Google account.

On a phone, Daybook opens to **Habits**. Tap a row to check it off or the arrow for details. Swipe the checklist to change days, swipe the date strip to change weeks, or tap the date to jump. **Add a task** stays available on Habits, Today and Inbox. Choose Inbox, Today or Tomorrow and save. Tap the planner name for lists, search, recurring tasks and preferences.

To follow up with someone, tap **Add a task → Waiting on someone**. Tap **Waiting** on Today or Inbox to see what’s due and what’s coming up.

The phone and desktop share the same online planner and time zone. A connection is required. Wait for saving to finish before closing. The service worker provides an offline notice and does not cache planner records or login responses.

## Run

Double-click **Start Daybook.command**, or run these commands from this folder.

```sh
npm start
```

Open <http://127.0.0.1:4399>. Keep the terminal running while using the app. Control+C stops it. The launcher reuses an already running instance.

## Included

- A separate [Habits tab](https://devrevoperator.github.io/daybook/#habits) with a daily checklist and monthly progress calendar. Choose **New habit** or press **N**, then pick a start date and repeat days. Select an earlier date to fill in a check-in. Click a habit name to edit its schedule or see its history.
- Streaks count consecutive scheduled days. Rest days and archived periods are excluded. An unchecked day only breaks a streak once that day ends. Schedule edits apply today, or tomorrow if already checked. Use **Manage habits** to see all routines or restore an archived one.
- Organize habits into **Morning**, **Afternoon**, **Evening**, **Night**, and **Other**. Existing habits start in Other. Drag the six dots beside a habit, or click them for move options. Use **Manage habits** to arrange the entire routine, including habits that are off today. The same order applies to all dates and browsers. Changing a section leaves check-ins, schedules and streaks intact.
- Habits share the planner’s sync, undo, export, and backup features. Earlier backups without a habits field leave your habits intact when imported. Check-ins never generate tasks or roll over.
- For a new or existing habit, turn on **Track a number**, enter a unit such as steps and an optional daily goal, then save. On a scheduled day, tap **Log steps** or the saved number to enter, correct or clear that day’s total. You control the completion checkbox and streak independently. The 7-day, 30-day and all-time averages include logged zeros and skip empty days. Habit details also show monthly totals and daily values. Turning tracking off preserves history. Once a value is logged, its unit stays fixed.
- Under **Connected agents → Habit numbers**, you can share units, daily goals, today’s values and progress summaries with a specific paired browser. This starts off for every pairing. An agent with both editing and number access can replace today's total on scheduled habits. Check-ins are separate. Changing goals or units, clearing values and editing past days require owner sign-in or full planner access.
- Sign in with the same account in each browser. Daybook stores completed dates and schedule history in the planner and recalculates streaks using the shared planner time zone. An open checklist or habit history checks for changes every five seconds while visible and when the window regains focus. Wait for **Saved to cloud** before closing the page. If a check-in fails, reconnect and check its status before trying again.

- Daily planner with 1, 3, 5, and 7-day views, date picker, Today, and day/page navigation.
- Quick entry, inline editing, completion, notes in a right-side panel, highlights, search, and up to 50 undo/redo steps per session.
- Drag tasks between dates and undated lists, and reorder them within a destination.
- Create, rename, reorder, and delete groups and lists. Drop list headings onto group tabs to move them. Drop a task on a group to choose a destination list. Insertion markers indicate before/after placement.
- Daily, weekday, weekly, monthly, and yearly schedules, with intervals, selected weekdays, end dates, pause/resume, and single-occurrence deletion.
- Automatic rollover on opening and while the app is active, with a preference to disable it.
- A dark Preferences sidebar that slides in from the left, keeping the planner usable. Changes save immediately. Includes 1/3/5/7 columns, text size, spacing, completed-task visibility, plain/circle/square/indented bullets, Today/Yesterday start, ruled lines, light/dark/system appearance, nine accent swatches, and any custom accent colour.
- Local Chip Text typography with Chip Display headings. Defaults use 14px task text and 34px rows.
- Completion confetti with optional cat or dog cameos, a preview button, and an on/off switch. Animations respect the system’s Reduce Motion preference.
- Local SQLite storage, daily JSON backups, and Daybook JSON export/import.
- Inbox for quick captures and unfiled, unscheduled tasks. Click the plus button or press **Q** while using the planner. Capture drafts survive closing the dialog and failed saves.
- **Control + Option + Space** opens a native capture panel from any Mac app while **Daybook Capture.app** is running. Return saves to Inbox and returns you to your work. Escape keeps the draft for later. The companion lives in the menu bar and can restart the local server when capturing if needed.
- Tasks retain their list when scheduled or rescheduled. List and date badges open the other view. Notes, title, and completion are shared. List and daily ordering are independent. Clear the date in task details to unschedule; clear both date and list to return to Inbox.

## Waiting on someone

On desktop, choose **Waiting** beside Inbox and select **New follow-up**. Enter the task, a person or team, and a date. You can also drag an existing task onto **Waiting**, use **Quick capture → Waiting on someone**, or turn on **Waiting on someone** in task details.

The follow-up date replaces the scheduled day. The same task keeps its notes and list, appears on the chosen day, and follows your rollover preference. For recurring tasks, only the selected occurrence becomes a separate follow-up. Search by name to find it again.

If the reply arrives early, check the task off or switch off waiting to bring it back to Today. If you still need a reply, change the follow-up date. Daybook never contacts the person. Only browsers with **Full planner access** can see or edit the person field and notes. Task titles and dates follow the existing sharing settings.

## Connected agents

1. Have the agent open the [agent page](https://devrevoperator.github.io/daybook/agent.html) in a dedicated browser that keeps site data. Keep your Google account out of that browser. Approve its fresh code in **Preferences → Connected agents** on your own device. Each new pairing starts with read-only reminders for up to 30 days.
2. To delegate the whole planner, find that specific browser, expand **Full planner access**, and confirm. Anyone using it can read and edit tasks, including Inbox, notes, follow-ups, lists, groups and recurring schedules, as well as habits, goals, history and reflections. They can remove tasks, lists and groups, stop recurrences and archive habits. Sign-in, preferences, permission management and backups stay with the owner.
3. Have the agent reload the page in the same profile. **Follow up now** shows overdue and current follow-ups with the person, task and date. **Upcoming follow-ups** includes later dates beyond the next week. Use **New follow-up** to create one or **Edit** to change the name or date, clear the name, or complete it. Set the reminder schedule in your agent. Daybook does not run the agent or send messages.

Use **Return to read-only** to turn off all editing, notes, contact names and habit numbers. **Revoke access** disconnects the browser. Revocation stops future requests and cannot recall data already seen. Review the last action and edit count in **Connected agents**. Up to ten recovery points for removals and recurring schedule changes appear as **Before agent change** in **Backups and data**.

## Mac quick capture

`Start Daybook.command` launches the companion automatically. You can also open **Daybook Capture.app** directly from this folder. It must remain running for the global shortcut; it does not register itself as a login item. If another app already owns Control + Option + Space, capture remains available from the menu-bar icon and the panel explains the conflict.

The native companion is built from `mac/DaybookCapture.swift` using AppKit and the macOS hotkey API. Build or rebuild after moving the project with `./mac/build.sh` (requires the Xcode command-line tools). The build records the project and Node executable paths. No Accessibility permission is required by the companion. After a verified cloud deployment, building with `DAYBOOK_WEB_URL` switches both the launcher and shortcut to the hosted app; see [DEPLOYMENT.md](DEPLOYMENT.md).

Captures use an atomic, retry-safe API so they cannot overwrite another window's edits. Drafts are retained locally until a save succeeds. Existing version-1 planners upgrade to version 2 with a pre-migration backup. Existing tasks retain their saved locations; historical list membership that the earlier version discarded cannot be reconstructed.

Deleting a list or group now retains tasks: scheduled tasks keep their dates, and unfiled tasks appear in Inbox. Recurring schedules keep running. Lists display the next open occurrence of each linked recurring schedule, plus completed history when enabled.

Calendar-aware planning is **deferred in the [backlog](BACKLOG.md)** and is not implemented in the app. Separate interactive design concepts remain local and are excluded from the repository.

Type a task followed by `every day`, `every weekday`, `every week`, `every month`, or `every year` to create a recurring schedule. The recurring-task panel provides the full editor.

## Data and behavior

The database is `.data/daybook.sqlite`. SQLite uses a write-ahead log and full synchronous writes. Each save includes a revision. A stale window reloads the saved state before applying a compatible check-in or asking you to repeat another type of change.

The app retains 30 daily snapshots in `.data/backups`. Restoring a backup also creates a separate pre-import snapshot. These files remain on this Mac. Export a copy to another location for protection against loss of the computer or project folder. Import currently accepts Daybook backups. TeuxDeux migration requires an importer matched to an actual export.

Unfinished dated tasks roll into today on the next day change or opening. Completed tasks and undated lists keep their dates and locations. Multiple missed occurrences of the same recurring schedule collapse into its latest unfinished occurrence. Earlier occurrences remain in the database as skipped history, including their notes. Monthly dates such as the 31st use a shorter month's last day and return to the original day the next month. February 29 annual tasks use February 28 in other years.

Recurring instances are generated through the visible date range or 35 days ahead, whichever is later. Editing a schedule replaces its unfinished occurrences from today onward. Completed occurrences retain their history. Pausing removes future unfinished occurrences while retaining existing work. Stopping a schedule keeps today's and historical tasks as ordinary tasks.

Undo/redo is available during the current page session. The local server runs maintenance when the app requests data. Tasks are reconciled on reopening after the server has been closed.

## Development

```sh
npm run dev
npm test
```

`server.js` serves static assets and a revision-checked persistence API. `public/model.js` owns date arithmetic, recurrence, validation, and rollover. `public/app.js` implements interactions. `public/styles.css` owns presentation. This separation leaves room for future AI actions through the same validation and persistence path.

To use an isolated local database or another port, set `DAYBOOK_DATA_DIR` and `PORT` before starting the server. The local server binds to `127.0.0.1` and rejects requests from other origins. The cloud build uses Supabase directly and does not deploy this local server. AI features remain future work.

Chip fonts are bundled from the supplied DevRev brand skill for this local project. Their rights are separate from the earlier DM Sans and Barlow Condensed fonts, whose SIL Open Font Licenses remain in `public/fonts`. Chip is not covered by those SIL licenses.

The Preferences sidebar mirrors TeuxDeux’s planner appearance controls. Cloud mode adds an account section, sign-out, planner timezone, and cloud recovery snapshots. Holiday calendar subscriptions are not included in this version.
