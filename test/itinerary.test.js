const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const { generateOptions } = require('../hourly-planner');
const { legMinutes, normalisePlan } = require('../itinerary');

function outing(dates = ['2026-12-20'], budget = 60) {
  const windows = [];
  for (const date of dates)
    for (let h = 8; h <= 22; h++)
      windows.push({
        id: 'w' + (windows.length + 1),
        date,
        slot: String(h).padStart(2, '0') + ':00',
      });
  const prefs = () => ({
    budget,
    availability: windows.map((w) => w.id),
    startArea: 'Bugis',
    maxTravel: 0,
    ratings: { food: 4, outdoors: 4, games: 4, arts: 4, sports: 4 },
    exclusions: [],
    dietary: [],
  });
  return {
    code: 'IT',
    windows,
    members: [
      { id: 'a', name: 'A', preferences: prefs() },
      { id: 'b', name: 'B', preferences: prefs() },
    ],
  };
}
const ALL = ['Morning', 'Afternoon', 'Evening'];
const acts = [
  {
    id: 'museum',
    name: 'Test Museum',
    category: 'arts',
    lat: 1.2966,
    lng: 103.8485,
    cost: 15,
    slots: ['Morning', 'Afternoon'],
    durationMin: 90,
  },
  {
    id: 'hawker',
    name: 'Test Hawker Centre',
    category: 'food',
    lat: 1.2807,
    lng: 103.8504,
    cost: 12,
    slots: ALL,
    durationMin: 60,
  },
  {
    id: 'gardens',
    name: 'Test Garden Walk',
    category: 'outdoors',
    lat: 1.2816,
    lng: 103.8636,
    cost: 0,
    slots: ALL,
    durationMin: 90,
  },
  {
    id: 'bowl',
    name: 'Test Bowling',
    category: 'games',
    lat: 1.3002,
    lng: 103.856,
    cost: 18,
    slots: ALL,
    durationMin: 90,
  },
];
const hourOf = (o, s) => Number(o.windows.find((w) => w.id === s.windowId).slot.slice(0, 2));

test('default plan stays a single activity', () => {
  const r = generateOptions(outing(), acts, 3);
  assert.equal(r.ok, true);
  assert.ok(r.options.every((o) => !o.itinerary));
  assert.deepEqual(normalisePlan(null), { stops: 1, mode: 'same-day', meal: null });
  assert.equal(normalisePlan({ meal: 'dinner' }).meal, 'dinner');
  assert.equal(normalisePlan({ meal: 'brunch' }).meal, null);
  assert.equal(normalisePlan({ stops: 9 }).stops, 3);
});
test('same-day itinerary chains stops in order, without overlaps, within the combined budget', () => {
  const o = outing(['2026-12-20'], 60),
    r = generateOptions(o, acts, 3, { stops: 3, mode: 'same-day' });
  assert.equal(r.ok, true);
  const it = r.options.find((x) => x.itinerary);
  assert.ok(it, 'at least one option has an itinerary');
  assert.ok(it.itinerary.length >= 2 && it.itinerary.length <= 3);
  assert.equal(new Set(it.itinerary.map((s) => s.activityId)).size, it.itinerary.length);
  for (let i = 1; i < it.itinerary.length; i++) {
    const prev = it.itinerary[i - 1],
      cur = it.itinerary[i];
    assert.ok(
      hourOf(o, cur) * 60 >= hourOf(o, prev) * 60 + prev.activity.durationMin,
      'next stop starts after the previous one ends'
    );
    assert.ok(cur.legMin >= 10);
  }
  assert.ok(it.itinerary.reduce((n, s) => n + s.activity.cost, 0) <= 60);
  assert.equal(it.itineraryMode, 'same-day');
});
test('combined cost can never exceed the lowest member budget', () => {
  const o = outing(['2026-12-20'], 20),
    r = generateOptions(o, acts, 3, { stops: 3, mode: 'same-day' });
  for (const opt of r.options)
    if (opt.itinerary) assert.ok(opt.itinerary.reduce((n, s) => n + s.activity.cost, 0) <= 20);
});
test('unknown-price venues are never chained', () => {
  const o = outing(),
    pool = acts.map((a) =>
      a.id === 'hawker' || a.id === 'gardens' || a.id === 'bowl' ? { ...a, cost: null } : a
    );
  const r = generateOptions(o, pool, 3, { stops: 3, mode: 'same-day' });
  for (const opt of r.options)
    if (opt.itinerary)
      for (const s of opt.itinerary.slice(1))
        assert.ok(Number.isFinite(s.activity.cost) || s.activityId === opt.activityId);
});
test('multi-day itinerary uses a different date for every stop', () => {
  const o = outing(['2026-12-20', '2026-12-21', '2026-12-22']),
    r = generateOptions(o, acts, 3, { stops: 3, mode: 'multi-day' });
  const it = r.options.find((x) => x.itinerary);
  assert.ok(it);
  const dates = it.itinerary.map((s) => o.windows.find((w) => w.id === s.windowId).date);
  assert.equal(new Set(dates).size, dates.length);
  assert.deepEqual([...dates].sort(), dates);
  assert.equal(it.itineraryMode, 'multi-day');
});
test('a single shared date cannot make a multi-day itinerary and says why', () => {
  const r = generateOptions(outing(['2026-12-20']), acts, 3, { stops: 2, mode: 'multi-day' });
  for (const o of r.options) {
    assert.ok(!o.itinerary);
    assert.match(o.itineraryNote, /single activity/);
  }
});
test('venue-to-venue travel estimate is symmetric and at least 10 minutes', () => {
  assert.equal(legMinutes(acts[0], acts[1]), legMinutes(acts[1], acts[0]));
  assert.ok(legMinutes(acts[0], acts[0]) >= 10);
  assert.equal(legMinutes({ lat: null, lng: 1 }, acts[0]), null);
});

// ----- interface -----
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const js = html
  .split('<script>')[1]
  .split('</script>')[0]
  .replace(/route\(\);\s*$/, '');
function ui() {
  const els = {};
  const get = (id) =>
    (els[id] ??= {
      innerHTML: '',
      dataset: {},
      value: '',
      addEventListener() {},
      scrollIntoView() {},
      focus() {},
    });
  const context = vm.createContext({
    document: { getElementById: get },
    window: { addEventListener() {} },
    console,
  });
  vm.runInContext(js, context);
  return { run: (c) => vm.runInContext(c, context), context };
}
test('interface shows the itinerary, total cost and an escaped plan summary', () => {
  const { run, context } = ui();
  const stops = [
    {
      name: '<Museum>',
      category: 'arts',
      area: 'Bras Basah',
      date: '2026-12-20',
      startTime: '10:00',
      durationMin: 90,
      cost: 15,
      priceLabel: 'x',
      mapsUrl: 'https://maps.example/a',
      legMin: null,
      isMain: true,
    },
    {
      name: 'Hawker Centre',
      category: 'food',
      area: 'Raffles Place',
      date: '2026-12-20',
      startTime: '12:00',
      durationMin: 60,
      cost: 12,
      priceLabel: 'x',
      mapsUrl: 'https://maps.example/b',
      legMin: 20,
      isMain: false,
    },
  ];
  const o = {
    id: 'o1',
    name: '<Museum>',
    category: 'arts',
    area: 'Bras Basah',
    window: { date: '2026-12-20' },
    startTime: '10:00',
    durationMin: 90,
    cost: 15,
    costMin: 15,
    itinerary: stops,
    itineraryMode: 'same-day',
    itineraryNote: null,
    fairness: 'Good',
    explanation: 'x',
    groupFit: {},
    warnings: [],
  };
  context.o = o;
  const card = run('comparisonCard(o,null)');
  assert.match(card, /2 stops in one day/);
  assert.match(card, /S\$27/);
  assert.match(card, /20 min travel from the previous stop/);
  assert.doesNotMatch(card, /<Museum>/);
  assert.match(card, /&lt;Museum&gt;/);
  context.state = {
    status: 'confirmed',
    name: 'Trip',
    options: [o],
    confirmed: { optionId: 'o1' },
    discovery: null,
  };
  const summary = run('planSummary(state)');
  assert.match(summary, /1\. .*Museum/);
  assert.match(summary, /2\. .*Hawker Centre/);
  assert.match(summary, /Total known cost: S\$27 per person/);
  assert.equal(run("formatFromPlan({stops:3,mode:'multi-day'})"), 'multi-3');
  assert.deepEqual(JSON.parse(run("JSON.stringify(formatToBody('same-2'))")), {
    stops: 2,
    itineraryMode: 'same-day',
  });
});
