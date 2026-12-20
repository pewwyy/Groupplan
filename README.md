# GroupPlan

[![CI](https://github.com/pewwyy/Groupplan/actions/workflows/ci.yml/badge.svg)](https://github.com/pewwyy/Groupplan/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%3E%3D22-brightgreen)

**Plan a group outing in Singapore that everyone can actually say yes to.** Each person privately shares their free hours, budget, dietary needs and tastes; GroupPlan finds activities that satisfy everyone's hard limits first, then ranks what is left by fairness.

**Live app:** https://groupplan-lxdz.onrender.com/ · **Demo video:** [Watch on Google Drive](https://drive.google.com/file/d/1-TE62FCSIecqrJjU6uoEnSxFQYFLzGFY/view?usp=drive_link)

> The app runs on a free Render instance, so the first load after a quiet period can take up to a minute.

## The problem

Group chats are bad at planning. Someone is broke, someone is vegetarian, someone lives an hour away, and the loudest voice wins. GroupPlan collects constraints privately, so nobody has to announce their budget in front of friends, and then does the maths.

## Key features

- **Private preferences.** Budgets, starting stations and individual ratings are never shown to other members. Search providers only see group-level limits and notes.
- **Hard limits before popularity.** Availability, dietary exclusions, travel limits and budget are applied first. A popular option that breaks someone's limit never appears.
- **Source-backed results with honest uncertainty.** Prices come with a quoted source. If none can be found the card says **Unknown** and links to the venue; it is never treated as free or as a verified fit.
- **Meal planning by timing and location.** Lunch or dinner is chosen from the outing's timing, and the meal venue is picked to be close to the neighbouring activities.
- **Multi-stop itineraries.** One activity, several in a row on one day, or one per day over several days, with travel time between stops.
- **Fair group decision.** Hourly availability heat map, lowest-member-rating ranking, voting with runoff, and a shared expense ledger in SGD.
- **Graceful fallback.** If AI or search quotas run out, the app falls back to 32 curated activities and tells you.

## How it works

```
Members ──► private preferences + hourly availability
                       │
                       ▼
        shared free time + hard limits (budget, diet, travel)
                       │
        ┌──────────────┴──────────────┐
        ▼                             ▼
 Tavily search + page extraction   Curated fallback (quota only)
        │
        ▼
 Gemini reads sources, extracts price / hours (backup Gemini route)
        │
        ▼
 Filter ► rank (lowest rating, average, keywords, cost) ► add meal
        │
        ▼
 Group vote ► runoff ► confirmed plan ► calendar / map / expenses
```

**Tech stack:** Node.js 22 with zero runtime dependencies, vanilla JS front end, `node:test`, optional Supabase (Postgres) persistence, deployable on Render.

**AI and search tools:** Google Gemini (main model plus a backup route) for extracting and checking evidence, Tavily for web search and page extraction, Open-Meteo for weather.

## Quick start

Try it without installing anything: https://groupplan-lxdz.onrender.com/

To run it locally, you need Node.js 22 or newer. No `npm install` needed.

```sh
git clone https://github.com/pewwyy/Groupplan.git
cd Groupplan
cp .env.example .env     # add your own API keys
npm test                 # 87 offline tests, no network or API keys needed
npm start                # http://localhost:3000
```

### Environment variables

| Variable                              | Required | Purpose                                                              |
| ------------------------------------- | -------- | -------------------------------------------------------------------- |
| `GEMINI_API_KEY`                      | Yes      | Main AI provider                                                     |
| `TAVILY_API_KEY`                      | Yes      | Web search and page extraction                                       |
| `GEMINI_API_KEY_BACKUP`               | No       | Second Gemini key (ideally another Google project) for its own quota |
| `GEMINI_MODEL`                        | No       | Main model ID (default `gemini-3.5-flash-lite`)                      |
| `GEMINI_BACKUP_MODEL`                 | No       | Backup model ID (default `gemini-3.6-flash`)                         |
| `PORT`                                | No       | Local port (default `3000`)                                          |
| `WEATHER`                             | No       | Set to `off` to disable the weather lookup                           |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Hosting  | Persistent storage when deployed. Locally the app uses a JSON file   |

Never commit `.env`. Without keys the app still runs and shows a clear message when AI discovery is requested.

## Testing

`npm test` runs 87 tests that exercise the real server against simulated Tavily and Gemini services: availability and ranking logic, dietary and price evidence, itineraries and meal placement, quota and 404 fallbacks, storage, voting and expense rounding. No credits are spent. CI runs them on every push.

## Privacy

- Starting stations, budgets and individual ratings stay inside GroupPlan and are not shown to other members.
- Search providers receive group-level information only: shared limits, dietary needs, interests, activity count, meal choice, timing and written notes. Keep notes free of personal information.
- Membership is tied to a browser-held member token. There are no accounts.
- Provider error text and API keys are never shown to users.

## How we used AI

Gemini reads retrieved web pages and returns structured data (price range with a verbatim quote, opening hours, whether a place is free). The ranking, filtering, scheduling and budget checks are deterministic code, not model output, and every price shows its source or says Unknown. AI-assisted tools were also used during development; all code is reviewed and covered by tests.

## Known limitations

- Travel times are straight-line estimates between 146 MRT stations, not live routes. Use the directions links to verify.
- Curated prices, durations and opening hours are sample estimates; web results still need verification with the venue.
- Dietary filters cover food activities only, and the curated backup has no verified dietary tags. Confirm allergens and certification directly with venues.
- Prototype storage: member tokens, no user accounts, no real-time sync.
- Singapore only.

## Roadmap

- Live public-transport routing instead of straight-line estimates
- Real-time updates while members respond
- Verified dietary tags in the curated fallback
- Splitwise export for the expense ledger
- More cities

## Documentation

- [Deployment guide (Render + Supabase)](docs/DEPLOY.md)
- [Local testing checklist](docs/LOCAL_TEST.md)
- [Changelog](CHANGELOG.md)

## Team

Built by **GroupPlan Team**: Chintala Jaasmitha Lakshmi, Ravi Rashmi Priscilla, Gnanasubramanian Subbulakshmi and Ang Zi Xuen.

## License

[MIT](LICENSE)