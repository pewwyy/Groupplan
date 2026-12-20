// Dietary needs as a firm constraint on FOOD venues only. Deterministic, no external calls.
// A venue passes only with positive support: source text near the venue name, or curated evidence.
// Unknown is never treated as suitable. Nothing here proves halal certification; the UI says to check.
const DIETS = {
  halal: 'Halal',
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  'no-beef': 'No beef',
  'no-pork': 'No pork',
  'no-seafood': 'No seafood',
};
// Stricter diets also satisfy looser ones.
const IMPLIES = {
  vegan: ['vegetarian', 'no-beef', 'no-pork', 'no-seafood'],
  vegetarian: ['no-beef', 'no-pork', 'no-seafood'],
  halal: ['no-pork'],
};

const MIXED_NAME =
  /hawker|food centre|food center|food court|market|food street|satay street|crawl|\bhop\b|food hall/i;

function cleanDietary(list) {
  return [
    ...new Set(
      (Array.isArray(list) ? list : []).filter((d) =>
        Object.prototype.hasOwnProperty.call(DIETS, d)
      )
    ),
  ];
}
function groupNeeds(outing) {
  return cleanDietary(
    outing.members.flatMap((m) => (m.preferences && m.preferences.dietary) || [])
  );
}

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ');
// Text within ~350 characters of any mention of the venue name, so a roundup article's "halal" about
// another stall does not count for this venue.
function nearby(name, text) {
  const t = norm(text),
    n = norm(name).trim();
  if (!n) return '';
  const parts = [];
  let i = t.indexOf(n);
  while (i !== -1 && parts.length < 6) {
    parts.push(t.slice(Math.max(0, i - 350), i + n.length + 350));
    i = t.indexOf(n, i + n.length);
  }
  return parts.join(' … ');
}
const EVIDENCE = {
  halal: {
    yes: /(?<!non[- ])(?<!not )\bhalal\b/,
    no: /\bnon[- ]halal\b|\bnot halal\b|(?<!not )(?<!n't )\bserves? pork\b/,
  },
  vegan: {
    yes: /\bvegan\b|plant[- ]based/,
    no: /\b(?:not|non[- ]?)\s*vegan\b|no vegan (?:options|food)/,
  },
  vegetarian: {
    yes: /\bvegetarian\b|\bvegan\b|plant[- ]based/,
    no: /\b(?:not|non[- ]?)\s*vegetarian\b|no vegetarian (?:options|food)/,
  },
  'no-pork': {
    yes: /pork[- ]free|\bno pork\b|without pork|do(?:es)? not serve pork|(?<!non[- ])(?<!not )\bhalal\b|\bmuis\b|\bvegetarian\b|\bvegan\b/,
    no: /(?<!not )(?<!n't )\bserves? pork\b|\bnon[- ]halal\b|bak kut teh|char siew|roast pork/,
  },
  'no-beef': {
    yes: /beef[- ]free|\bno beef\b|without beef|do(?:es)? not serve beef|\bvegetarian\b|\bvegan\b/,
    no: /(?<!no )(?<!without )(?<!not serve )(?<!never serve )\bbeef(?![- ]free)\b|steakhouse|wagyu/,
  },
  'no-seafood': {
    yes: /seafood[- ]free|\bno seafood\b|without seafood|\bvegetarian\b|\bvegan\b/,
    no: /seafood (restaurant|buffet|house)|sushi|sashimi|oyster|crab\b/,
  },
};
// Returns {kind, tags:{diet:'yes'|'no'|'unknown'}} from source text near the venue name.
function assessText(name, text) {
  const near = nearby(name, text);
  const tags = {};
  for (const d of Object.keys(DIETS)) {
    const ev = EVIDENCE[d];
    // Explicit negative wording wins; otherwise positive wording is needed. Silence is unknown.
    tags[d] = !near
      ? 'unknown'
      : ev.no && ev.no.test(near)
        ? 'no'
        : ev.yes.test(near)
          ? 'yes'
          : 'unknown';
  }
  return { kind: MIXED_NAME.test(name) ? 'mixed' : 'specific', tags };
}

// Support of one venue for one diet: 'yes' | 'no' | 'unknown'.
function supportFor(activity, diet) {
  const tags = (activity.diet && activity.diet.tags) || {};
  const direct = tags[diet];
  if (direct === 'yes') return 'yes';
  if (direct === 'no') return 'no';
  // A stricter confirmed tag covers this need (e.g. vegan venue for 'no beef').
  for (const [strict, covers] of Object.entries(IMPLIES))
    if (covers.includes(diet) && tags[strict] === 'yes') return 'yes';
  // A multi-stall venue alone is insufficient evidence for any firm dietary need.
  return 'unknown';
}

// Only food venues are filtered. Returns {ok, failed:[diets], notes:[strings for the UI]}.
function dietaryFit(activity, needs) {
  if (!needs || !needs.length || activity.category !== 'food')
    return { ok: true, failed: [], notes: [] };
  const failed = [],
    notes = [];
  for (const d of needs) {
    const s = supportFor(activity, d);
    if (s === 'yes')
      notes.push(
        `${DIETS[d]}: supported by ${activity.diet ? 'source text near this venue' : 'venue information'}. Confirm before you go.`
      );
    else failed.push(d);
  }
  return { ok: failed.length === 0, failed, notes };
}

module.exports = {
  DIETS,
  IMPLIES,
  cleanDietary,
  groupNeeds,
  assessText,
  supportFor,
  dietaryFit,
  nearby,
  MIXED_NAME,
};
