> [!NOTE]
> **This is a personal fork** of [DuarteSantos8/openNutrition](https://github.com/DuarteSantos8/openNutrition),
> kept for one self-hosted server. It follows the original's stable releases and adds a few things on top.
> For the project itself, its downloads, documentation and support, go to the original.
>
> **What is different here**
>
> | Change | Where |
> |---|---|
> | **MCP for AI assistants**: `POST /api/mcp` lets an assistant (Claude Code and others) read the diary and log food you describe, with token scopes of its own (`diary:read`, `diary:write`, and `app:assistant` for everything around the diary: supplements, portions, favourites, body weight, targets) | [docs/MCP.md](docs/MCP.md) |
> | **Android: share a photo from the gallery** to the app; it opens the photo page and reads the meal from it. Several photos shared (or chosen) at once count as one meal, up to six | `OnSharePlugin.java`, `src/modules/ai/service.ts` |
> | **Correct a photo analysis in words**: after the AI has answered, say what is different ("that is brown rice, about 200 g") and it looks again, with its earlier answer and your note | `src/app/(app)/photo/page.tsx`, `mealPrompt` in `src/modules/ai/schema.ts` |
> | **Android: home screen widget** with Search, Scan and Photo | `QuickAddWidget.java` |
> | **Open Food Facts**: 15 product reads and 10 searches a minute as its API asks (the original allows 100), both adjustable, and an optional account (`OFF_USER`, `OFF_PASSWORD`) | [docs/CONFIGURATION.md](docs/CONFIGURATION.md) |
> | **OpenAI-compatible AI**: asks again without `temperature` when a model refuses `temperature: 0` | `src/modules/ai/providers.ts` |
> | **One workflow instead of the original's**: every two days it merges the newest upstream release into `main`, then builds the images and a signed APK. No CI, CLA or iOS workflow runs here | `.github/workflows/fork-release.yml` |
>
> **What it publishes**
>
> - Images: `ghcr.io/default-student/opennutrition` and `ghcr.io/default-student/opennutrition-tools` (amd64 only, tagged with the build such as `0.3.3-lh.4`, and with the version and `latest`, which move with every build).
> - Android APK: [Releases](https://github.com/default-student/openNutrition/releases), one release per build, tagged `lh-v<version>-lh.<build>`; a published APK is never replaced, and the build number is what the app and the server show as their version. It has the original's package name but another signing key, so it cannot be installed over the original app (remove that one first). It updates itself from inside the app, from the branch `fork-updates` of this repository.
> - No iPhone build, no Play Store build, no website.
>
> Same licence as the original (AGPL-3.0-or-later). Nothing here is endorsed by the original's author; the badges and download buttons below are the original's.

<div align="center">

<p>
<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/readme/hero-light.png">
  <img src="assets/readme/hero-dark.png" alt="openNutrition: eat like you train. Food, supplements and body weight on your phone or your own server" width="100%">
</picture>
</p>

<a href="https://discord.gg/e62jY6fwVb"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdiscord.com%2Fapi%2Finvites%2Fe62jY6fwVb%3Fwith_counts%3Dtrue&query=%24.approximate_member_count&suffix=%20members&label=Discord&logo=discord&logoColor=white&style=flat-square&labelColor=0c0e12&color=a3e635" alt="Discord"></a>
<a href="https://github.com/DuarteSantos8/openNutrition/stargazers"><img src="https://img.shields.io/github/stars/DuarteSantos8/openNutrition?logo=github&logoColor=white&label=stars&style=flat-square&labelColor=0c0e12&color=a3e635" alt="Stars"></a>
<a href="https://opennutrition.ch/#download"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fopennutrition.ch%2Fapp%2Fversion.json&query=%24.android.version&label=android&style=flat-square&labelColor=0c0e12&color=a3e635" alt="Android version"></a>
<a href="https://github.com/DuarteSantos8/openNutrition/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DuarteSantos8/openNutrition/ci.yml?branch=main&label=tests&style=flat-square&labelColor=0c0e12&color=a3e635" alt="Tests"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-a3e635?style=flat-square&labelColor=0c0e12&color=a3e635" alt="AGPL-3.0"></a>

<a href="https://opennutrition.ch/#download"><img src="assets/readme/badge-android.svg" alt="Download the Android APK" height="40"></a>
<a href="https://play.google.com/apps/testing/ch.duartesantos.opennutrition"><img src="assets/readme/badge-play.svg" alt="Join the beta on Google Play" height="40"></a>
<a href="https://testflight.apple.com/join/M3fKS4Z7"><img src="assets/readme/badge-testflight.svg" alt="iPhone beta on TestFlight" height="40"></a>
<a href="docs/SELF_HOSTING.md"><img src="assets/readme/badge-selfhost.svg" alt="Self-host with Docker" height="40"></a>

[Website](https://opennutrition.ch) · [Documentation](docs/README.md) · [FAQ](docs/FAQ.md) · [Discord](https://discord.gg/e62jY6fwVb)

<a href="https://buymeacoffee.com/duartesantos"><img src="assets/readme/badge-coffee.svg" alt="Buy me a coffee" height="40"></a>
<a href="https://ko-fi.com/opengym"><img src="assets/readme/badge-kofi.svg" alt="Support the project on Ko-fi" height="40"></a>

</div>

## Why openNutrition

Food trackers tend to show ads, lock the barcode scanner behind a subscription and keep your diary on
their servers. openNutrition does none of that. It runs on your phone or on your own server, every
number shows how it was worked out, and nothing is sent anywhere you did not ask for.

It is the kitchen side of [openGym](https://github.com/DuarteSantos8/openGym): same look, separate
app, and the two can link up so the weekly check-in knows whether this cut is costing you your bench.

> **Public beta since 5 December 2026.** In daily use and getting better every week. Things can still
> move around between versions; your diary is kept safe across updates.

<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/today-light.png"><img src="docs/screenshots/today-dark.png" width="200" alt="Today: rings for energy, protein and carbs, the week, and what is left for the day"></picture>
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/track-light.png"><img src="docs/screenshots/track-dark.png" width="200" alt="Track sheet: food, scan, photo, supplement, and foods to eat again"></picture>
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/food-sheet-light.png"><img src="docs/screenshots/food-sheet-dark.png" width="200" alt="Logging a portion: stepper, quick amounts, kcal and macros"></picture>
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/checkin-light.png"><img src="docs/screenshots/checkin-dark.png" width="200" alt="Weekly check-in: what you burn, worked out from your own log and weigh-ins"></picture>
</p>
<p align="center">
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/calendar-light.png"><img src="docs/screenshots/calendar-dark.png" width="200" alt="Month calendar with a set of rings per day"></picture>
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/supplements-light.png"><img src="docs/screenshots/supplements-dark.png" width="200" alt="Supplements: due today, the stack, reminders"></picture>
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/sources-light.png"><img src="docs/screenshots/sources-dark.png" width="200" alt="Iron, good sources: your usual meals first, then foods rich in iron"></picture>
  <picture><source media="(prefers-color-scheme: light)" srcset="docs/screenshots/stats-light.png"><img src="docs/screenshots/stats-dark.png" width="200" alt="Stats: logged days, streak, average, weight change and a year of goals"></picture>
</p>

## Features


### How it compares

| | MyFitnessPal | Cronometer | MacroFactor | **openNutrition** |
| --- | --- | --- | --- | --- |
| Barcode scanner | paid | free | paid app | **free** |
| Adaptive expenditure + weekly check-in | no | no | yes (paid) | **yes** |
| Vitamins and minerals report | partial | yes | yes (paid) | **yes, and says when data is missing** |
| AI meal photo | paid, cloud | paid, cloud | paid, cloud | **on your own server (Ollama)** |
| Import from other apps | | | | **MyFitnessPal, Cronometer, Lose It!, FatSecret, any CSV, with undo** |
| Plan a day from your own meals | paid (Premium+) | no | no | **yes, scaled to your target** |
| "Where do I get more iron?" | no | paid (Gold) | no | **yes, your foods first** |
| Body measurements + tape body fat | yes | yes | yes | **yes, with waist-to-height** |
| Calorie goals per meal | paid | – | – | **yes** |
| Supplements with schedules | no | via custom foods | no | **first-class** |
| Lifts next to the diet ("bench −4 % on this cut") | no | no | no (separate Workouts app, no link) | **yes, with openGym** |
| Protein meals counted per day | no | no | no | **yes, 0.4 g/kg each** |
| Ads, tracking, subscription | yes | ads/paid | paid | **none, self-hosted, AGPL** |

(Prices and paywalls as researched in October 2026; they change.)

### For people who take their numbers seriously

- **Pace in % of body weight**: "lose 0.5 % a week" instead of a fixed half kilo, so the pace slows down by
  itself as you get lighter. Kilos are still there if you prefer them.
- **Protein and fat in g per kg**: type 2.2 g/kg and 0.9 g/kg, carbs take the rest, and the weekly check-in
  recalculates the grams from your trend weight.
- **Your own week**: more or less than the base target per weekday (a refeed Saturday, lower weekdays). It
  tells you whether the week still adds up and balances it in one tap.
- **How your numbers are calculated**: one screen with every formula filled in with your own values, the
  measured burn next to the estimate, and the papers behind each rule. No black box.
- **Soft landing**: over the last stretch before your goal weight the pace eases off, so a diet does not end
  on a cliff. One switch turns it off.
- **Your day can start later**: set the day start anywhere from midnight to 06:00 and a snack at 1:30 at
  night still counts for the evening before. Made for late nights and shift work.
- **Reference values that fit you**: vitamins and minerals are compared by sex and age band, from 14 years
  on. Whoever picks "Other" chooses which set of values to calculate with.

### Better together with openGym

Link your [openGym](https://github.com/DuarteSantos8/openGym) account once (a pairing code, openGym is only
read) and the two apps start talking about the same person:

- **Strength on this diet**: the weekly check-in puts the best estimated one-rep max of your three most
  trained lifts (last two weeks against the three before) next to the energy maths, and says what it means:
  lifts slipping on a cut ("a slower pace usually protects strength", one tap to slow down), holding while the
  weight comes off, or climbing. No other app links strength to the diet; MacroFactor's two apps share only
  weight and measurements.
- **Protein meals**: Today shows a dot for every meal with at least 0.4 g of protein per kg of body weight,
  out of four, and on a lift day suggests having one soon after training.
- **Training days, timed**: "Push today, usually around 17:00" with a carbs-before hint, worked out from when you
  really train, and each session's rough cost ("62 min · about 400 kcal"), shown but never eaten back: the
  check-in already measures what you burn, training included, and says so.
- **Training-day targets** from openGym's plan, weigh-ins and the goal weight coming over by themselves, and
  "Link openGym" in the first-run checklist when openGym lives next door.
- **And the other way round**: Settings → Connected apps → **Link openGym** shows a code; type it into openGym
  (Settings → Integrations → Sister apps) and openGym reads your daily totals, protein meals and fasting window
  for its performance report, month story and Home card. Totals only, never a food name; revoke it any time.
  The openGym web app needs its address in `INTEGRATION_ORIGINS` (or `OPENGYM_URL`).
- **Your coach sees both**: the read-only coach link lists each day's sessions under the food and the same lift
  trends as the check-in.

### Logging, fast

- **One Track button** for food, scan, photo, supplements and drinks. "Eat again" logs your usual portion in
  one tap, "Repeat yesterday" in two, **pick several** foods and log them at once.
- **Describe your meal**: type or say "2 eggs, a banana and 200 g skyr", check the matches, log. No AI needed,
  it uses the same search as typing, so it is instant. Rice and pasta on a plate count as cooked.
- **Search that finds the everyday food**: "salmon" is not salmonberries, "chicken breast" is not fried and
  coated, duplicates show once, and what you log often rises to the top. Works in English, German, French,
  Italian, Spanish, Portuguese, Vietnamese and Chinese (Simplified and Traditional).
- **Barcode scanner** with the camera, local catalogue first, then Open Food Facts, with **Nutri-Score and NOVA**.
- **Label scanner**: photograph a nutrition table and the server's own AI fills in "Add a product".
- **AI meal photos** (optional): local Ollama or an OpenAI-compatible endpoint; you confirm everything.
- **Usually with**: the butter that always comes with your toast is offered in the meal, at your usual amount.
- **Most protein per kcal**: one chip sorts any search by protein density.
- **Quick entry from macros**: type protein, carbs and fat off a label, the energy is worked out.
- **Your own portions** ("my scoop is 32 g"), recipes with **import from a link** (schema.org) **or a pasted list**, saved meals,
  quick entries. New foods start at 100 g, because people who train weigh their food.
- An e2e test keeps the tap counts honest: search and log ≤ 6 taps, scan ≤ 4, quick entry ≤ 4, repeat ≤ 2.

### Coaching that does the maths

- **Weekly check-in with adaptive expenditure**: what you really burn, worked out from what you ate and how
  your trend weight moved (energy balance, 7,700 kcal per kg, tested on simulated people). It explains every
  number, moves targets halfway per week, holds your goal weight once reached, and can be paused.
- **Training-day targets**: more carbs on training days, a little less on rest days, the same weekly total;
  fixed weekdays or the plan from your openGym account.
- **What fits now**: three foods you actually eat that fit what is left today, protein first.
- **Vitamins and minerals**: your average against adult reference values (food plus supplements), sources
  per nutrient, and "not enough data" instead of a fake "low" when your foods do not state a value.
- **Trend weight** line over the scale weigh-ins, goal ETA, streaks that survive an empty morning, heatmap,
  1W/1M/3M/1Y charts with today drawn as a dashed "so far".
- **Plan it for me** (undo in one tap): one tap builds a day from meals you really ate in the last two months, picked for the
  energy left and enough protein, portions scaled at most a quarter and rounded to what you can weigh.
  Shuffle for another, then it lands in the diary as planned.
- **Good sources**: tap a vitamin or mineral that runs low and see what your usual portions already bring,
  then plain foods rich in it per 100 g or per 100 kcal (no spice jars, powders or fortified cereal).
- **Patterns**: what stands out in the last eight weeks, in plain sentences: the weekend that eats the
  deficit, a breakfast without protein, the weekday that keeps going over, the foods carrying most calories.
- **Your own vitamin targets** (a doctor's iron number) replace the reference right on the report.
- **This week so far**: a Today pill with the energy balance since Monday, room for Saturday included.
- **Macro presets**: balanced, high protein, low carb or keto fill the grams from your energy target.
- **Meal split**: give each meal a share of the day and Today shows "520 of 600 kcal" per meal.
- **Body measurements**: waist, hips, chest, neck, arm, thigh and body fat, with the change over time,
  waist-to-height ratio and a tape estimate of body fat (Navy method) when nothing measured it.
- **Plan ahead**: log up to a week ahead (marked as planned) and get a **shopping list** summed from those days.
- **Fasting timer**, **weekly summary** on Sunday evening, an **evening reminder** on days with nothing
  logged, a **morning weigh-in reminder** and an **evening protein check**, all opt-in. Protein targets also shown in g per kg of body weight.

### Make it yours

- **Accent colour**: lime by default (the family's logo green), eight more in Settings → Look & Today. Every
  accent is measured for contrast in both themes; your macro and ring colours stay as they are.
- **Text size and motion**: six text sizes (the default follows the phone or the browser) with a live
  preview, and a "Less" motion switch on top of the system's Reduce Motion. Kept per device.
- **Your Today**: hide the cards you never look at (week strip, what fits, drinks, fasting, supplements, day
  note, the openGym chip) and put the rest in your order. Overview and meals always stay.
- **Notifications in one place**: every reminder with its switch and time, **quiet hours** in your own time
  zone, and a test notification. On iPhone the page says plainly that the app has to be on the Home Screen first.

### The rest

- **Supplements** as first-class records: label ingredients, compound vs elemental amounts, schedules, push
  reminders with a "Taken" button. No dosing advice.
- **Drinks and water**: water goal, +250/+500 ml, coffee, beer and friends with their sugar and alcohol.
- **Allergens**: the 14 label allergens and traces from Open Food Facts on every product; pick the ones you
  avoid and a scanned product warns you.
- **Day notes**: one line about the day ("dinner out"), on Today, in the export and on the coach link.
- **Honest numbers**: unknown stays unknown, partial totals show as "≥ x", every entry keeps a snapshot.
- **Passkeys, like openGym**: sign up and sign in with your face or fingerprint; passwords as a fallback.
- **Import from MyFitnessPal, Cronometer, Lose It!, FatSecret** (food and weight CSVs; FatSecret's Detailed report in any app language), preview first, **undo** any import.
- **Share with a coach**: a revocable read-only link with 4 weeks of totals, foods, notes, weight,
  measurements and check-ins, printable as a PDF report.
- **openGym link**: weigh-ins, goal weight, workouts and the plan come over; openGym is only read.
- **Works offline**: queued writes, cached screens, duplicates dropped by idempotency key.
- **Private by default**: no ads, no tracking. Export everything as JSON or CSV, delete your account.
- **Food names in your language** where the source has them: the Swiss database comes in German, French,
  Italian and English (`npm run import:swiss-names`).
- A **getting started** card walks a new account through the first meal, weigh-in, passkey and reminders.
- **Looks and moves like openGym**: the same colours, type, cards, rows, sheets and toasts; pages slide in
  like iPhone settings, and the **edge swipe back** (home-screen app on iPhone, Android) shows the page you
  came from under your finger, then lands right where you had scrolled to. Back always returns to the spot
  you left, tabs do not pile up in history, Increase Contrast and Reduce Motion are respected.
- PWA, system/dark/light theme with your own accent colour, **English, German, French, Italian, Spanish, Portuguese, Vietnamese, Simplified and Traditional Chinese**, metric/imperial,
  kcal/kJ.


## Get it

| | |
|---|---|
| **Android** | The APK from the [latest release](https://github.com/DuarteSantos8/openNutrition/releases/latest) or [opennutrition.ch](https://opennutrition.ch/#download). It updates itself from inside the app, and it can run on the phone alone: no server, no account, 13,600 foods built in. |
| **Google Play beta** | Join [the tester group](https://groups.google.com/g/opengym-testers), then [become a tester](https://play.google.com/apps/testing/ch.duartesantos.opennutrition). |
| **iPhone** | [The TestFlight beta](https://testflight.apple.com/join/M3fKS4Z7): install Apple's TestFlight app, then open the link. It connects to your own server; the on-phone mode comes with its next build. |
| **Your own server** | Docker Compose, four commands. Every phone and browser then shares one diary. |

More in [Phone apps](docs/MOBILE.md).

## Quick start

```bash
git clone https://github.com/DuarteSantos8/openNutrition.git && cd openNutrition
cp .env.example .env          # set POSTGRES_PASSWORD, APP_URL and OFF_USER_AGENT (your contact)
docker compose up -d          # PostgreSQL 17 + app on http://localhost:3000
docker compose --profile tools run --rm tools npm run db:seed   # bundled USDA foods + supplement labels
```

Open the app and create the first account; it becomes the admin. HTTPS, who gets in, more foods, updates
and troubleshooting: [Self-hosting](docs/SELF_HOSTING.md). Every setting: [Configuration](docs/CONFIGURATION.md).

## How it works

```mermaid
flowchart LR
  subgraph phone["Your phone"]
    app["openNutrition app"]
    local[("on this phone only:<br>built-in server + PGlite")]
  end
  subgraph home["Your server (optional)"]
    srv["openNutrition<br>Next.js"]
    db[("PostgreSQL")]
  end
  app -->|"on this phone only"| local
  app -->|"or: your server"| srv
  web["Browser /<br>home-screen web app"] --> srv
  srv --> db
  srv -. "barcode lookups" .-> off["Open Food Facts"]
  srv -. "optional: meal photos" .-> ai["Ollama or an AI provider"]
  srv <-. "optional: pairing code" .-> gym["openGym"]
```

- **One codebase.** The server is a Next.js app with a versioned JSON API under `/api/v1` on PostgreSQL. The
  on-phone mode runs the same route handlers inside the app, on PGlite (Postgres as WebAssembly).
- **Honest numbers.** Unknown stays unknown, a partial total shows as "≥ x", estimates are flagged, and every
  entry keeps a snapshot of the food data it was logged with. How targets are worked out:
  [docs/TARGETS.md](docs/TARGETS.md).
- **openGym link.** Weigh-ins, goal weight, workouts and the plan come over; openGym only ever gets daily
  totals, never a food name: [docs/integration-opengym.md](docs/integration-opengym.md).

More: [Architecture](docs/architecture.md).

## Documentation

The [documentation index](docs/README.md) sorts every guide by who it is for. The most used ones:

| I want to | Read |
|---|---|
| Get a quick answer | [FAQ](docs/FAQ.md) |
| Use the Android or iPhone app | [Phone apps](docs/MOBILE.md) |
| Set up my own server | [Self-hosting](docs/SELF_HOSTING.md) |
| Know where a number comes from | [How your targets are worked out](docs/TARGETS.md) |
| Bring more foods in | [Food data](docs/data-sources.md) |
| Back up my data | [Backup and restore](docs/backup-restore.md) |
| Contribute code | [Contributing](CONTRIBUTING.md), [Development](docs/DEVELOPMENT.md) |
| Report a security problem | [Security](SECURITY.md) |

## Community

- **[Discord](https://discord.gg/e62jY6fwVb)**: openNutrition shares the openGym server. News lands in
  #announcements, and it is the fastest place for a quick question.
- **[Issues](https://github.com/DuarteSantos8/openNutrition/issues)** for bugs you can reproduce and for ideas.
- **[Pull requests](https://github.com/DuarteSantos8/openNutrition/pulls)** are welcome. Read
  [CONTRIBUTING.md](CONTRIBUTING.md) first; for anything big, open an issue first so we can agree on the approach.
- Everyone follows the [code of conduct](CODE_OF_CONDUCT.md).

## How openNutrition is built

openNutrition is made by one person, [Duarte Santos](https://github.com/DuarteSantos8), and developed with
[Claude Code](https://claude.com/claude-code), Anthropic's coding agent. A large share of the code, tests and
documentation is drafted in Claude Code sessions.

- **A person decides and ships.** What goes in and every release are the maintainer's call, tested on real
  phones first.
- **Tests hold the logic in place.** The maths behind targets, totals and supplements is covered by unit and
  end-to-end tests that run on every pull request.
- **The app itself does not need an AI.** Nothing in a default install calls an AI service. Meal photo
  analysis is opt-in and talks only to the provider you set up.

## Support

openNutrition is free and stays free: AGPL, no paid tier. If it replaced a paid tracker for you and you would
like to chip in, there is [Buy Me a Coffee](https://buymeacoffee.com/duartesantos),
[Ko-fi](https://ko-fi.com/opengym) and [GitHub Sponsors](https://github.com/sponsors/DuarteSantos8). A star, a
bug report or a pull request helps just as much.

## Licence

**The code** is licensed under the [GNU AGPL v3.0 or later](LICENSE). You can self-host, use, change and share
it; if you run a changed version as a network service, you have to offer that version's source under the same
licence. The app store permission, the food data licences and the name and logo are in [NOTICE.md](NOTICE.md).
Privacy: [PRIVACY.md](PRIVACY.md) and [opennutrition.ch/privacy](https://opennutrition.ch/privacy).
