# Changelog

All notable changes to GroupPlan. Versions before 1.0.0 were internal prototype builds (v0.14 to v14.7).

## 1.0.0

First public release. Repository cleanup: new README, MIT license, CI workflow, Prettier formatting, `docs/` folder, version labels reset. No behaviour changes.

## Prototype history

### v0.14

AI-first, quota-only curated fallback. Mobile swipe comparisons and navigation, WhatsApp and Google Calendar links. Curated prices remain sample estimates. Live source accuracy and mobile rendering require manual verification.

### v0.14.1 pricing patch

Based directly on v0.14; the AI providers and Tavily are unchanged. Targeted price/alternative searches, evidence-backed meal ranges, Unknown price with source links, and conditional budget warnings.

### v14.4 – better prices from official websites

When a promising venue still has an unknown price, the app now finds the venue's own website, searches inside that site for ticket/menu pages, reads those pages in full and lets the AI re-check the price. For up to four venues per search this adds about one or two extra Tavily searches each plus one page-extraction call. Price rules are unchanged (adult/standard per-person price with a verbatim quote), but the matcher now also accepts wording like "Adult $18", "general admission" and "entry fee". Venues whose price still cannot be confirmed stay labelled Unknown.

### v14.5 – itineraries and multi-day outings

The organiser now picks an **Outing format** before "Find outings with AI":

- **One activity** (as before).
- **Same day, 2 or 3 activities in a row.** Each stop starts after the previous one ends plus the estimated travel between venues (hops over 45 minutes and waits over 3 hours are rejected). Each stop must be a sensible time for its type (meals at meal times, parks outside midday heat).
- **2 or 3 days, one activity per day**, on dates when everyone is free (needs that many offered dates).

Every stop passes the same checks as a single option (everyone's availability, exclusions, dietary needs, travel limit). The stops' prices are added up per person and must fit the lowest budget. Only stops with a verified price are chained, so unknown prices are never added silently. The group votes on whole itineraries; the confirmed plan lists every stop with its own calendar and map links. Logic: `itinerary.js`.

### Meal: just "meal or no meal", timed and placed near the activities

- **One simple choice.** Members answer _No meal_ or _Include a meal_. Older saved answers of lunch or dinner are read as "meal" (and saved as `meal` the next time preferences are stored).
- **Lunch or dinner is chosen from the timing.** A meal is added when at least half the group asks for one. The app tries lunch (starts 11:00–14:00) and dinner (17:00–20:00) around the day's activities and takes the one whose usual time (12:00 / 18:00) is closest to the middle of that day's activities, as long as a venue can be fitted without overlapping a stop or travel time. A morning outing gets lunch, an evening one dinner, and a long day can get either depending on when each activity falls. If an activity already is a meal, nothing extra is added.
- **The suggested meal is near the activity.** Among the food venues that pass the group's checks (availability, dietary needs, budget, travel limits), the one with the shortest estimated travel to the stops before and after it is preferred, then the group's ratings. A meal stop more than 45 minutes' travel from a neighbouring stop is never suggested. Cards label it, e.g. _suggested dinner_ with "chosen to be near <activity> (about 15 min away)", and the option note reads "Suggested dinner near <activity>: <venue>". Distances are straight-line estimates, not live routes. Logic: `itinerary.js` (`groupPlan`, `addMeal`).
- **Why a meal was sometimes missing in web mode.** Web discovery only returns the few venues a search happens to find, and food venues without a stated area or price cannot be placed. When the group wants a meal, the saved food list (known prices and coordinates) now joins the pool as _meal-only_ suggestions, picked by distance to the activity. They are never offered as the main or an extra activity. Only venues that really count as a meal qualify (breakfast, cafe and dessert places do not), and the group's dietary needs, budget and 45-minute hop limit still apply.

### v14.6 – Gemini first, group-chosen activity count and meal, estimated lengths, free public places

- **AI providers.** Gemini is the main provider (see the v14.7 note below for the backup).
- **Maximum activity duration is gone.** Each member now answers two questions: _how many activities they would like_ (1–3) and _whether to include lunch or dinner_. Older saved preferences without these answers count as 1 activity and no meal; any old duration value is ignored.
- **How the group's answers combine.** The group gets the **smallest** number of activities anyone chose. A meal is added when **at least half** the group asks for one (lunch if lunch and dinner tie). The meal is an extra, separately timed stop on top of the chosen activities: lunch starts 11:00–14:00 and dinner 17:00–20:00, placed before, between or after the activities with travel time and no overlap. If one of the activities already is that meal, nothing extra is added. Breakfast and cafe/dessert venues do not count as a meal. If anyone rules out food, no meal is added and the organiser sees why. If no option can include the meal, options are still shown with a note. The organiser now only chooses the layout: stops in a row on one day, or one per day (needs at least as many offered dates as activities).
- **Estimated lengths.** The app sets each activity's length from three things: the group's shared free time that day (minus travel between stops), how many activities share that time, and the group's average rating of the activity's category. The venue's usual visit length is the anchor: an activity can run from two thirds to one and a half times that (never under 30 or over 240 minutes). A category rated 3 gets about the usual length, a better-liked one stretches, a less-liked one stays short, and tight free time or more stops shrink each stop down to its minimum. Lengths are in 15-minute steps, and every card shows a short "Estimated from…" note. These are planning estimates, not verified session lengths.
- **Free public places.** Gemini now returns a `publicFree` flag for outdoors places that are well known to be free (public parks, Botanic Gardens grounds, the Supertree Grove light show…). When no source gives a price, such a place shows **Free (public place)** with a note that the free entry comes from the AI's general knowledge, not a retrieved source, and that paid attractions inside may still charge. Ticketed, indoor and food venues are never marked free this way.

### v14.7 – Gemini backup instead of Groq, and Gemini 404 handling

- **Backup is Gemini too.** Groq is removed. Set `GEMINI_API_KEY` (main) and, optionally, `GEMINI_API_KEY_BACKUP` (a key from another Google project/account, so it has its own quota). The backup uses `GEMINI_BACKUP_MODEL`. With no backup key it retries the main key on the backup model, which still helps when one model is out of quota or unavailable. Your `.env` now has an empty `GEMINI_API_KEY_BACKUP=`: paste the second key there.
- **404 NOT_FOUND handling.** A 404 means the model name, API version or URL does not exist (not quota, which is 429, and not the key, which is 401/403). The old default `gemini-2.5-flash` is deprecated and Google restricts 2.5 models to accounts that used them before, so the defaults are now `gemini-3.5-flash-lite` (main) and `gemini-3.6-flash` (backup). The app also: (1) cleans the configured name (spaces, quotes, a `models/` prefix); (2) on a 404 asks Gemini's models list which models the key can use, picks a current stable one (`gemini-3.5-flash-lite`, `gemini-3.6-flash`, `gemini-3.8-flash`… in that order of preference), retries once and remembers it until restart; (3) shows a note naming the model to set in `.env`; (4) if no replacement can be found, falls through to the backup route. The endpoint stays on `/v1beta/openai/chat/completions`, which is the correct version for these models. Provider error text is never shown to users.
- **No `temperature`.** Gemini 3.5 Flash-Lite and 3.6 Flash ignore temperature/top_p/top_k and later models reject them with HTTP 400, so the app no longer sends them.
- Check model IDs against Google AI Studio's deprecations page every few months; they change.
