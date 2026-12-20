// Chains extra stops onto a chosen option to make a short itinerary.
//   same-day : stops follow each other on the main stop's date, with travel time between venues.
//   multi-day: one stop per date, on dates when everyone is free.
// Every stop must pass the same group checks as a single option (they all come from the candidate pool),
// the stops' known prices must fit inside the lowest member budget, and unknown prices are never added.
//
// Group choices and estimated lengths live here too:
//   groupPlan        : turns each member's "how many activities" and "meal or no meal" answers into one plan.
//   estimateDuration : a stop's length comes from the group's shared free time, how many stops share it and the
//                      group's rating of that category. Nobody types a maximum length any more.
const { startIsSuitable, rankStarts, timingProfile } = require('./suitable-hours');

const MAX_STOPS = 3;
const MAX_GAP_HOURS = 3; // longest wait between two same-day stops
const MAX_LEG_MIN = 45; // longest estimated hop between two same-day venues
const pad = (h) => String(h).padStart(2, '0') + ':00';
const STEP = 15; // durations are estimated in 15-minute steps
const TRAVEL_ALLOWANCE = 20; // minutes of free time reserved per hop when stops share a day
const MEAL_HOURS = { lunch: [11, 14], dinner: [17, 20] }; // start-hour ranges, same as the food timing rules
const MEAL_KINDS = Object.keys(MEAL_HOURS);
// 'meal' means "a meal, lunch or dinner decided by the outing's timing". 'lunch' / 'dinner' are still accepted
// (older saved preferences, and callers that want one specific meal).
const MEALS = ['meal', ...MEAL_KINDS];
const MEAL_IDEAL = { lunch: 12, dinner: 18 };
// Which meal an hour belongs to, or null between meal times.
const mealKindAt = (hour) =>
  MEAL_KINDS.find((k) => hour >= MEAL_HOURS[k][0] && hour <= MEAL_HOURS[k][1]) || null;
const floorStep = (m) => Math.floor(m / STEP) * STEP;
const roundStep = (m) => Math.round(m / STEP) * STEP;

// ---- group plan -------------------------------------------------------------------------------------------
// Activities: the smallest number anyone asked for (nobody is given more outings than they wanted).
// Meal: members only say meal or no meal. It is included when at least half the group asks for one; whether it is
// lunch or dinner is decided later from the outing's timing. The meal is an extra, separately timed stop placed near
// the activities; anyone ruling out food means no meal can be added.
function memberStops(p) {
  const n = Math.floor(Number(p && p.activityCount));
  return n >= 1 ? Math.min(MAX_STOPS, n) : 1;
}
function groupPlan(outing, mode = 'same-day') {
  const members = (outing.members || []).filter((m) => m.preferences);
  const stops = members.length ? Math.min(...members.map((m) => memberStops(m.preferences))) : 1;
  const asking = members.filter((m) => MEALS.includes(m.preferences.meal)).length; // legacy 'lunch' / 'dinner' count as "meal"
  let meal = null,
    mealNote = null;
  if (asking && asking * 2 >= members.length) {
    if (members.some((m) => (m.preferences.exclusions || []).includes('food')))
      mealNote = 'Someone ruled out food, so no meal was added.';
    else meal = 'meal';
  }
  const dates = new Set((outing.windows || []).map((w) => w.date)).size;
  return {
    stops,
    mode: mode === 'multi-day' && stops > 1 && dates >= stops ? 'multi-day' : 'same-day',
    meal,
    mealNote,
  };
}

// A stop counts as the meal when it is a real food venue (not breakfast or a cafe stop) starting in a meal's hours
// (either lunch or dinner hours for the generic 'meal').
function isMealStop(a, hour, meal) {
  if (!meal || !a || a.category !== 'food' || !MEALS.includes(meal)) return false;
  const kinds = meal === 'meal' ? MEAL_KINDS : [meal];
  return (
    kinds.some((k) => hour >= MEAL_HOURS[k][0] && hour <= MEAL_HOURS[k][1]) &&
    !/^(Breakfast|Cafe)/.test(timingProfile(a).name)
  );
}

// ---- estimated durations ----------------------------------------------------------------------------------
// typicalMin is the venue's usual visit (the source/AI suggestion). The estimate may flex around it.
const typicalOf = (a) => Number(a.typicalMin ?? a.durationMin) || 90;
function durationBounds(a) {
  const t = typicalOf(a);
  const lo = Math.max(30, roundStep((t * 2) / 3)),
    hi = Math.min(240, Math.max(lo, roundStep(t * 1.5)));
  return { lo, hi };
}
const commonWindows = (outing) =>
  outing.windows.filter((w) =>
    outing.members.every((m) => m.preferences.availability.includes(w.id))
  );
// Shared free minutes on a date from a start hour onward.
function freeMinutesFrom(outing, date, hour) {
  return (
    commonWindows(outing).filter((w) => w.date === date && Number(w.slot.slice(0, 2)) >= hour)
      .length * 60
  );
}
const categoryAverage = (outing, category) =>
  outing.members.reduce((s, m) => s + (m.preferences.ratings[category] ?? 3), 0) /
  outing.members.length;
function referenceAverage(outing) {
  const cats = ['food', 'outdoors', 'games', 'arts', 'sports'].filter((c) =>
    outing.members.every((m) => !(m.preferences.exclusions || []).includes(c))
  );
  return cats.length ? cats.reduce((s, c) => s + categoryAverage(outing, c), 0) / cats.length : 3;
}
// stopsLeft = this stop plus the stops still to come on the same day (1 when every stop has its own day).
//   cap    : the group's rating decides how far above the minimum the stop may stretch (rated 3 = the typical visit).
//   share  : free time left that day (minus travel), split between the remaining stops in proportion to ratings.
function estimateDuration(outing, a, { date, hour, stopsLeft = 1 }) {
  const { lo, hi } = durationBounds(a);
  const w = categoryAverage(outing, a.category),
    ref = referenceAverage(outing);
  const cap = floorStep(lo + (hi - lo) * Math.min(1, Math.max(0, (w - 1) / 4)));
  const free = freeMinutesFrom(outing, date, hour) - Math.max(0, stopsLeft - 1) * TRAVEL_ALLOWANCE;
  const share = (free * w) / (w + Math.max(0, stopsLeft - 1) * ref);
  return {
    lo,
    target: Math.max(lo, Math.min(cap, floorStep(share))),
    freeMin: Math.max(0, free + Math.max(0, stopsLeft - 1) * TRAVEL_ALLOWANCE),
    stopsLeft,
  };
}
const hoursText = (m) => (m % 60 ? (m / 60).toFixed(1).replace(/\.0$/, '') : String(m / 60)) + ' h';
function durationNote(est) {
  return `Estimated from about ${hoursText(est.freeMin)} of shared free time that day${est.stopsLeft > 1 ? `, split across ${est.stopsLeft} activities,` : ''} and the group’s ratings.`;
}
// Places one stop: the longest estimate (down to the minimum) that still passes availability and timing checks.
// Returns {window, activity} with durationMin set to the estimate, or null if even the minimum does not fit.
function placeStop(outing, a, date, hour, stopsLeft, { fitsDuration, dayPart }, accept = null) {
  const window = outing.windows.find((w) => w.date === date && w.slot === pad(hour));
  if (!window || !a.slots.includes(dayPart(hour))) return null;
  const est = estimateDuration(outing, a, { date, hour, stopsLeft });
  for (let d = est.target; d >= est.lo; d -= STEP) {
    const activity = {
      ...a,
      durationMin: d,
      typicalMin: typicalOf(a),
      durationEstimated: true,
      durationNote: durationNote(est),
    };
    if (
      fitsDuration(outing, window, d) &&
      startIsSuitable(activity, hour, date) &&
      (!accept || accept(window, activity))
    )
      return { window, activity };
  }
  return null;
}

// Distance-based hop estimate between two venues, same formula family as the home-to-venue estimate.
function legMinutes(a, b) {
  if (![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return null;
  const rad = (d) => (d * Math.PI) / 180;
  const k =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  const km = 12742 * Math.asin(Math.sqrt(Math.min(1, k)));
  return Math.max(10, Math.round((10 + km * 2.8) / 5) * 5);
}

function normalisePlan(plan) {
  const stops = Math.min(MAX_STOPS, Math.max(1, Math.floor(Number(plan && plan.stops)) || 1));
  const mode = plan && plan.mode === 'multi-day' ? 'multi-day' : 'same-day';
  const meal = plan && MEALS.includes(plan.meal) ? plan.meal : null;
  return { stops, mode, meal };
}

// main: a candidate ({activity, windowId, min, avg}) whose activity already carries its estimated length;
// pool: all candidates that passed the group's firm checks (their activities carry the typical length).
// Returns items sorted by time: [{activity, window, legMin}]. A single item means nothing could be chained.
// A wanted meal is an extra, separately timed stop (lunch 11:00-14:00, dinner 17:00-20:00 starts) placed before, between
// or after the activities, at a venue close to them. Lunch or dinner is chosen from the activities' timing. It is
// skipped when one of the activities already is a meal.
function buildItinerary(outing, main, pool, plan, helpers) {
  const { stops, mode, meal } = normalisePlan(plan);
  const mainWindow = outing.windows.find((w) => w.id === main.windowId);
  const items = [{ activity: main.activity, window: mainWindow, legMin: null }];
  if (!mainWindow) return items;

  const budget = Math.min(...outing.members.map((m) => m.preferences.budget));
  const spent = () =>
    items.reduce((sum, i) => sum + (Number.isFinite(i.activity.cost) ? i.activity.cost : 0), 0);
  const hourOf = (w) => Number(w.slot.slice(0, 2));
  const hasMeal = () => items.some((i) => isMealStop(i.activity, hourOf(i.window), meal));
  const commonDates = [...new Set(commonWindows(outing).map((w) => w.date))].sort();

  while (stops > 1 && items.length < stops) {
    const usedIds = new Set(items.map((i) => i.activity.id));
    const usedCategories = new Set(items.map((i) => i.activity.category));
    const last = items[items.length - 1];
    const lastHour = hourOf(last.window);
    // The meal (if still needed) shares the day's free time too.
    const stopsLeft = mode === 'same-day' ? stops - items.length + (meal && !hasMeal() ? 1 : 0) : 1;
    let best = null;
    for (const c of pool) {
      const a = c.activity;
      // Only verified prices are chained, so the combined budget check is real.
      if (
        a.mealOnly ||
        usedIds.has(a.id) ||
        !Number.isFinite(a.cost) ||
        c.conditionalBudget ||
        spent() + a.cost > budget
      )
        continue;
      let placement = null;
      if (mode === 'same-day') {
        const leg = legMinutes(last.activity, a);
        if (leg === null || leg > MAX_LEG_MIN) continue;
        const earliest = Math.ceil((lastHour * 60 + last.activity.durationMin + leg) / 60);
        for (let h = earliest; h <= Math.min(23, earliest + MAX_GAP_HOURS) && !placement; h++) {
          const placed = placeStop(outing, a, last.window.date, h, stopsLeft, helpers);
          if (placed) placement = { ...placed, legMin: leg };
        }
      } else {
        const usedDates = new Set(items.map((i) => i.window.date));
        for (const date of commonDates.filter((d) => !usedDates.has(d))) {
          for (const w of rankStarts(
            a,
            outing.windows.filter((x) => x.date === date)
          )) {
            const placed = placeStop(outing, a, date, hourOf(w), 1, helpers);
            if (placed) {
              placement = { ...placed, legMin: null };
              break;
            }
          }
          if (placement) break;
        }
      }
      if (!placement) continue;
      const rank = [
        usedCategories.has(a.category) ? 1 : 0,
        -c.min,
        -c.avg,
        placement.window.date,
        hourOf(placement.window),
        a.cost,
        a.id,
      ];
      if (!best || compareRank(rank, best.rank) < 0) best = { placement, rank };
    }
    if (!best) break;
    items.push(best.placement);
    items.sort((x, y) =>
      (x.window.date + x.window.slot).localeCompare(y.window.date + y.window.slot)
    );
  }
  if (meal && !hasMeal()) addMeal(outing, items, pool, meal, helpers, budget);
  return items;
}

// Adds one meal stop in meal hours on a day the itinerary already uses. It must not overlap a neighbouring stop and
// must leave the estimated travel time to it. Food venues whose price is only source-backed (not verified) are
// allowed here, because a meal is a spending range; the card still says the price is not verified.
//
// Which meal: for the generic 'meal' both lunch and dinner are tried and the one whose usual time (12:00 / 18:00)
// is closest to the middle of that day's activities wins, as long as a venue can be fitted. Which venue: the one
// closest to the stops it sits between (estimated travel before and after), then the group's ratings.
function mealFit(day, a, h, act) {
  const hourOf = (w) => Number(w.slot.slice(0, 2));
  const start = h * 60,
    end = start + act.durationMin;
  let before = null,
    after = null;
  for (const n of day) {
    const ns = hourOf(n.window) * 60,
      ne = ns + n.activity.durationMin,
      leg = legMinutes(n.activity, a);
    if (leg === null) return null;
    if (start >= ne) {
      if (start < ne + leg) return null;
      if (!before || ne > before.at) before = { n, leg, at: ne };
    } else if (end <= ns) {
      if (end + leg > ns) return null;
      if (!after || ns < after.at) after = { n, leg, at: ns };
    } else return null;
  }
  // The meal has to be close to the stops it sits next to, like any other hop in the itinerary.
  if ((before && before.leg > MAX_LEG_MIN) || (after && after.leg > MAX_LEG_MIN)) return null;
  const near = before || after;
  return {
    legSum: (before ? before.leg : 0) + (after ? after.leg : 0),
    near: near ? near.n.activity.name : null,
    nearMin: near ? near.leg : null,
  };
}
function addMeal(outing, items, pool, meal, helpers, budget) {
  const hourOf = (w) => Number(w.slot.slice(0, 2));
  const spent = items.reduce(
    (sum, i) => sum + (Number.isFinite(i.activity.cost) ? i.activity.cost : 0),
    0
  );
  const usedIds = new Set(items.map((i) => i.activity.id));
  const dates = [...new Set(items.map((i) => i.window.date))];
  const kinds = meal === 'meal' ? MEAL_KINDS : [meal];
  let best = null;
  for (const c of pool) {
    const a = c.activity;
    if (usedIds.has(a.id) || a.category !== 'food') continue;
    const price = c.conditionalBudget && Number.isFinite(a.costMin) ? a.costMin : a.cost;
    if (Number.isFinite(price) ? spent + price > budget : !c.conditionalBudget) continue;
    for (const date of dates) {
      const day = items.filter((i) => i.window.date === date);
      const mid =
        day.reduce(
          (s, n) => s + hourOf(n.window) * 60 + (hourOf(n.window) * 60 + n.activity.durationMin),
          0
        ) /
        (2 * day.length);
      for (const kind of kinds) {
        const [from, to] = MEAL_HOURS[kind],
          ideal = MEAL_IDEAL[kind];
        for (let h = from; h <= to; h++) {
          if (!isMealStop(a, h, kind)) continue;
          const placed = placeStop(
            outing,
            a,
            date,
            h,
            1,
            helpers,
            (window, act) => !!mealFit(day, a, h, act)
          );
          if (!placed) continue;
          const fit = mealFit(day, a, h, placed.activity);
          // timing decides lunch or dinner, then closeness decides the venue, then ratings and price.
          const rank = [
            Math.round(Math.abs(ideal * 60 - mid) / 30),
            fit.legSum,
            -c.min,
            -c.avg,
            Math.abs(h - ideal),
            date,
            h,
            Number.isFinite(a.cost) ? a.cost : Infinity,
            a.id,
          ];
          if (!best || compareRank(rank, best.rank) < 0) best = { placed, rank, fit, kind };
        }
      }
    }
  }
  if (!best) return;
  items.push({
    activity: best.placed.activity,
    window: best.placed.window,
    legMin: null,
    addedMeal: true,
    mealKind: best.kind,
    nearTo: best.fit.near,
    nearMin: best.fit.nearMin,
  });
  items.sort((x, y) =>
    (x.window.date + x.window.slot).localeCompare(y.window.date + y.window.slot)
  );
  items.forEach((it, i) => {
    it.legMin =
      i > 0 && items[i - 1].window.date === it.window.date
        ? legMinutes(items[i - 1].activity, it.activity)
        : null;
  });
}

function compareRank(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    return typeof a[i] === 'string'
      ? a[i].localeCompare(b[i], 'en', { numeric: true })
      : a[i] - b[i];
  }
  return 0;
}

module.exports = {
  buildItinerary,
  legMinutes,
  normalisePlan,
  MAX_STOPS,
  MEALS,
  MEAL_KINDS,
  MEAL_HOURS,
  mealKindAt,
  groupPlan,
  isMealStop,
  durationBounds,
  estimateDuration,
  durationNote,
  placeStop,
  typicalOf,
};
