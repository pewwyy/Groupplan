# Local checks

Run npm test in the extracted project. The suite runs the application against isolated temporary storage and simulated external services. It includes the following.

- Group creation, joining, private preferences, shared availability, editing, voting, confirmation, and persistence across restarts.
- Three-step navigation, station validation, comparison card rendering and copied backup notices, using JavaScript fixtures.
- Successful AI discovery, cached results, stale search rejection, failed authentication, ordinary service errors and quota responses from Tavily search, extraction, Gemini and the Gemini backup, including model-not-found (404) recovery.
- No shared hour or no qualifying web activity leaves the group in planning. No automatic curated switch occurs for those cases.
- Price and dietary evidence, maximum duration, group fairness, travel estimates, weather summaries and expense rounding.

## Browser walkthrough still to do

1. Run npm start. Verify the footer shows the current version (v1.0.0). Use two different browser profiles to create and join with the share link.
2. Select an afternoon, enter a budget of S$30 and choose Tampines. Navigate back and forward. Confirm selections remain. Save different ratings for the second profile.
3. Give one member no available hours. Run Find outings with AI. Expect a scheduling conflict. Revise to overlapping hours and generate again. A real search uses provider quota.
4. Check the article names, sources, cost, directions and group ratings. On wide screens compare cards across columns. Check that an unknown full price appears as Unknown with a clickable source and budget warning when all other checks pass; known over-budget activities are excluded.
5. Vote for different options to trigger a runoff if two or more exist. Complete the runoff and confirm. Copy the plan. Add a shared expense and check it appears in the other profile.
6. Run npm test for simulated quota responses without draining real credits. For a real quota event check for the amber backup notice and the copied source label.

The local test environment could not reach the app from the separate browser. Browser layout, live API authentication, live weather, physical phones and deployment remain unverified.
