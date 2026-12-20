const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const { generateOptions } = require('../hourly-planner');
const { groupPlan, durationBounds, estimateDuration } = require('../itinerary');

const ALL = ['Morning', 'Afternoon', 'Evening'];
function outing({ dates = ['2026-12-20'], hours = [8, 22], extra = {}, second = {} } = {}) {
  const windows = [];
  for (const date of dates)
    for (let h = hours[0]; h <= hours[1]; h++)
      windows.push({
        id: 'w' + (windows.length + 1),
        date,
        slot: String(h).padStart(2, '0') + ':00',
      });
  const prefs = (e) => ({
    budget: 60,
    availability: windows.map((w) => w.id),
    startArea: 'Bugis',
    maxTravel: 0,
    activityCount: 1,
    meal: 'none',
    ratings: { food: 4, outdoors: 4, games: 4, arts: 4, sports: 4 },
    exclusions: [],
    dietary: [],
    ...e,
  });
  return {
    code: 'PL',
    windows,
    members: [
      { id: 'a', name: 'A', preferences: prefs(extra) },
      { id: 'b', name: 'B', preferences: prefs(second) },
    ],
  };
}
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
const hourOf = (o, id) => Number(o.windows.find((w) => w.id === id).slot.slice(0, 2));

test('group plan: smallest activity count wins, a meal needs at least half the group, and it is just "meal"', () => {
  let o = outing({
    extra: { activityCount: 3, meal: 'meal' },
    second: { activityCount: 2, meal: 'none' },
  });
  assert.deepEqual(groupPlan(o), { stops: 2, mode: 'same-day', meal: 'meal', mealNote: null });
  o = outing({ extra: { meal: 'dinner' }, second: { meal: 'lunch' } });
  assert.equal(
    groupPlan(o).meal,
    'meal',
    'older lunch/dinner answers both count as wanting a meal'
  );
  o.members[1].preferences.meal = 'none';
  o.members.push({
    id: 'c',
    name: 'C',
    preferences: { ...o.members[0].preferences, meal: 'none' },
  });
  assert.equal(groupPlan(o).meal, null, '1 of 3 asking is less than half');
  o.members[2].preferences.meal = 'meal';
  assert.equal(groupPlan(o).meal, 'meal', '2 of 3 asking is enough');
  o = outing({ extra: { meal: 'meal', exclusions: [] }, second: { exclusions: ['food'] } });
  assert.equal(groupPlan(o).meal, null);
  assert.match(groupPlan(o).mealNote, /ruled out food/);
  delete o.members[0].preferences.activityCount;
  assert.equal(groupPlan(o).stops, 1, 'legacy preferences default to one activity');
});
test('group plan: multi-day needs as many dates as activities, otherwise the stops share one day', () => {
  const two = outing({
    dates: ['2026-12-20', '2026-12-21'],
    extra: { activityCount: 2 },
    second: { activityCount: 3 },
  });
  assert.equal(groupPlan(two, 'multi-day').mode, 'multi-day');
  const three = outing({
    dates: ['2026-12-20', '2026-12-21'],
    extra: { activityCount: 3 },
    second: { activityCount: 3 },
  });
  assert.deepEqual(
    [groupPlan(three, 'multi-day').mode, groupPlan(three, 'multi-day').stops],
    ['same-day', 3]
  );
});
test('estimated length follows free time, the number of activities and the group rating', () => {
  const a = acts[0],
    { lo, hi } = durationBounds(a);
  const est = (o, k) =>
    estimateDuration(o, a, { date: '2026-12-20', hour: 10, stopsLeft: k }).target;
  const r3 = { arts: 3, food: 3, outdoors: 3, games: 3, sports: 3 },
    roomy = outing({ extra: { ratings: r3 }, second: { ratings: r3 } }),
    likes = outing({
      extra: { ratings: { arts: 5, food: 4, outdoors: 4, games: 4, sports: 4 } },
      second: { ratings: { arts: 5, food: 4, outdoors: 4, games: 4, sports: 4 } },
    });
  const dislikes = outing({
    extra: { ratings: { arts: 2, food: 4, outdoors: 4, games: 4, sports: 4 } },
    second: { ratings: { arts: 2, food: 4, outdoors: 4, games: 4, sports: 4 } },
  });
  assert.ok(
    est(likes, 1) > est(roomy, 1) && est(roomy, 1) > est(dislikes, 1),
    'better-liked categories run longer'
  );
  assert.equal(est(likes, 1), hi);
  assert.equal(est(roomy, 1), 90);
  const tight = outing({ hours: [10, 12] }); // 3 shared hours from 10:00
  assert.ok(
    est(tight, 3) < est(tight, 1),
    'more stops sharing the same free time shortens each one'
  );
  assert.ok(est(tight, 3) >= lo, 'never below the minimum');
  for (const o of [roomy, likes, dislikes, tight])
    for (const k of [1, 2, 3]) {
      const e = est(o, k);
      assert.ok(e >= lo && e <= hi && e % 15 === 0);
    }
});
test('single activity gets an estimated length that fits the shared hours', () => {
  const r = generateOptions(outing({ hours: [14, 15] }), acts, 3); // two shared hours
  assert.equal(r.ok, true);
  for (const op of r.options) {
    assert.equal(op.activity.durationEstimated, true);
    assert.ok(op.activity.durationMin <= 120);
    assert.match(op.activity.durationNote, /shared free time/);
  }
  const r3 = { arts: 3, food: 3, outdoors: 3, games: 3, sports: 3 },
    typical = generateOptions(
      outing({ extra: { ratings: r3 }, second: { ratings: r3 } }),
      acts,
      3
    ).options.find((op) => op.activityId === 'museum');
  assert.equal(typical.activity.durationMin, 90);
});
test('same-day stops get lengths that share the free time without overlapping', () => {
  const o = outing({ extra: { activityCount: 3 }, second: { activityCount: 3 } }),
    plan = groupPlan(o);
  const r = generateOptions(o, acts, 3, plan);
  assert.equal(r.ok, true);
  const it = r.options.find((op) => op.itinerary).itinerary;
  assert.ok(it.length >= 2);
  for (let i = 1; i < it.length; i++) {
    const prev = it[i - 1],
      cur = it[i];
    assert.ok(
      hourOf(o, cur.windowId) * 60 >=
        hourOf(o, prev.windowId) * 60 + prev.activity.durationMin + (cur.legMin || 0)
    );
  }
  for (const s of it) {
    const { lo, hi } = durationBounds(s.activity);
    assert.ok(s.activity.durationMin >= lo && s.activity.durationMin <= hi);
    assert.match(s.activity.durationNote, /shared free time/);
  }
  assert.match(it[0].activity.durationNote, /split across 3 activities/);
});
test('a requested meal in the morning outing becomes lunch, added as its own stop and not instead of the activity', () => {
  const o = outing({ hours: [8, 14], extra: { meal: 'meal' }, second: { meal: 'meal' } }),
    r = generateOptions(o, acts, 3, groupPlan(o));
  assert.equal(r.ok, true);
  const withExtra = r.options.filter((op) => op.itinerary);
  assert.ok(withExtra.length >= 1, 'a non-food activity gets a lunch stop');
  for (const op of r.options) {
    const stops = op.itinerary || [{ windowId: op.windowId, activity: op.activity }];
    const meal = stops.find(
      (s) =>
        s.activity.category === 'food' && hourOf(o, s.windowId) >= 11 && hourOf(o, s.windowId) <= 14
    );
    assert.ok(meal, 'has a lunch stop');
    assert.match(op.mealNote, /(Includes|Suggested) lunch/);
  }
  for (const op of withExtra)
    assert.equal(
      op.itinerary.filter((s) => s.activity.category !== 'food').length,
      1,
      'the one wanted activity is still there'
    );
});
test('an evening activity gets dinner before it, with travel time and no overlap', () => {
  const show = {
    id: 'show',
    name: 'Test Evening Show',
    category: 'arts',
    lat: 1.29,
    lng: 103.86,
    cost: 0,
    slots: ['Evening'],
    durationMin: 90,
  };
  const o = outing({
    hours: [16, 22],
    extra: { meal: 'meal', ratings: { arts: 5, food: 4, outdoors: 1, games: 1, sports: 1 } },
    second: { meal: 'meal', ratings: { arts: 5, food: 4, outdoors: 1, games: 1, sports: 1 } },
  });
  const r = generateOptions(o, [show, acts[1]], 3, groupPlan(o));
  assert.equal(r.ok, true);
  const op = r.options.find((x) => x.activityId === 'show' && x.itinerary);
  assert.ok(op, 'show option has an itinerary');
  const [first, second] = op.itinerary;
  assert.equal(first.activity.category, 'food');
  assert.equal(second.activityId, 'show');
  const h = hourOf(o, first.windowId);
  assert.ok(h >= 17 && h <= 20);
  assert.ok(
    h * 60 + first.activity.durationMin + second.legMin <= hourOf(o, second.windowId) * 60,
    'dinner ends and travel finishes before the show'
  );
  assert.match(
    op.mealNote,
    /Suggested dinner near Test Evening Show: Test Hawker Centre \(about \d+ min away\)/
  );
  assert.equal(first.mealKind, 'dinner');
  assert.equal(first.addedMeal, true);
  assert.equal(first.nearTo, 'Test Evening Show');
});
test('a requested meal is chained into a multi-activity outing, as lunch or dinner by its timing', () => {
  const o = outing({
      extra: { activityCount: 2, meal: 'meal' },
      second: { activityCount: 2, meal: 'meal' },
    }),
    r = generateOptions(o, acts, 3, groupPlan(o));
  assert.equal(r.ok, true);
  for (const op of r.options) {
    const stops = op.itinerary || [
      { activityId: op.activityId, windowId: op.windowId, activity: op.activity },
    ];
    assert.ok(
      stops.some(
        (s) =>
          s.activity.category === 'food' &&
          ((hourOf(o, s.windowId) >= 11 && hourOf(o, s.windowId) <= 14) ||
            (hourOf(o, s.windowId) >= 17 && hourOf(o, s.windowId) <= 20))
      ),
      'has a meal stop at lunch or dinner time'
    );
    assert.match(op.mealNote, /(Includes|Suggested) (lunch|dinner)/);
  }
});
test('lunch or dinner is chosen from the timing of the outing', () => {
  const garden = acts[2],
    walk = (hours) => {
      const o = outing({ hours, extra: { meal: 'meal' }, second: { meal: 'meal' } });
      const r = generateOptions(o, [garden, acts[1]], 3, groupPlan(o));
      assert.equal(r.ok, true);
      return { o, r };
    };
  let { r } = walk([8, 13]);
  assert.ok(
    r.options.every((op) => /lunch/.test(op.mealNote) && !/dinner/.test(op.mealNote)),
    'a morning-only outing gets lunch: ' + r.options.map((o) => o.mealNote)
  );
  ({ r } = walk([16, 22]));
  assert.ok(
    r.options.every((op) => /dinner/.test(op.mealNote) && !/lunch/.test(op.mealNote)),
    'an evening-only outing gets dinner: ' + r.options.map((o) => o.mealNote)
  );
});
test('the suggested meal is the food venue closest to the activity, not just the best-ranked one', () => {
  const near = {
    id: 'z-near',
    name: 'Near Hawker Stall',
    category: 'food',
    lat: 1.282,
    lng: 103.864,
    cost: 14,
    slots: ALL,
    durationMin: 60,
  }; // a few hundred metres from the gardens
  const far = {
    id: 'a-far',
    name: 'Far Hawker Centre',
    category: 'food',
    lat: 1.35,
    lng: 103.93,
    cost: 8,
    slots: ALL,
    durationMin: 60,
  }; // cheaper and sorts first, but ~10 km away
  const o = outing({ hours: [8, 14], extra: { meal: 'meal' }, second: { meal: 'meal' } });
  const r = generateOptions(o, [acts[2], far, near], 3, groupPlan(o));
  assert.equal(r.ok, true);
  const op = r.options.find((x) => x.activityId === 'gardens' && x.itinerary);
  assert.ok(op, 'garden option has a meal stop');
  const meal = op.itinerary.find((s) => s.addedMeal);
  assert.equal(meal.activity.name, 'Near Hawker Stall');
  assert.match(op.mealNote, /Suggested lunch near Test Garden Walk: Near Hawker Stall/);
});
test('when no meal can be placed the options are still shown with a clear note', () => {
  const o = outing({ extra: { meal: 'meal' }, second: { meal: 'meal' } });
  const r = generateOptions(
    o,
    acts.filter((a) => a.category !== 'food'),
    3,
    groupPlan(o)
  );
  assert.equal(r.ok, true);
  assert.ok(r.options.every((op) => /no meal/.test(op.mealNote)));
});

test('web mode: saved food venues join as meal-only suggestions near a discovered activity, never as an activity', () => {
  // A discovered board-game cafe with an unknown price (as in a web search) and no web-found food venue at all.
  const games = {
    id: 'web-1',
    name: 'Pixels and Pieces',
    category: 'games',
    lat: 1.284,
    lng: 103.844,
    cost: null,
    costFloor: 6,
    discovered: true,
    sourceUrl: 'https://example.com/x',
    slots: ALL,
    durationMin: 90,
  };
  const saved = [
    {
      ...acts[1],
      id: 'a3',
      name: 'Chinatown Complex Food Centre',
      lat: 1.2829,
      lng: 103.8438,
      mealOnly: true,
    },
    {
      ...acts[1],
      id: 'a4',
      name: 'Far Food Centre',
      lat: 1.35,
      lng: 103.93,
      cost: 5,
      mealOnly: true,
    },
  ];
  const o = outing({
    hours: [8, 22],
    extra: { meal: 'meal', activityCount: 2 },
    second: { meal: 'meal', activityCount: 2 },
  });
  const r = generateOptions(o, [games, ...saved], 3, groupPlan(o));
  assert.equal(r.ok, true);
  assert.ok(
    r.options.every((op) => op.activityId === 'web-1'),
    'a food venue is never offered as the activity or as the second activity'
  );
  for (const op of r.options) {
    assert.match(
      op.mealNote,
      /Suggested (lunch|dinner) near Pixels and Pieces: Chinatown Complex Food Centre/
    );
    assert.ok(op.itinerary.filter((s) => !s.addedMeal).length === 1);
  }
  const only = generateOptions(o, saved, 3, groupPlan(o));
  assert.equal(only.ok, false, 'saved food venues alone cannot make an outing');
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
      checkValidity() {
        return true;
      },
    });
  const context = vm.createContext({
    document: { getElementById: get },
    window: { addEventListener() {} },
    console,
  });
  vm.runInContext(js, context);
  context.state = {
    status: 'collecting',
    windows: [{ id: 'w1', slot: '14:00', date: '2027-01-02' }],
    members: [{ name: 'A', submitted: true }],
    you: { name: 'A', isOrganiser: true, preferences: null },
    options: [],
    groupAvailability: null,
  };
  vm.runInContext('S=state', context);
  return { run: (c) => vm.runInContext(c, context), get };
}
test('preferences form asks for activity count and meal instead of a maximum duration', () => {
  const { run } = ui(),
    form = run('prefsForm()');
  assert.match(form, /id="activityCount"/);
  assert.match(form, /id="meal"/);
  assert.match(form, /Include a meal/);
  assert.doesNotMatch(form, /Include lunch|Include dinner/);
  assert.match(
    run(
      "(S.you.preferences={meal:'lunch',budget:20,availability:[],startArea:'Bugis',maxTravel:0,activityCount:1,ratings:{},exclusions:[],dietary:[],otherPreferences:''},prefsForm())"
    ),
    /<option value="meal" selected>/,
    'a saved lunch/dinner answer shows as "Include a meal"'
  );
  assert.doesNotMatch(form, /id="duration"/);
  assert.doesNotMatch(html, /maxDuration/);
});
test('organiser only chooses the layout; the stop count comes from the group', () => {
  const { run, get } = ui();
  run(
    "S.members=[{name:'A',submitted:true}];S.groupPlan={stops:2,meal:'meal',mealNote:null};S.plan={stops:1,mode:'same-day'};drawLive()"
  );
  const out = get('actions').innerHTML;
  assert.match(out, /asked for 2 activities, including a meal/);
  assert.match(out, /Same day: 2 activities in a row/);
  assert.doesNotMatch(out, /3 activities in a row/);
  assert.doesNotMatch(out, />One activity</);
});

// ----- free public places -----
const { validateCandidates, outputFormat } = require('../discovery');
const { classifyPrice } = require('../pricing');
test('a famous free public outdoors place is shown as free, not Unknown, and is flagged as AI knowledge', () => {
  const src = [
    {
      id: 's1',
      url: 'https://blog.example/sg',
      title: 'Evening outings',
      content:
        'Supertree Grove light show at Marina Bay. Botanic Gardens in Tanglin. Example Games in Bugis.',
    },
  ];
  const row = (name, category, publicFree) => ({
    name,
    category,
    sourceId: 's1',
    priceSourceId: 's1',
    area: null,
    cost: null,
    priceQuote: '',
    durationMin: 60,
    publicFree,
    reason: 'x',
  });
  const out = validateCandidates(
    {
      activities: [
        row('Supertree Grove light show', 'outdoors', true),
        row('Botanic Gardens', 'outdoors', true),
        row('Example Games', 'games', true),
      ],
    },
    src
  );
  const [grove, gardens, games] = out;
  assert.equal(grove.cost, 0);
  assert.equal(grove.priceAssumedFree, true);
  assert.equal(grove.priceQuote, null);
  assert.match(grove.warnings.join(' '), /general knowledge/);
  assert.doesNotMatch(grove.warnings.join(' '), /not sufficiently supported/);
  assert.equal(classifyPrice(grove).status, 'free');
  assert.equal(classifyPrice(grove).label, 'Free (public place)');
  assert.equal(gardens.cost, 0);
  assert.equal(games.cost, null, 'only outdoors places can be assumed free');
  assert.equal(classifyPrice(games).status, 'unavailable');
  const notFree = validateCandidates(
    { activities: [row('Botanic Gardens', 'outdoors', false)] },
    src
  )[0];
  assert.equal(notFree.cost, null);
});
