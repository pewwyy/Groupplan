# Deployment version v0.7

For Render + Supabase, start with **DEPLOY.md** and **supabase-setup.sql**. No Render persistent disk is needed. Local JSON mode remains available when Supabase variables are unset.

# GroupPlan v0.7 — Render + Supabase

Complete, dependency-free Node.js project. Includes all required source files, a labelled sample activity dataset, hourly planner, AI/search integration and tests.

## Start on Windows

1. Extract this ZIP into a **new folder**, rather than mixing it into an older copy.
2. Copy `.env.example` to a new file called `.env` beside `server.js`.
3. Replace the two key placeholders in `.env` with your private Groq and Tavily keys. Keep each value on one line. The file must be `.env`, not `.env.txt`.
4. Keep `GROQ_MODEL=openai/gpt-oss-20b`, or replace it with an available JSON-mode model from your Groq account. Account/model availability and quotas vary.
5. Stop any previous GroupPlan server with Ctrl+C.
6. Open a terminal in this new folder. Run:

```powershell
node --version
node server.js
```

Use Node 22 or newer. No `npm install` is needed.

Open http://localhost:3000 and hard-refresh (Ctrl+Shift+R). The footer says **v0.7 — Render + Supabase**. Keep the terminal open.

`.env` is read automatically at startup; restart after changing it. Neither key should be placed in public/index.html, shared in screenshots, or committed to GitHub. `.gitignore` already excludes secrets and data.json.

## Test the recommendation flow

1. Create a new outing. Offer several consecutive hours on a date.
2. Join in another browser or a private window. Give both members at least two consecutive shared hours, some allowed activity categories, realistic budgets and a starting area. Initially choose travel "Any" to isolate discovery from rough travel filtering.
3. Save both members' preferences and check the group heat map.
4. As organiser, select **Web search + AI**, then **Generate options**. A fresh search may take a minute or two. The app makes at most three basic Tavily searches, one basic Extract request for up to four returned source URLs, and one Groq call per fresh profile, not one call per person. Extract uses additional Tavily credits under its current plan rules.
5. Source-backed candidates go through filtering and fair ranking. Up to three become voting options. Missing details no longer discard a candidate automatically.
6. Web options are clearly labelled **Tentative — details need checking**. Unknown prices are not counted as free; unknown travel is not claimed to meet a travel limit. Open the source links and the details disclosure.
7. Vote from both browsers and choose the result. A web winner is labelled **Tentative plan chosen**; voting does not verify prices, travel, hours or bookings. Sources and activity details survive a restart.

No API calls are made simply by loading a page, polling the heat map, or editing preferences. Editing preferences clears options and votes; the organiser explicitly generates again.

The same search profile reuses results for 15 minutes to save quota. Search results are held in a bounded memory cache; restarting clears that cache. Rapid repeated searches for one outing are limited to one attempt every 15 seconds; concurrent duplicate searches are blocked. Search results are checked against the current inputs before saving, so edits made during a search cannot publish stale recommendations.

## Offline/sample mode

Select **Sample dataset (offline demo)** before generating. This explicitly uses the original 32 illustrative activities in activities.json. It works without keys and is clearly labelled. Web errors never silently switch to this dataset.

## What AI does

- Tavily retrieves web results for up to three activity categories selected from the group's preferences, with shared time-of-day context. A bounded Extract batch attempts to retrieve fuller text from up to four source pages. If extraction fails, snippets remain available and the UI discloses this.
- Groq extracts named activities, categories, source references, suggested durations and explicit prices from those results.
- The backend validates names and references against retrieved text. Any source-mentioned area can be shown, including areas outside the small coordinate lookup. Missing coordinates mean travel remains unverified. Unsupported prices remain unknown.
- The deterministic planner excludes category conflicts, known prices over a member's budget, available travel estimates over a member's limit, and activities that do not fit continuous shared hours. Unknown web costs/travel create tentative matches rather than claiming the constraint is satisfied. Ranking uses the lowest category rating, then average, then known cost; category variety breaks ties within the minimum-rating tier.
- The group chooses among eligible options by voting, with a runoff for ties.

This is a source-grounded discovery pipeline, not an autonomous booking agent. It does not search every possible activity, and changing preferences cannot guarantee three valid candidates.

## What is shared with providers

Queries include Singapore, preferred activity categories, shared time-of-day labels and the group's lowest budget. Groq also receives group size and retrieved text, along with coordinate-area hints. Member names, tokens, individual starting locations, individual ratings and individual budgets are not sent. The lowest budget is still an aggregate of members' financial preferences; the UI discloses this before generation.

Members see count-based group availability. Budgets, starting areas and ratings remain private within the app's normal views. Counts can reveal availability by inference in small groups. This prototype uses private member tokens stored in the browser; it is not an account-based authentication system.

## Limits and honest labels

- This version supports Singapore and a limited starting-area dropdown. Destination areas may be any source-mentioned area; only some have coordinates for approximate travel.
- Search excerpts can be incomplete, stale or conditional. A cited source is not a guarantee that the AI interpreted it correctly. The app displays price evidence and uncertainty labels.
- Prices must be quoted explicitly in SGD per adult/person, or explicitly free entry. Lower-bound, discount and unsupported prices are rejected for budget checking. Costs cover only the quoted entry/activity; meals, transport, booking fees or other spending may be extra.
- Venue hours, special-date closures and real booking capacity are **not verified**. All web options warn that the suggested time needs checking.
- Web candidate durations are AI planning estimates. The hourly grid checks the suggested duration, not an actual reserved session.
- Where coordinates are available, web locations use source-mentioned area centres; travel uses straight-line distance with an approximate formula, not a transit routing API. It is not a promise of real journey time.
- Availability describes attendance at the activity. Door-to-door travel is not included in the selected time blocks.
- Free tiers have rate/token/credit limits. This code does not enable billing, upgrade accounts, retry automatically or switch to paid models. Existing paid account settings can still incur provider charges; use your free-tier accounts and monitor dashboards.
- The included sample prices/venues are historical prototype data, not newly researched recommendations.

## Saved outings

To retain previous outings, stop both servers, back up data.json, then copy it into this new folder. Existing hourly outings remain usable. Older unconfirmed Morning/Afternoon/Evening outings reset to hourly inputs and require members to submit again; confirmed plans remain as history.

A link from another folder may show "Outing not found" if that folder's data.json was not copied. Create a new outing or copy your backed-up data. A localhost invitation works only on the same computer. For a phone on the same Wi-Fi, open the laptop's LAN address with port 3000 and create/copy the invitation from that address.

## Troubleshooting

- **Cannot find module:** open the folder containing server.js, planner.js, hourly-planner.js and discovery.js.
- **Address already in use:** stop the old server. Or in PowerShell, run `$env:PORT=3001`, then `node server.js`, and use http://localhost:3001.
- **API setup incomplete:** ensure .env is beside server.js, keys have no placeholder text, and restart.
- **Groq rejected key / model error:** check your key, available models and permissions in Groq Console. Change GROQ_MODEL if needed, then restart.
- **429 usage limit:** wait for the provider quota to reset. No paid fallback is invoked.
- **Tentative options / missing price or travel:** inspect source links. You can vote on these suggestions, but voting does not confirm unknown details. Known over-budget, excluded, or too-long activities are still removed.
- **No shortlist:** check exclusions, budgets, travel limits, and consecutive shared hours. Do not mark every category as a firm exclusion.

## Developer checks

```powershell
npm test
```

Tests cover hourly continuity, fairness, hard exclusions, unknown prices, evidence validation, provider failures, cache use, API payload privacy, group counts, discovery/voting/confirmation, restart persistence and invalidating stale search results. Includes a regression check for the reported case: missing price plus a destination outside the coordinate list still produces a tentative voting option. Provider responses in tests are simulated; tests consume no external quota. Live provider calls require your own keys and were not executed during packaging.

## Files

- `server.js`: API, persistence and planning lifecycle
- `public/index.html`: mobile frontend, hourly grid, heat map and source displays
- `discovery.js`: bounded Tavily Search/Extract and Groq calls, caching, response validation
- `planner.js`: category fairness, cost/exclusion checks and approximate travel
- `hourly-planner.js`: continuous hourly timing and shortlist variety
- `activities.json`: labelled sample-mode data only
- `config.js`: .env loading
- `test/`: automated checks
- `.env.example`: placeholders only; copy privately to .env

Provider references: https://docs.tavily.com/documentation/api-reference/endpoint/search and https://console.groq.com/docs/structured-outputs
