// Hourly availability adapter around the existing, unchanged fairness planner.
const { noteScore } = require('./preference-match');
const { generateOptions: rankOptions, travelMinutes } = require('./planner');
const { startIsSuitable, rankStarts, describeTiming } = require('./suitable-hours');
const { groupNeeds, dietaryFit, DIETS } = require('./dietary');
const {
  buildItinerary,
  normalisePlan,
  isMealStop,
  mealKindAt,
  durationBounds,
  typicalOf,
  placeStop,
} = require('./itinerary');

function dayPart(hour) {
  return hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening';
}

function fitsDuration(outing, start, durationMin) {
  if (!/^\d{2}:00$/.test(start.slot) || !Number.isFinite(durationMin) || durationMin <= 0)
    return false;
  const hour = Number(start.slot.slice(0, 2));
  const blocks = Math.ceil(durationMin / 60);
  if (hour + blocks > 24) return false;
  // A partial final hour still needs the full hourly availability block.
  for (let i = 0; i < blocks; i++) {
    const slot = String(hour + i).padStart(2, '0') + ':00';
    const w = outing.windows.find((w) => w.date === start.date && w.slot === slot);
    if (!w || !outing.members.every((m) => m.preferences?.availability.includes(w.id)))
      return false;
  }
  return true;
}

function generateOptions(outing, activities, maxOptions = 3, plan = null) {
  if (!outing.members.length || !outing.members.every((m) => m.preferences)) {
    return { ok: false, dominant: 'time', message: 'Wait until everyone has saved preferences.' };
  }
  const common = outing.windows
    .filter((w) => outing.members.every((m) => m.preferences.availability.includes(w.id)))
    .sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
  if (!common.length)
    return {
      ok: false,
      dominant: 'time',
      message: "There's no hourly block when everyone is available.",
    };
  const candidates = [],
    review = [];
  const blockers = { time: 0, excluded: 0, budget: 0, travel: 0, hours: 0, dietary: 0 };
  const wanted = normalisePlan(plan);
  const helpers = { fitsDuration, dayPart };
  const needs = groupNeeds(outing);
  for (const a of activities) {
    // Firm dietary needs apply to food venues only; unknown support is not treated as suitable.
    const diet = dietaryFit(a, needs);
    if (!diet.ok) {
      blockers.dietary++;
      continue;
    }
    // Candidates qualify at their shortest sensible visit; the final length is estimated once a start is chosen.
    const probe = { ...a, durationMin: durationBounds(a).lo };
    const fitting = common.filter(
      (w) =>
        a.slots.includes(dayPart(Number(w.slot.slice(0, 2)))) &&
        fitsDuration(outing, w, probe.durationMin)
    );
    if (!fitting.length) {
      blockers.time++;
      continue;
    }
    // Sensible hours per category (meal times, KTV after noon, no midday-heat parks) instead of the earliest shared hour.
    const sensible = fitting.filter((w) =>
      startIsSuitable(probe, Number(w.slot.slice(0, 2)), w.date)
    );
    if (!sensible.length) {
      blockers.hours++;
      continue;
    }
    // When the group wants a meal, a food venue is started in the meal's hours whenever one of its shared hours allows it.
    const mealStarts = wanted.meal
      ? sensible.filter((w) => isMealStop(a, Number(w.slot.slice(0, 2)), wanted.meal))
      : [];
    const starts = rankStarts(a, mealStarts.length ? mealStarts : sensible);
    // The original planner still handles budgets, exclusions, travel, and labels.
    // Pass only valid starts, adapting hourly labels to its activity day-part input.
    const adapted = {
      ...outing,
      windows: starts.map((w) => ({ ...w, slot: dayPart(Number(w.slot.slice(0, 2))) })),
    };
    // Unknown prices can fill the shortlist conditionally; unknown travel under an active limit cannot.
    // Food ranges describe variable spending, not a compulsory ticket. A menu choice below the
    // limit is a conditional fit, not a promise that every meal is affordable.
    const flexibleFood =
      !!a.discovered && a.category === 'food' && Number.isFinite(a.costMin) && a.costMin < a.cost;
    const budgetCheckCost = flexibleFood ? a.costMin : a.cost;
    const knownBudgetConflict = outing.members.some(
      (m) =>
        (Number.isFinite(budgetCheckCost) && budgetCheckCost > m.preferences.budget) ||
        (Number.isFinite(a.costFloor) && a.costFloor > m.preferences.budget)
    );
    const conditionalBudget =
      (!Number.isFinite(a.cost) && !!a.discovered && !!a.sourceUrl) ||
      (flexibleFood && outing.members.some((m) => a.cost > m.preferences.budget));
    const knownTravelConflict = outing.members.some(
      (m) =>
        m.preferences.maxTravel > 0 &&
        travelMinutes(m.preferences.startArea, a) !== null &&
        travelMinutes(m.preferences.startArea, a) > m.preferences.maxTravel
    );
    const excluded = outing.members.some((m) => m.preferences.exclusions.includes(a.category));
    if (knownBudgetConflict || knownTravelConflict || excluded) {
      if (knownBudgetConflict) blockers.budget++;
      if (knownTravelConflict) blockers.travel++;
      if (excluded) blockers.excluded++;
      continue;
    }
    const missing = [];
    if (!Number.isFinite(a.cost) && !conditionalBudget) {
      blockers.budget++;
      missing.push('Full per-person cost is unknown; budget fit cannot be checked.');
    }
    if (
      outing.members.some(
        (m) => m.preferences.maxTravel > 0 && travelMinutes(m.preferences.startArea, a) === null
      )
    ) {
      blockers.travel++;
      missing.push('Travel estimate is unavailable for at least one active travel limit.');
    }
    if (missing.length) {
      if (a.discovered)
        review.push({
          ...a,
          warnings: [
            ...missing,
            ...(!Number.isFinite(a.cost)
              ? ['Full per-person cost is unknown; budget fit cannot be checked.']
              : []),
            ...(a.warnings || []),
          ],
        });
      continue;
    }
    // Only bypass the price gate for a source-backed unknown price, after all real limits
    // (including a known minimum) were checked above. Never mutate or display a made-up cost.
    const rankActivity = conditionalBudget
      ? { ...a, cost: flexibleFood ? a.costMin : (a.costFloor ?? 0) }
      : a;
    const result = rankOptions(adapted, [rankActivity], 1);
    if (!result.ok) {
      if (result.dominant in blockers) blockers[result.dominant]++;
      continue;
    }
    const option = result.options[0];
    const scores = outing.members.map((m) => m.preferences.ratings[a.category]);
    const budgetNote = conditionalBudget
      ? !Number.isFinite(a.cost)
        ? 'Price unknown — budget fit is not verified. Check the venue link before booking.'
        : 'Some estimated meal choices may fit; higher-priced choices may exceed a member’s limit. Check the menu and stay within budget.'
      : null;
    candidates.push({
      ...option,
      conditionalBudget,
      budgetNote,
      unverifiedChecks: [
        ...(option.unverifiedChecks || []),
        ...(conditionalBudget ? ['budget fit'] : []),
      ],
      explanation: (budgetNote ? budgetNote + ' ' : '') + option.explanation,
      dietNotes: diet.notes,
      timingNote: describeTiming(a),
      noteMatch: noteScore(outing, a),
      avg: scores.reduce((a, b) => a + b, 0) / scores.length,
      activity: a,
    });
  }
  // Meal-only venues (saved food places added to the pool) can be suggested as the meal but never as an activity.
  if (!candidates.some((c) => !c.activity.mealOnly)) {
    const dominant = Object.keys(blockers).sort((a, b) => blockers[b] - blockers[a])[0];
    return {
      ok: false,
      dominant,
      review,
      message: activities.length
        ? 'No candidate could be shown to fit the group’s firm constraints using the available information.'
        : 'No source-backed activity candidates were returned.',
      detail:
        'Primary rejection counts: ' +
        Object.entries(blockers)
          .map(([key, count]) => key + ': ' + count)
          .join(', ') +
        (blockers.dietary
          ? '. Dietary needs (' +
            needs.map((d) => DIETS[d]).join(', ') +
            ') removed ' +
            blockers.dietary +
            ' food venue(s) that could not be shown to meet them.'
          : '') +
        (blockers.hours
          ? '. ' +
            blockers.hours +
            ' activity(ies) have no suitable start time in your shared hours (for example meals at meal times, parks outside midday heat).'
          : ''),
    };
  }
  const compare = (a, b) =>
    Number(a.conditionalBudget) - Number(b.conditionalBudget) ||
    b.min - a.min ||
    b.avg - a.avg ||
    b.noteMatch - a.noteMatch ||
    (Number.isFinite(a.activity.cost) ? a.activity.cost : Infinity) -
      (Number.isFinite(b.activity.cost) ? b.activity.cost : Infinity) ||
    a.activity.id.localeCompare(b.activity.id, 'en', { numeric: true });
  candidates.sort(compare);
  const mains = candidates.filter((c) => !c.activity.mealOnly);
  // Estimate each candidate's length at its chosen start, then chain extra stops and check the meal.
  const stopsPerDay = wanted.mode === 'same-day' ? wanted.stops + (wanted.meal ? 1 : 0) : 1;
  for (const c of mains) {
    const start = outing.windows.find((w) => w.id === c.windowId);
    const placed = placeStop(
      outing,
      c.activity,
      start.date,
      Number(start.slot.slice(0, 2)),
      stopsPerDay,
      helpers
    );
    // The start was validated at the shortest visit, so a placement always exists.
    c.mainActivity = placed.activity;
    const items =
      wanted.stops > 1 || wanted.meal
        ? buildItinerary(outing, { ...c, activity: placed.activity }, candidates, wanted, helpers)
        : [{ activity: placed.activity, window: start, legMin: null }];
    c.items = items;
    c.mealOk =
      !wanted.meal ||
      items.some((i) => isMealStop(i.activity, Number(i.window.slot.slice(0, 2)), wanted.meal));
  }
  // A requested meal wins over ranking; if no candidate can include one, show the rest with a clear note.
  const mealPool = wanted.meal ? mains.filter((c) => c.mealOk) : mains;
  const mealMissing = !!wanted.meal && !mealPool.length;
  const rest = (mealMissing ? mains : mealPool).slice(),
    picked = [],
    categories = new Set();
  while (picked.length < maxOptions && rest.length) {
    const choice =
      rest.find(
        (c) =>
          c.conditionalBudget === rest[0].conditionalBudget &&
          c.min === rest[0].min &&
          c.avg === rest[0].avg &&
          c.noteMatch === rest[0].noteMatch &&
          !categories.has(c.activity.category)
      ) || rest[0];
    picked.push(choice);
    categories.add(choice.activity.category);
    rest.splice(rest.indexOf(choice), 1);
  }
  const options = picked.sort(compare).map((c, i) => {
    const { activity, items, mainActivity, mealOk, ...o } = c;
    const option = {
      ...o,
      id: 'o' + (i + 1),
      avg: Math.round(o.avg * 10) / 10,
      activity: mainActivity,
      explanation:
        (o.noteMatch
          ? 'Activity information overlaps interests from ' +
            o.noteMatch +
            ' member(s); suitability still needs checking. '
          : '') +
        o.explanation.replace(
          'availability.',
          'continuous activity availability (travel time is checked separately as an estimate).'
        ),
    };
    const mealStop =
      wanted.meal &&
      items.find((it) => isMealStop(it.activity, Number(it.window.slot.slice(0, 2)), wanted.meal));
    // Lunch or dinner follows from when the meal stop actually falls; a meal added to the outing is a suggestion near the activities.
    const kindOf = (it) => it.mealKind || mealKindAt(Number(it.window.slot.slice(0, 2))) || 'meal';
    if (wanted.meal)
      option.mealNote = !mealStop
        ? `No meal venue could be fitted into everyone’s shared hours, budget and travel limits, so this option has no meal.`
        : mealStop.addedMeal
          ? `Suggested ${kindOf(mealStop)}${mealStop.nearTo ? ` near ${mealStop.nearTo}` : ''}: ${mealStop.activity.name}${Number.isFinite(mealStop.nearMin) ? ` (about ${mealStop.nearMin} min away)` : ''}.`
          : `Includes ${kindOf(mealStop)}: ${mealStop.activity.name}.`;
    if (items.length > 1) {
      option.itinerary = items.map((it) => ({
        activityId: it.activity.id,
        windowId: it.window.id,
        legMin: it.legMin,
        activity: it.activity,
        ...(wanted.meal && isMealStop(it.activity, Number(it.window.slot.slice(0, 2)), wanted.meal)
          ? {
              mealKind: kindOf(it),
              addedMeal: !!it.addedMeal,
              nearTo: it.nearTo || null,
              nearMin: it.nearMin ?? null,
            }
          : {}),
      }));
      option.itineraryMode = wanted.mode;
    }
    const placedActivities = items.filter((it) => !it.addedMeal).length;
    if (wanted.stops > 1 && placedActivities < wanted.stops)
      option.itineraryNote =
        placedActivities > 1
          ? `Only ${placedActivities} of ${wanted.stops} stops could be chained within everyone's availability, budget and travel limits.`
          : `No extra stops could be added within everyone's availability, budget and travel limits, so this is a single activity.`;
    return option;
  });
  return { ok: true, review, options };
}
module.exports = { generateOptions, fitsDuration, dayPart };
