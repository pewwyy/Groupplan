# GroupPlan: slice 1

One person creates an outing, a friend joins through its link, submits preferences, and the organiser sees that they have responded.

## How it fits together

| Part | What it does | Where it lives |
| --- | --- | --- |
| Frontend | Shows the screens, forms, availability choices, and buttons | `public/index.html` |
| Backend | Creates groups, saves responses, calculates recommendations, and handles votes | `server.js` (groups and responses done; recommendations and votes come next) |
| Database | Stores outings, preferences, activities, and votes | `data.json` for now (outings and preferences); swap for Firebase/Supabase later |
| VS Code | Where everyone writes and edits the code | Open the `groupplan` folder and run `node server.js` in the terminal |

## Run it
Needs Node 18+. No `npm install` required.

    node server.js          # then open http://localhost:3000

To test with a friend's phone, use the same Wi-Fi and open `http://<your-laptop-ip>:3000`,
or tunnel it (`npx localtunnel --port 3000` or ngrok) and open the public URL.
The invite link is built from whatever URL you opened.

## Files
- `server.js`: tiny API + static server. Data lives in memory and `data.json` (swap for Firebase/Supabase later).
- `public/index.html`: the whole mobile-first UI (home, create, join, lobby, preferences).

## API
- `POST /api/outings` creates an outing, returns `{code, memberId}`
- `GET  /api/outings/:code?me=<memberId>` reads an outing; other members' preferences are never returned
- `POST /api/outings/:code/join` joins, returns `{memberId}`
- `PUT  /api/outings/:code/preferences` saves or edits your preferences

## Privacy rule already built in
Other members only see who has responded, never budgets or start areas.

## Next slices
1. Organiser "Generate options" button, enabled when everyone has responded
2. Curated Singapore activity dataset + fairness scoring (lowest individual score first, average as tiebreak)
3. Voting and the confirmed plan
4. "No suitable options" state
