# Coach v1.1.0

Coach is a phone app for one person training at home with dumbbells, a bench and a pull-up bar. It is an
installable, offline Progressive Web App (PWA): plain static files, no build step, no framework, and no
network requests while you use it.

It is a standalone port of the earlier Coach artifact. The program, the weight suggestions and the
nutrition maths are unchanged. The AI chat tab is gone. A **Today** tab takes its place.

- **Today**: today's workout (or rest day and what's next), the suggested weight for every exercise,
  your calorie and protein targets against what you've logged, a quick bodyweight entry, this week's
  sessions, your streak, recent PRs, and short tips based only on your own data.
- **Workout**: log sets with weight and reps steppers. Each exercise shows its cue, rep range, rest time,
  suggested weight and why, and last time's sets. A rest timer starts after each set (tap +15 s or Skip;
  it vibrates and beeps at zero). Use "Set next weight" to save your own target for next time.
- **Progress**: a chart for each lift (estimated 1-rep strength, or best reps for bodyweight moves), bests,
  PRs, full history, all lifts, and weekly hard sets.
- **Body**: bodyweight log with trend and rate per week, tape measurements with a body diagram, chart and
  history, tape estimates of body fat, lean mass and FFMI, and progress photos (camera or library) with
  side-by-side compare.
- **Fuel**: bulk / maintain / cut, daily targets, how maintenance was estimated, a daily food log
  (calories and protein), history, and adjustment advice from your weight trend.
- **Settings** (gear icon): your details, equipment, program dates, theme, reminder time, backup and
  restore, reset, app version and storage used.

## What's new in 1.1.0

- **Body diagram.** The Body tab's measurements panel now opens with a front-view figure: a tape band on
  each site (neck, shoulders, chest, both upper arms, waist, both thighs, both calves) and, beside it, the
  latest value of each site in cm with its change since you first measured it. Left and right sides show
  their average, with "L · R" underneath; chest also shows nipple to nipple. Tap a site to chart it below
  (before your first measurements, a tap takes you to that site's field in Add measurements).
  On very narrow phones (under 350 px) the sites are listed under the figure instead. With larger text or
  wider text spacing, the labels move down rather than overlap, and the diagram grows to fit.
- **Neck measurement.** "Neck" is a new, optional measurement (cm) in Add measurements, the chart picker,
  the measurement table and history. Backups include it, and Merge and Replace keep it. Backups made
  before 1.1.0 import exactly as before, and the backup format is still `format: 1`.
- **Body fat, lean mass and FFMI estimates** under the diagram (see below).

### Body fat, lean mass and FFMI (tape estimates)

Coach uses the US Navy tape method, men's formula, in inches:
body fat % = 86.010 × log10(waist − neck) − 70.041 × log10(height) + 36.76.

- Neck and waist come from the latest date that has **both**; height and sex come from Settings.
- Lean mass (lb) = bodyweight × (1 − body fat ÷ 100), using your weigh-in on or before that date (the
  closest one), else the first one after it, else your start weight.
- FFMI = lean mass in kg ÷ (height in m)².
- The change is against the earliest date with both neck and waist, once there are two such dates.
- Instead of numbers, Coach says what's missing: sex or height not set in Settings, no date with both neck
  and waist, or "Check neck and waist" when the waist isn't bigger than the neck or the result is below 2%
  or above 60%. The formula is the men's one, so no estimate is shown for women (it would also need hips,
  which Coach doesn't track yet).

These are estimates from a tape measure. Trust the trend more than any single reading.

## Install it on your phone

A PWA has to be served over HTTPS. Any free static host works, and it can live in a sub-folder.

Whatever you publish is public. Publish **only the `coach` folder**, never a folder or repository that
holds anything else.

### Option 1: Netlify Drop (recommended)

1. On a computer, open <https://app.netlify.com/drop>.
2. Drag the whole `coach` folder onto the page.
3. Netlify gives you a link like `https://something.netlify.app/`. Open it on your phone.
4. Sign in (free) and claim the site when Netlify offers it, so the site isn't deleted after a while.
   Keep the link: your data belongs to that address (see "Updating the app").

### Option 2: GitHub Pages (a new repository that holds only the app)

GitHub Pages sites are public, and on the free plan the repository must be public too. **Don't turn on
Pages for a repository that holds anything besides Coach**: everything in it would be published.

1. On GitHub, create a new, empty public repository, for example `coach`.
2. Copy the *contents* of this `coach` folder (`index.html`, `sw.js`, `css/`, `js/` and the rest) into
   it, so `index.html` sits at the top level, and push.
3. In that new repository: **Settings → Pages → Build and deployment → Deploy from a branch**, pick
   your branch and the `/ (root)` folder, then **Save**.
4. After a minute the app is at `https://<user>.github.io/<new-repo>/`.

### Add it to the Home Screen

- **iPhone (Safari)**: open the link, tap **Share**, then **Add to Home Screen**, then **Add**.
- **Android (Chrome)**: open the link, tap the **⋮** menu, then **Install app** (or **Add to Home screen**).

Open Coach from the Home Screen icon from then on. It runs full screen and works with no connection.

## Back up and restore

Your data lives only on your phone, in this app's storage. Nobody else has a copy.

- **Export**: Settings → Backup → **Export backup** downloads `coach-backup-YYYY-MM-DD.json`. Tick
  **Include photos** to put your progress photos in the file too (it gets bigger). On phones that support
  it, **Share backup…** sends the file straight to Files, iCloud Drive, Google Drive or email.
- **Import**: Settings → Backup → **Import backup** (or **Import a backup** on the first-run card), then
  pick the file. Coach checks it, shows what's inside, and asks:
  - **Merge** keeps what's on the phone and adds the backup. Where both have the same workout or day,
    the newer edit wins. Profile details from the file replace yours only where the file has a value.
  - **Replace** deletes what's on the phone and uses only the backup. If the backup has no photos, the
    photos on the phone are kept.
- Backups from the original Coach artifact (format 1) import the same way.

Backup format (`format: 1`): `{"app":"coach","format":1,"exportedAt":"<ISO>","profile":{...},"sessions":[...],"bodyweight":[...],"measurements":[...],"food":[...],"photos":[...]}`.
Missing lists and unknown keys are fine; anything else is refused with a message.

## Limitations

- **No AI chat.** The Coach chat from the original needed Claude and isn't part of this app.
- **Your data is on this phone only.** If you delete the app, clear Safari/Chrome website data, or lose
  the phone, it's gone unless you have a backup. **Back up regularly**, for example every week.
- Safari can clear storage for websites you haven't used in a while. Adding Coach to the Home Screen
  and using it from there avoids most of that, but it is not a guarantee. Coach asks the browser to keep
  its storage (Settings → About shows whether it agreed).
- The reminder is a banner inside the app after your reminder time on training days. Coach can't send
  notifications while it's closed. Settings can also download a calendar file so your phone's Calendar
  app reminds you.
- The rest timer beeps only while Coach is open on screen. It keeps the screen awake while counting
  down where the browser allows it.

## Updating the app

The service worker caches every file, so phones keep using the version they have until a new one is
published. When you change any file, bump `VERSION` in `sw.js` (and in `js/logic.js`) and deploy it
**to the same address**. Next time the app is opened it shows **Update ready. Tap to reload.**

Your data is stored per address (the site's origin). A new address starts empty, so:

- **Netlify**: sign in, open your existing site, go to **Deploys**, and drag the updated `coach` folder
  onto that page. Don't use <https://app.netlify.com/drop> again: it creates a new site with a new
  address, which opens with no workouts or photos (your data is still at the old address).
- **GitHub Pages**: push the changed files to the same repository and branch.
- If you do move to a new address, first **Export** a backup on the old one, then **Import** it on the new
  one.

## Run it on a computer

```sh
cd coach
python3 -m http.server 8080
# open http://localhost:8080/
```

`python3 tools/build_standalone.py` writes `dist/Coach-standalone.html`, the whole app in one file that
opens without a server (no install or offline caching in that form; data is kept by the browser for
that file).

`python3 tools/make_icons.py` regenerates the icons (needs Pillow).

## Tests

Requires Node.js 18 or newer. There are no dependencies to install for the unit tests.

```sh
cd coach
npm test            # unit tests, then the end-to-end script
npm run test:unit   # node --test tests/logic.test.js tests/backup.test.js
npm run test:e2e    # node tests/e2e.js
```

**Unit tests** (`tests/logic.test.js`, `tests/backup.test.js`) use only `node:test`. They check the
calculations against fixed expected values. One more test compares every calculation with the
original Coach artifact on hundreds of generated datasets. That file isn't in this repo, so the
test is skipped unless you point to it:

```sh
COACH_ORIG=/path/to/original-coach.html npm run test:unit
```

`COACH_PARITY_N` (default 400) and `COACH_SEED` change the number of datasets and the random seed.

The unit tests also cover the body diagram and the tape estimates (the 17.5 % reference case, every
message shown instead of numbers, which weigh-in lean mass uses), and neck through export, Merge and
Replace. One test checks that backups made before 1.1.0 import exactly as Coach 1.0.0 imported them,
using the 1.0.0 code from git history; without git it is skipped, or point `COACH_V100_LOGIC` at a
copy of 1.0.0's `js/logic.js`.

**End-to-end tests** (`tests/e2e.js`) are a plain Node script. It starts `python3 -m http.server`
on port 8751 (`COACH_E2E_PORT` changes it) and drives Chromium with Playwright as a 390×844 touch
phone and once at 320×568. It prints one PASS or FAIL line per check and exits with 1 if any check
fails. The browser clock is fixed to Monday 14 Dec 2026, so results don't depend on the day you
run it. It covers:

- onboarding, Today, logging sets, PRs and the rest timer
- Set next weight, Progress, Body (photos included), Fuel and Settings
- theme, export and import (Merge, Replace, malformed files, a full round trip)
- storage-full errors, two-step reset and reload persistence
- the service worker, offline use and the update toast, including a real update from Coach 1.0.0
  (taken from git history; skipped with a SKIP line when git or that commit isn't there)
- the body diagram: values, changes and L/R lines from synthetic data, the estimates and their
  messages, the empty state, tapping a site to chart it, accessible names, neck in the form, history,
  export and import, contrast in both themes, and no overlapping labels at every width from 320 to
  430 px and in landscape
- serving from a sub-path, widths from 320 to 430 px, landscape, and 44 px touch targets
- regressions found in review: a workout past midnight, the next day's plan, Back closing sheets,
  Settings saved on close, future dates, damaged photos, unreadable saved data, two open tabs,
  and text contrast in both themes
- no console errors and no requests to other origins

Run it on a free port if 8751 is taken: `COACH_E2E_PORT=8770 npm test`.

It needs the `playwright` package with Chromium
(`npm install --no-save playwright && npx playwright install chromium`). Without it, the script
prints a SKIP line. Failure screenshots go to `COACH_E2E_OUT` (default: a `coach-e2e` folder in the
system temp directory).

To check that a real backup file imports, set `COACH_BACKUP=/path/to/coach-backup.json`. The test
imports it with Replace and compares only counts, against the counts in the file and, if you set
it, `COACH_BACKUP_EXPECT="sessions,bodyweight,measurements,targets"`. Keep real backups out of this
folder.

## Files

| Path | What it is |
| --- | --- |
| `index.html` | The page |
| `css/app.css` | Styles and the vendored font faces |
| `js/logic.js` | Program, suggestions, nutrition, body diagram and tape estimates, charts, backup parsing. No DOM; also runs in Node |
| `js/store.js` | Storage: localStorage for data, IndexedDB for photos |
| `js/app.js` | Screens and interaction |
| `sw.js` | Service worker (offline cache `coach-v1.1.0`) |
| `manifest.webmanifest` | Install details and icons |
| `icons/`, `fonts/` | App icons; Barlow and Barlow Condensed (SIL Open Font License, `fonts/OFL.txt`) |
| `tools/` | Standalone builder and icon generator |
| `tests/` | Unit and end-to-end tests, synthetic fixture |
