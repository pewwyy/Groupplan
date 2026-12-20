// Per-category sensible start hours. Replaces "take the earliest shared hour" with ranges that fit
// how people actually do each activity (KTV after noon, meals at meal times, parks outside midday heat).
// Pure functions, no external calls. Edit the tables below to tune the ranges.
//
// ranges : [from, to] start hours, inclusive. An activity may have several (e.g. lunch AND dinner).
// ideal  : preferred start hours; among suitable starts the closest one wins (earlier on ties).
// endBy  : latest finish hour (24 = midnight).
// heat   : outdoor activity; must not overlap the midday heat window (HEAT) by more than the tolerance.
const HEAT = { from: 11, to: 16, toleranceMin: 30 };

const RULES = [
  // Most specific first. `category` (optional) restricts a rule to one category.
  { name: 'Karaoke / KTV', test: /karaoke|ktv/i, ranges: [[12, 22]], ideal: [15, 19], endBy: 24 },
  {
    name: 'Indoor games',
    test: /escape room|laser tag|arcade|mini golf|bowling|board game/i,
    category: 'games',
    ranges: [[11, 21]],
    ideal: [14, 19],
    endBy: 23,
  },
  {
    name: 'Breakfast / bakery',
    test: /breakfast|brunch|bakery|bakeries|kopi|kaya toast/i,
    category: 'food',
    ranges: [[7, 11]],
    ideal: [9],
    endBy: 14,
  },
  {
    name: 'Cafe / dessert',
    test: /caf[eé]|coffee|dessert|bubble tea|boba|matcha|\btea\b/i,
    category: 'food',
    ranges: [[10, 18]],
    ideal: [14, 15],
    endBy: 22,
  },
  {
    name: 'Hawker / food centre',
    test: /hawker|food centre|food center|food court|market|satay/i,
    category: 'food',
    ranges: [
      [7, 10],
      [11, 14],
      [17, 20],
    ],
    ideal: [12, 18],
    endBy: 22,
  },
  {
    name: 'Dinner',
    test: /dinner|supper|night market/i,
    category: 'food',
    ranges: [[17, 21]],
    ideal: [18, 19],
    endBy: 23,
  },
  {
    name: 'Museum / gallery',
    test: /museum|gallery|exhibition/i,
    category: 'arts',
    ranges: [[10, 17]],
    ideal: [11, 14],
    endBy: 19,
  },
  {
    name: 'Performance / waterfront',
    test: /esplanade|performance|concert|waterfront|show\b/i,
    category: 'arts',
    ranges: [[16, 20]],
    ideal: [18],
    endBy: 22,
  },
  {
    name: 'Workshop',
    test: /workshop|class|pottery|studio/i,
    category: 'arts',
    ranges: [[10, 18]],
    ideal: [14],
    endBy: 21,
  },
  {
    name: 'Beach (late afternoon preferred)',
    test: /beach/i,
    heat: true,
    ranges: [
      [7, 9],
      [16, 19],
    ],
    ideal: [17, 8],
    endBy: 22,
  },
  {
    name: 'Indoor attraction',
    test: /jewel|canopy park|indoor|\bmall\b|conservatory|aquarium|science centre|ice skating|climbing|swim|badminton/i,
    ranges: [[10, 20]],
    ideal: [14],
    endBy: 22,
  },
  {
    name: 'Outdoor (avoid midday heat)',
    test: /park|garden|trail|hike|walk|beach|cycl|kayak|canoe|running|jog|treetop|ridges|reservoir|waterfront/i,
    category: 'sports',
    heat: true,
    ranges: [[7, 20]],
    ideal: [8, 17],
    endBy: 22,
  },
];
const DEFAULTS = {
  food: {
    name: 'Meal',
    ranges: [
      [11, 14],
      [17, 20],
    ],
    ideal: [12, 18],
    endBy: 22,
  },
  outdoors: {
    name: 'Outdoors (avoid midday heat)',
    heat: true,
    ranges: [[7, 20]],
    ideal: [8, 17],
    endBy: 22,
  },
  games: { name: 'Games', ranges: [[11, 21]], ideal: [14, 19], endBy: 23 },
  arts: { name: 'Arts', ranges: [[10, 18]], ideal: [14], endBy: 21 },
  sports: { name: 'Sports', ranges: [[7, 20]], ideal: [9, 17], endBy: 22 },
};
const FALLBACK = { name: 'Daytime', ranges: [[8, 21]], ideal: [14], endBy: 23 };

function timingProfile(activity) {
  const name = String((activity && activity.name) || '');
  const hit = RULES.find(
    (r) => r.test.test(name) && (!r.category || r.category === activity.category)
  );
  const base = hit || DEFAULTS[activity && activity.category] || FALLBACK;
  // A rule that only sets `heat` for sports still needs the generic outdoor rule for outdoor categories.
  return {
    name: base.name,
    ranges: base.ranges,
    ideal: base.ideal,
    endBy: base.endBy,
    heat: !!base.heat,
  };
}

function pad(h) {
  return String(h).padStart(2, '0') + ':00';
}

// Confirmed opening hours (official pages) override the generic profile when present.
function startIsSuitable(activity, hour, date) {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return false;
  const p = timingProfile(activity);
  const durH = (Number(activity.durationMin) || 60) / 60;
  const end = hour + durH;
  if (!p.ranges.some(([a, b]) => hour >= a && hour <= b)) return false;
  if (end > p.endBy + 1e-9) return false;
  if (p.heat) {
    const overlap = Math.max(0, Math.min(end, HEAT.to) - Math.max(hour, HEAT.from)) * 60;
    if (overlap > HEAT.toleranceMin) return false;
  }
  const oh = activity.openHours;
  if (
    oh &&
    Number.isFinite(oh.open) &&
    Number.isFinite(oh.close) &&
    (hour < oh.open || end > oh.close + 1e-9)
  )
    return false;
  if (
    date &&
    Array.isArray(activity.closedDays) &&
    activity.closedDays.includes(new Date(date + 'T00:00:00Z').getUTCDay())
  )
    return false;
  return true;
}

// Sort by suitability across all shared dates; then preferred hour, earliest date and time.
function rankStarts(activity, windows) {
  const p = timingProfile(activity);
  // Closeness to the nearest ideal hour; on a tie, the ideal listed first wins, then the earlier hour.
  const score = (h) => {
    const d = p.ideal.map((i) => Math.abs(i - h));
    const best = Math.min(...d);
    return [best, d.indexOf(best)];
  };
  return windows.slice().sort((a, b) => {
    const ha = Number(a.slot.slice(0, 2)),
      hb = Number(b.slot.slice(0, 2)),
      sa = score(ha),
      sb = score(hb);
    return sa[0] - sb[0] || sa[1] - sb[1] || a.date.localeCompare(b.date) || ha - hb;
  });
}

function describeTiming(activity) {
  const p = timingProfile(activity);
  const times = p.ranges.map(([a, b]) => pad(a) + '–' + pad(b)).join(' or ');
  const extra = [];
  if (p.heat) extra.push('avoids the midday heat');
  if (activity.openHours)
    extra.push(
      'official opening hours ' +
        pad(activity.openHours.open) +
        '–' +
        pad(Math.min(24, activity.openHours.close))
    );
  return `${p.name}: starts ${times}${extra.length ? ' (' + extra.join('; ') + ')' : ''}`;
}

module.exports = {
  HEAT,
  RULES,
  DEFAULTS,
  timingProfile,
  startIsSuitable,
  rankStarts,
  describeTiming,
};
