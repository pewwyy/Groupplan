// Shared scoring and approximate travel logic. No external API calls here.
const AREA_COORDS = {
  'Ang Mo Kio': [1.37, 103.8495],
  Bedok: [1.324, 103.93],
  Bishan: [1.351, 103.8485],
  Bugis: [1.3002, 103.856],
  'Buona Vista': [1.307, 103.79],
  'Choa Chu Kang': [1.3854, 103.7443],
  'City Hall': [1.2931, 103.852],
  Clementi: [1.315, 103.765],
  'Dhoby Ghaut': [1.2993, 103.8455],
  Harbourfront: [1.2653, 103.822],
  Hougang: [1.3712, 103.8923],
  'Jurong East': [1.3332, 103.7423],
  Orchard: [1.304, 103.8318],
  'Paya Lebar': [1.3177, 103.8926],
  Punggol: [1.4053, 103.9023],
  Queenstown: [1.2942, 103.8059],
  Sengkang: [1.3917, 103.8954],
  Serangoon: [1.3499, 103.8736],
  Tampines: [1.3525, 103.9453],
  'Tanjong Pagar': [1.2764, 103.8458],
  'Toa Payoh': [1.3327, 103.847],
  Woodlands: [1.437, 103.7865],
  Yishun: [1.4294, 103.835],
};
// Complete MRT list: add every station not already above. Existing names and coordinates are unchanged.
const { MRT_STATIONS } = require('./mrt-stations');
{
  const have = new Set(Object.keys(AREA_COORDS).map((k) => k.toLowerCase()));
  for (const [name, lat, lng] of MRT_STATIONS)
    if (!have.has(name.toLowerCase())) AREA_COORDS[name] = [lat, lng];
}
function travelMinutes(startArea, a) {
  const c = Object.hasOwn(AREA_COORDS, startArea) ? AREA_COORDS[startArea] : null;
  if (!c || !Number.isFinite(a.lat) || !Number.isFinite(a.lng)) return null;
  const rad = (d) => (d * Math.PI) / 180;
  const k =
    Math.sin(rad(a.lat - c[0]) / 2) ** 2 +
    Math.cos(rad(c[0])) * Math.cos(rad(a.lat)) * Math.sin(rad(a.lng - c[1]) / 2) ** 2;
  const km = 12742 * Math.asin(Math.sqrt(Math.min(1, k)));
  return Math.max(10, Math.round((10 + km * 2.8) / 5) * 5);
}
function travelEstimate(startArea, activity) {
  const minutes = travelMinutes(startArea, activity);
  if (minutes === null) return null;
  return {
    minutes,
    method: 'distance-based approximation',
    locationBasis: activity.locationBasis || 'approximate area centre',
  };
}
function generateOptions(outing, activities, maxOptions = 3) {
  const members = outing.members;
  const common = outing.windows.filter((w) =>
    members.every((m) => m.preferences.availability.includes(w.id))
  );
  if (!common.length) return { ok: false, dominant: 'time', message: 'No shared time window.' };
  const candidates = [];
  const blockers = { time: 0, excluded: 0, budget: 0, travel: 0 };
  for (const a of activities) {
    const win = common.find((w) => a.slots.includes(w.slot));
    const fails = {
      time: !win,
      excluded: members.some((m) => m.preferences.exclusions.includes(a.category)),
      budget: !Number.isFinite(a.cost) || members.some((m) => a.cost > m.preferences.budget),
      travel: members.some(
        (m) =>
          m.preferences.maxTravel > 0 &&
          (travelMinutes(m.preferences.startArea, a) === null ||
            travelMinutes(m.preferences.startArea, a) > m.preferences.maxTravel)
      ),
    };
    for (const k of Object.keys(fails)) if (fails[k]) blockers[k]++;
    if (Object.values(fails).some(Boolean)) continue;
    const scores = members.map((m) => m.preferences.ratings[a.category]);
    const min = Math.min(...scores),
      avg = scores.reduce((x, y) => x + y, 0) / scores.length;
    const unknown = [];
    if (!Number.isFinite(a.cost)) unknown.push('budget fit');
    if (
      members.some(
        (m) => m.preferences.maxTravel > 0 && travelMinutes(m.preferences.startArea, a) === null
      )
    )
      unknown.push('travel fit');
    const like = scores.filter((s) => s >= 4).length,
      okay = scores.filter((s) => s === 3).length,
      notKeen = scores.filter((s) => s <= 2).length;
    candidates.push({
      id: '',
      activityId: a.id,
      windowId: win.id,
      min,
      avg,
      tentative: !!a.discovered,
      unverifiedChecks: unknown,
      explanation: `Category preferences: ${like} like it, ${okay} are okay with it, ${notKeen} are not keen. ${unknown.length ? 'Not yet checked: ' + unknown.join(' and ') + '. ' : ''}${a.discovered ? 'Tentative suggestion: source prices, opening hours, booking and proposed duration need checking.' : 'Uses sample cost and estimated travel; check venue details.'}`,
      fairness:
        min >= 4
          ? 'Everyone likes this category'
          : min === 3
            ? 'Everyone is at least okay with this category'
            : min === 2
              ? 'A compromise: someone is not keen'
              : 'A big compromise: someone dislikes this category',
      cost: Number.isFinite(a.cost) ? a.cost : Infinity,
    });
  }
  if (!candidates.length)
    return {
      ok: false,
      dominant: Object.keys(blockers).sort((a, b) => blockers[b] - blockers[a])[0],
      message: 'No suitable options.',
    };
  candidates.sort(
    (a, b) =>
      b.min - a.min || b.avg - a.avg || a.cost - b.cost || a.activityId.localeCompare(b.activityId)
  );
  return {
    ok: true,
    options: candidates
      .slice(0, maxOptions)
      .map(({ cost, ...o }, i) => ({ ...o, id: 'o' + (i + 1) })),
  };
}
module.exports = { AREA_COORDS, travelMinutes, travelEstimate, generateOptions };
