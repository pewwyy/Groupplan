# GroupPlan: Render + Supabase deployment

GroupPlan v1.0.0 supports hosting on Render with Supabase persistence (local runs use a JSON file). No dependencies to install at runtime beyond Node.js 22+. Gemini (main) / a second Gemini route (backup) and Tavily behaviour and hourly availability are retained.

## Step 1 — Supabase project and table

1. Open your Supabase dashboard. Create a dedicated GroupPlan project, or use an appropriate existing project. Wait until it is ready.
2. Open SQL Editor → New query.
3. Paste the contents of `supabase-setup.sql` from this package and run it once.
4. Confirm the `groupplan_state` table appears. It stores the prototype's saved state in a JSON column with a version counter.

The SQL enables row-level security, removes browser-role access, and grants only the service_role access needed by the backend. Do not add public read/write policies or disable RLS. Existing unrelated tables are not modified.

## Step 2 — Find the URL and server key privately

In the Supabase project's connection/API settings, find:

- **Project URL**, typically `https://PROJECT_REF.supabase.co`.
- **Secret API key**, beginning `sb_secret_...`, under Settings → API Keys. Use a backend-only secret, not the publishable/anon key.

A legacy JWT service_role key is also supported via SUPABASE_SERVICE_ROLE_KEY, but the newer secret key is preferred. Neither type belongs in the browser, GitHub or screenshots. You do not need the database password or a personal Supabase access token for this app.

## Step 3 — Push the source to your team's GitHub repository

Push this repository to GitHub. Commit and push. The repository root should contain package.json, server.js and storage.js, plus public/ and other project files. If the app is in a subfolder, remember that path for Render's Root Directory.

Do not commit .env, data.json, or real keys. The included .gitignore excludes them. Do not use the old Render project code with these environment variables: it has no database adapter.

## Step 4 — Create the Render web service

In Render:

1. New → **Web Service** (not Static Site).
2. Connect the team GitHub repository and correct branch.
3. Runtime: Node. Choose an available region suitable for your team.
4. Root Directory: leave blank if server.js and package.json are at repository root; otherwise select the app subfolder.
5. Build command: `npm install --omit=dev`.
6. Start command: `npm start`.
7. Instance type: Free if you want the free setup.
8. Health check path: `/healthz`.

`.node-version` pins Node 22. No custom domain or persistent Render disk is needed; Supabase stores the data. Render supplies PORT; do not copy PORT=3000 from your local .env into Render's settings.

## Step 5 — Add Render environment variables

Add these in Render's Environment section. Enter real keys privately in the dashboard.

| Variable              | Value                                                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GEMINI_API_KEY        | Your Gemini key. Main AI provider                                                                                                                                             |
| TAVILY_API_KEY        | Your Tavily key                                                                                                                                                               |
| GEMINI_API_KEY_BACKUP | Optional. A second Gemini key (ideally another Google project) used when the main call is out of credits or fails. Leave empty to retry with the main key on the backup model |
| GEMINI_MODEL          | gemini-3.5-flash-lite, or another current Gemini model ID (no `models/` prefix). Retired names cause HTTP 404                                                                 |
| GEMINI_BACKUP_MODEL   | gemini-3.6-flash, or another current Gemini model ID used by the backup route                                                                                                 |
| SUPABASE_URL          | Your Supabase project URL                                                                                                                                                     |
| SUPABASE_SECRET_KEY   | Your private sb_secret_... server key                                                                                                                                         |

Do not upload a .env file to GitHub. Render automatically exposes its environment settings to the backend. This version refuses to start on Render without Supabase configured, to avoid silently using temporary disk.

## Step 6 — Deploy and check persistence

1. Create/deploy the web service. Check logs for startup; it loads database state before listening for requests.
2. Open the Render HTTPS URL and confirm the footer says **GroupPlan v1.0.0**.
3. Create a new outing on the hosted website. Share the invitation copied from that hosted page (not a localhost link).
4. Have another person join on a phone, save preferences and check the heat map. Generate, vote and choose a plan.
5. Restart the Render service. Reopen the same hosted invitation; the outing and votes should remain.
6. Check Supabase's groupplan_state row to confirm it contains the outing, without sharing screenshots of private saved preferences or member tokens.

A free Render service may sleep and take time to wake. That no longer deletes Supabase data. Free provider usage allowances and database project availability still apply; keep the Supabase project active before judging.

## Local testing

Without Supabase environment variables, `node server.js` uses local data.json as before. To test the hosted storage locally, add SUPABASE_URL and SUPABASE_SECRET_KEY to your private .env. Use a separate Supabase project for local tests if the hosted app is live.

Keep one live server connected to a given state row. This hackathon prototype persists a single versioned JSON snapshot, not normalized per-user tables. Version checks prevent an older server from overwriting newer state; if another server changes the row, the stale server stops accepting API requests and must restart to reload. It is not intended for multiple replicas or simultaneous local-and-hosted writers sharing one row.

Cloud mode never automatically imports data.json into Supabase. Create fresh hosted outings. Localhost browser sessions and links also do not automatically transfer to a different domain.

## Errors

- **Table not found:** run supabase-setup.sql in the correct project and ensure the Data API exposes the public schema.
- **Access denied:** check SUPABASE_URL, the server-only secret and table grants. Do not fix this by adding public policies.
- **Cannot reach Supabase:** check that the project is available and not paused.
- **Another server changed state:** stop the other copy or separate the projects; restart the stale service.
- **Storage paused/unavailable:** the app did not report the failed write as saved. Restart after correcting the database problem to reload committed data.
- **Outing not found:** create a new hosted outing, or check that you're opening the right service and Supabase project.

## Automated validation

Run `npm test`. Tests use local or simulated storage/provider responses and do not consume API quotas. They cover saved-state reloads, serialized database writes, version conflicts, redacted failures, refusing unsafe Render configuration, and the existing recommendation/voting flows. Actual connectivity, SQL permissions and the public site must be checked with your own account during deployment.

## Official references

- https://render.com/docs/deploy-node-express-app
- https://render.com/docs/free
- https://supabase.com/docs/guides/getting-started/api-keys
- https://supabase.com/docs/guides/api/securing-your-api
