const test = require('node:test'),
  assert = require('node:assert/strict');
const { generateOptions, fitsDuration } = require('../hourly-planner');
const {
  validateCandidates,
  sourcePrice,
  discoverActivities,
  DiscoveryError,
} = require('../discovery');
function outing() {
  const windows = ['14:00', '15:00', '16:00'].map((slot, i) => ({
    id: 'w' + i,
    date: '2026-12-20',
    slot,
  }));
  const p = {
    budget: 30,
    availability: ['w0', 'w1'],
    startArea: 'Clementi',
    maxTravel: 0,
    ratings: { food: 1, outdoors: 4, games: 5, arts: 3, sports: 3 },
    exclusions: [],
  };
  return {
    code: 'TEST',
    windows,
    members: [
      { name: 'Private Alex', id: 'secret1', preferences: structuredClone(p) },
      {
        name: 'Private Sam',
        id: 'secret2',
        preferences: { ...structuredClone(p), ratings: { ...p.ratings, games: 1 } },
      },
    ],
  };
}
const a = {
  id: 'test',
  name: 'Test games',
  category: 'games',
  lat: 1.3,
  lng: 103.85,
  cost: 10,
  slots: ['Afternoon'],
  durationMin: 90,
};
test('continuous hourly blocks, gaps, partial hour, midnight and fairness', () => {
  const o = outing();
  assert.equal(fitsDuration(o, o.windows[0], 90), true);
  assert.equal(fitsDuration(o, o.windows[1], 90), false);
  assert.equal(fitsDuration(o, { date: '2026-12-20', slot: '23:00' }, 90), false);
  const r = generateOptions(o, [
    a,
    { ...a, id: 'outside', category: 'outdoors', name: 'Indoor conservatory visit' },
  ]);
  assert.equal(r.options[0].activityId, 'outside');
  // Only one shared hour: a 90-minute visit is shortened to fit, but a 3-hour typical visit cannot be.
  o.members[1].preferences.availability = ['w0', 'w2'];
  assert.equal(generateOptions(o, [a]).options[0].activity.durationMin, 60);
  assert.equal(generateOptions(o, [{ ...a, durationMin: 180 }]).ok, false);
});
test('hard limits reject known expensive and excluded activities; unknown cost is not zero', () => {
  const o = outing();
  assert.equal(generateOptions(o, [{ ...a, cost: 31 }]).ok, false);
  assert.equal(generateOptions(o, [{ ...a, cost: null }]).ok, false);
  o.members[0].preferences.exclusions = ['games'];
  assert.equal(generateOptions(o, [a]).ok, false);
});
const content =
  'Example Games in Bugis. Adult admission S$18 per person. Free entry for members only.';
const sources = [{ id: 's1', url: 'https://venue.example/info', title: 'Example Games', content }];
const raw = {
  name: 'Example Games',
  category: 'games',
  sourceId: 's1',
  area: 'Bugis',
  cost: 18,
  priceQuote: 'Adult admission S$18 per person.',
  durationMin: 90,
  reason: 'Games suit the group.',
};
test('valid source evidence is retained; invented names and source IDs are dropped', () => {
  const r = validateCandidates(
    { activities: [raw, { ...raw, name: 'Invented Venue' }, { ...raw, sourceId: 'invented' }] },
    sources
  );
  assert.equal(r.length, 1);
  assert.equal(r[0].cost, 18);
  assert.equal(r[0].needsReview, false);
  assert.equal(r[0].sourceUrl, sources[0].url);
});
test('unsupported price, location and lower-bound prices remain review leads', () => {
  const r = validateCandidates(
    { activities: [{ ...raw, priceQuote: 'Made up quote', area: 'Yishun' }] },
    sources
  );
  assert.equal(r[0].cost, null);
  assert.equal(r[0].lat, null);
  assert.equal(r[0].needsReview, true);
  for (const q of [
    'From S$10 per person',
    'S$10 per person for students',
    'S$10–20 per person',
    'S$10 per group',
  ])
    assert.equal(sourcePrice({ cost: 10, priceQuote: q }, { content: q }), null);
});
test('API requests are bounded, use search sources, and exclude personal details', async () => {
  process.env.GEMINI_API_KEY = 'fake-key';
  process.env.TAVILY_API_KEY = 'fake-key';
  let searchCount = 0,
    aiCount = 0;
  const mock = async (url, req) => {
    const body = JSON.parse(req.body),
      serialized = req.body;
    for (const secret of ['Private Alex', 'Private Sam', 'secret1', 'startArea'])
      assert.equal(serialized.includes(secret), false);
    if (url.endsWith('/extract'))
      return {
        ok: true,
        json: async () => ({ results: [{ url: sources[0].url, raw_content: content }] }),
      };
    if (url.includes('tavily')) {
      searchCount++;
      assert.equal(body.search_depth, 'basic');
      assert.equal(body.auto_parameters, false);
      return {
        ok: true,
        json: async () => ({
          results: [{ url: sources[0].url, title: sources[0].title, content }],
        }),
      };
    }
    aiCount++;
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ activities: [raw] }) } }],
      }),
    };
  };
  const o = outing();
  const r = await discoverActivities(o, { fetchImpl: mock });
  assert.equal(r.activities[0].name, 'Example Games');
  assert.equal(searchCount, 5);
  assert.equal(aiCount, 1);
  const cached = await discoverActivities(o, {
    fetchImpl: () => {
      throw Error('Should use cache');
    },
  });
  assert.equal(cached.cached, true);
});
test('quota errors are clear and do not retry or invoke a paid fallback', async () => {
  const o = outing();
  o.members[0].preferences.budget = 27;
  let calls = 0;
  await assert.rejects(
    discoverActivities(o, {
      fetchImpl: async () => {
        calls++;
        return { ok: false, status: 429 };
      },
    }),
    (e) => e instanceof DiscoveryError && e.status === 429 && /limit/.test(e.message)
  );
  assert.equal(calls, 1);
});
test('frontend renders source details safely and handles unknown costs', () => {
  const fs = require('node:fs'),
    vm = require('node:vm'),
    path = require('node:path');
  let js = fs
    .readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')
    .split('<script>')[1]
    .split('</script>')[0];
  js = js.replace(/route\(\);\s*$/, '');
  const element = { addEventListener() {}, innerHTML: '' };
  const context = vm.createContext({
    document: { getElementById: () => element },
    window: { addEventListener() {} },
    console,
  });
  vm.runInContext(js, context);
  assert.equal(vm.runInContext('fmtCost(null)', context), 'Unknown — check venue price');
  assert.equal(vm.runInContext("slotLabel('23:00')", context), '11:00 pm–midnight');
  const html = vm.runInContext(
    `optionFacts({window:{date:'2026-12-20'},startTime:'14:00',durationMin:90,area:'Bugis',mapsUrl:'https://maps.example/',cost:18,travelMin:null,sourceUrl:'https://source.example/',sourceTitle:'<img src=x onerror=alert(1)>',priceQuote:'S$18 per person',warnings:['Check hours']})`,
    context
  );
  assert.ok(html.includes('&lt;img'));
  assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('Check hours'));
});
test('unsupported area and missing price remain research leads, not voting options', () => {
  const source = {
    id: 's1',
    url: 'https://venue.example/bayfront',
    title: 'Example Games',
    content: 'Example Games at Sentosa Cove.',
  };
  const [candidate] = validateCandidates(
    { activities: [{ ...raw, area: 'Sentosa Cove', cost: null, priceQuote: '' }] },
    [source]
  );
  assert.equal(candidate.area, 'Sentosa Cove');
  assert.equal(candidate.lat, null);
  assert.equal(candidate.cost, null);
  const o = outing();
  for (const m of o.members) m.preferences.maxTravel = 30;
  const r = generateOptions(o, [candidate]);
  assert.equal(r.ok, false);
  assert.equal(r.review.length, 1);
  assert.match(r.review[0].warnings.join(' '), /budget fit/);
  assert.match(r.review[0].warnings.join(' '), /Travel estimate/);
});
test('tentative mode still rejects known budget/exclusion/time conflicts', () => {
  const o = outing(),
    web = { ...a, discovered: true };
  assert.equal(generateOptions(o, [{ ...web, cost: 100 }]).ok, false);
  o.members[0].preferences.exclusions = ['games'];
  assert.equal(generateOptions(o, [{ ...web, cost: null }]).ok, false);
  o.members[0].preferences.exclusions = [];
  o.members[1].preferences.availability = ['w2'];
  assert.equal(generateOptions(o, [{ ...web, cost: null }]).ok, false);
});
test('fuller source retrieval supplies missing evidence, with bounded usage', async () => {
  const o = outing();
  o.members[0].preferences.budget = 23;
  let extracts = 0;
  const mock = async (url, req) => {
    const body = JSON.parse(req.body);
    if (url.endsWith('/search'))
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              url: 'https://other.example/games',
              title: 'Example Games',
              content: 'Example Games at Sentosa Cove.',
            },
          ],
        }),
      };
    if (url.endsWith('/extract')) {
      extracts++;
      assert.ok(body.urls.length <= 4);
      assert.equal(body.extract_depth, 'basic');
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              url: 'https://other.example/games',
              raw_content: 'Example Games at Sentosa Cove. Adult admission S$18 per person.',
            },
          ],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({ activities: [{ ...raw, area: 'Sentosa Cove' }] }),
            },
          },
        ],
      }),
    };
  };
  const r = await discoverActivities(o, { fetchImpl: mock });
  assert.equal(extracts, 1);
  assert.equal(r.activities[0].cost, 18);
  assert.equal(r.activities[0].area, 'Sentosa Cove');
  assert.match(r.retrievalNotes[0], /fuller text for 1/);
});
test('a supported starting price above the budget is still a known conflict', () => {
  const source = {
    id: 's1',
    url: 'https://venue.example/price',
    title: 'Example Games',
    content: 'Example Games at Sentosa Cove. From S$100 per person.',
  };
  const [candidate] = validateCandidates(
    {
      activities: [
        { ...raw, area: 'Sentosa Cove', cost: 100, priceQuote: 'From S$100 per person.' },
      ],
    },
    [source]
  );
  assert.equal(candidate.cost, null);
  assert.equal(candidate.costFloor, 100);
  assert.equal(generateOptions(outing(), [candidate]).ok, false);
});
test('retired maximum duration is ignored; the group plan and notes reach discovery and change its cache profile', () => {
  const { searchProfile } = require('../discovery');
  const o = outing();
  o.members[0].preferences.maxDuration = 30;
  assert.equal(generateOptions(o, [a]).ok, true);
  o.members[0].preferences.activityCount = 3;
  o.members[1].preferences.activityCount = 2;
  o.members[0].preferences.meal = 'meal';
  o.members[1].preferences.meal = 'none';
  o.members[0].preferences.otherPreferences = 'Quiet indoor place';
  o.members[1].preferences.otherPreferences = 'Somewhere to talk';
  const p = searchProfile(o);
  assert.equal(p.activities, 2);
  assert.equal(p.meal, 'meal');
  assert.equal('maxDuration' in p, false);
  assert.deepEqual(p.notes, ['Quiet indoor place', 'Somewhere to talk']);
  assert.ok(
    p.categories.includes('food'),
    'a wanted meal keeps food in the search even though food is rated lowest'
  );
  assert.equal('startArea' in p, false);
  assert.equal(JSON.stringify(p).includes('Private Alex'), false);
});
test('copy summary includes group plan and uncertainty but no private member data', () => {
  const fs = require('node:fs'),
    vm = require('node:vm'),
    path = require('node:path');
  let js = fs
    .readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')
    .split('<script>')[1]
    .split('</script>')[0]
    .replace(/route\(\);\s*$/, '');
  const context = vm.createContext({
    document: { getElementById: () => ({ addEventListener() {} }) },
    window: { addEventListener() {} },
    console,
  });
  vm.runInContext(js, context);
  const state = {
    status: 'confirmed',
    name: 'Weekend plans',
    confirmed: { optionId: 'o1' },
    options: [
      {
        id: 'o1',
        name: 'Garden visit',
        tentative: true,
        window: { date: '2026-12-20' },
        startTime: '14:00',
        durationMin: 60,
        area: 'Sentosa Cove',
        cost: null,
        sourceUrl: 'https://source.example',
        mapsUrl: 'https://maps.example',
        warnings: ['Price unknown'],
      },
    ],
    you: {
      name: 'SecretName',
      preferences: { startArea: 'SecretStart', budget: 17, otherPreferences: 'SecretNotes' },
    },
  };
  context.state = state;
  const summary = vm.runInContext('planSummary(state)', context);
  assert.match(summary, /TENTATIVE PLAN/);
  assert.match(summary, /Unknown — check venue price/);
  assert.match(summary, /Singapore time/);
  assert.match(summary, /source.example/);
  for (const secret of ['SecretName', 'SecretStart', 'SecretNotes'])
    assert.equal(summary.includes(secret), false);
});
test('written matcha interest is searched even when Food is outside the top three categories', async () => {
  process.env.GEMINI_API_KEY = 'fake-key';
  process.env.TAVILY_API_KEY = 'fake-key';
  const o = outing();
  o.members.forEach((m) => (m.preferences.otherPreferences = 'matcha hopping'));
  const queries = [];
  const mock = async (url, req) => {
    const b = JSON.parse(req.body);
    if (url.endsWith('/extract')) return { ok: true, json: async () => ({ results: [] }) };
    if (url.includes('tavily')) {
      queries.push(b.query);
      return {
        ok: true,
        json: async () => ({
          results: [{ url: sources[0].url, title: sources[0].title, content }],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ activities: [raw] }) } }],
      }),
    };
  };
  const r = await discoverActivities(o, { fetchImpl: mock, now: Date.now() + 12345 });
  assert.equal(queries.length, 5);
  assert.match(queries[0], /matcha hopping outings/);
  assert.match(r.retrievalNotes.join(' '), /broader alternatives/);
});
test('least-satisfied member comes first; written interests break category ties, never hard limits', () => {
  const o = outing();
  o.members.forEach((m) => (m.preferences.otherPreferences = 'matcha hopping'));
  const match = {
    ...a,
    id: 'matcha',
    name: 'Example Tea',
    category: 'food',
    discovered: true,
    sourceExcerpt: 'Example Tea serves matcha drinks.',
  };
  const generic = {
    ...a,
    id: 'gallery',
    category: 'arts',
    discovered: true,
    aiReason: 'Great for matcha hopping',
    sourceExcerpt: 'An art exhibition.',
  };
  const r = generateOptions(o, [generic, match]);
  assert.equal(r.options[0].activityId, 'gallery');
  assert.equal(r.options[1].noteMatch, 2);
  assert.equal(r.options[0].noteMatch, 0);
  o.members.forEach((m) => (m.preferences.ratings.food = 3));
  assert.equal(generateOptions(o, [generic, match]).options[0].activityId, 'matcha');
  o.members[0].preferences.exclusions = ['food'];
  assert.equal(
    generateOptions(o, [generic, match]).options.some((x) => x.activityId === 'matcha'),
    false
  );
  o.members[0].preferences.exclusions = [];
  assert.equal(generateOptions(o, [{ ...match, cost: 31 }]).ok, false);
});

test('curated activity name matches written preferences when fairness is equal', () => {
  const o = outing();
  o.members.forEach((m) => {
    m.preferences.ratings.games = 3;
    m.preferences.otherPreferences = 'Bowling';
  });
  const r = generateOptions(o, [
    { ...a, id: 'a1', name: 'Arcade session' },
    { ...a, id: 'a2', name: 'Bowling session' },
  ]);
  assert.equal(r.options[0].activityId, 'a2');
});
test('empty availability yields an actionable no-shared-hour conflict', () => {
  const o = outing();
  o.members[0].preferences.availability = [];
  const r = generateOptions(o, [a]);
  assert.equal(r.ok, false);
  assert.equal(r.dominant, 'time');
});
test('explicit food and activity ranges use the upper price and reject unsupported amounts', () => {
  const { sourcePriceRange } = require('../discovery');
  for (const q of ['S$10–20 per person', 'SGD 10 to 20 per meal', 'S$10–S$20 per adult']) {
    assert.deepEqual(sourcePriceRange({ cost: 20, priceQuote: q }, { content: q }), {
      low: 10,
      high: 20,
    });
    assert.equal(sourcePriceRange({ cost: 10, priceQuote: q }, { content: q }), null);
  }
  for (const q of [
    'S$10–20 per lane',
    'From S$10–20 per person',
    'S$10–20 per person before GST',
    'S$10–20',
  ])
    assert.equal(sourcePriceRange({ cost: 20, priceQuote: q }, { content: q }), null);
  const q = 'Example Games in Bugis. S$10–20 per person.';
  const [candidate] = validateCandidates(
    { activities: [{ ...raw, cost: 20, priceQuote: 'S$10–20 per person' }] },
    [{ ...sources[0], content: q }]
  );
  assert.equal(candidate.costMin, 10);
  assert.equal(candidate.cost, 20);
  const o = outing();
  o.members[0].preferences.budget = 19;
  assert.equal(generateOptions(o, [candidate]).ok, false);
});

test('source-backed unknown prices fill three cards after known-budget-fit options, never become free', () => {
  const o = outing();
  const known = { ...a, id: 'known', discovered: true, sourceUrl: 'https://venue.example/known' };
  const unknown = {
    ...a,
    id: 'unknown1',
    name: 'Unknown Games',
    discovered: true,
    cost: null,
    sourceUrl: 'https://venue.example/unknown1',
  };
  const unknown2 = {
    ...unknown,
    id: 'unknown2',
    name: 'Other Games',
    sourceUrl: 'https://venue.example/unknown2',
  };
  const expensive = { ...unknown, id: 'expensive', costFloor: 99 };
  const missing = { ...unknown, id: 'unverified', sourceUrl: null };
  const noLocation = { ...unknown, id: 'no-location', lat: null, lng: null };
  o.members.forEach((m) => (m.preferences.maxTravel = 120));
  const r = generateOptions(o, [unknown, known, unknown2, expensive, missing, noLocation]);
  assert.equal(r.options.length, 3);
  assert.equal(r.options[0].activityId, 'known');
  assert.ok(
    r.options
      .slice(1)
      .every(
        (v) =>
          v.conditionalBudget &&
          v.unverifiedChecks.includes('budget fit') &&
          /Price unknown/.test(v.budgetNote)
      )
  );
  assert.equal(unknown.cost, null);
  const { classifyPrice } = require('../pricing');
  assert.equal(classifyPrice(unknown).label, 'Unknown');
  assert.equal(classifyPrice(unknown).sourceUrl, unknown.sourceUrl);
});
test('menu estimates use real text and allow conditional low-end restaurant matches only', () => {
  const { sourcePriceRange, validateCandidates } = require('../discovery');
  const p = 'Mains $10–40';
  const menu = {
    id: 's2',
    url: 'https://venue.example/menu',
    title: 'Example Cafe menu',
    content: 'Example Cafe menu in Bugis. ' + p,
  };
  const location = {
    id: 's1',
    url: 'https://venue.example',
    title: 'Example Cafe',
    content: 'Example Cafe in Bugis.',
  };
  const rawFood = {
    ...raw,
    name: 'Example Cafe',
    category: 'food',
    cost: 40,
    priceQuote: p,
    priceSourceId: 's2',
    durationMin: 60,
  };
  const [food] = validateCandidates({ activities: [rawFood] }, [location, menu]);
  assert.equal(food.costMin, 10);
  assert.equal(food.cost, 40);
  assert.equal(food.priceSourceUrl, menu.url);
  const q = 'Mains: Chicken rice $10, Beef rice $40';
  assert.deepEqual(
    sourcePriceRange({ category: 'food', cost: 40, priceQuote: q }, { content: q }),
    { low: 10, high: 40 }
  );
  assert.equal(
    sourcePriceRange(
      { category: 'food', cost: 40, priceQuote: 'Mains $40, drinks $10' },
      { content: 'Mains $40, drinks $10' }
    ),
    null
  );
  const [wrong] = validateCandidates({ activities: [rawFood] }, [
    location,
    { ...menu, title: 'Unrelated restaurant', content: 'Unrelated restaurant. ' + p },
  ]);
  assert.equal(wrong.cost, null);
  assert.equal(wrong.priceSourceUrl, location.url);
  const o = outing();
  o.windows = [
    { id: 'w0', date: '2026-12-20', slot: '12:00' },
    { id: 'w1', date: '2026-12-20', slot: '13:00' },
  ];
  const r = generateOptions(o, [food]);
  assert.equal(r.ok, true);
  assert.equal(r.options[0].conditionalBudget, true);
  o.members[0].preferences.budget = 9;
  assert.equal(generateOptions(o, [food]).ok, false);
});
test('follow-up queries find price source and replacement venues, keeping unknown prices when necessary', async () => {
  process.env.GEMINI_API_KEY = 'fake-key';
  process.env.TAVILY_API_KEY = 'fake-key';
  const o = outing();
  o.members[0].preferences.budget = 26;
  const calls = [];
  const first = {
    url: 'https://example.com/venue',
    title: 'Example Games',
    content: 'Example Games in Bugis.',
  };
  const foundPrice = {
    url: 'https://example.com/price',
    title: 'Example Games pricing',
    content: 'Example Games in Bugis. Adult admission S$18 per person.',
  };
  const alternatives = {
    url: 'https://example.com/alternatives',
    title: 'Other Games and Third Games',
    content: 'Other Games in Bugis. Adult admission S$15 per person. Third Games in Bugis.',
  };
  let aiCalls = 0;
  const mock = async (url, req) => {
    const b = JSON.parse(req.body);
    if (url.endsWith('/extract')) return { ok: true, json: async () => ({ results: [] }) };
    if (url.endsWith('/search')) {
      calls.push(b.query);
      return {
        ok: true,
        json: async () => ({
          results: b.query.includes('"Example Games"')
            ? [foundPrice]
            : b.query.includes('alternatives')
              ? [alternatives]
              : [first],
        }),
      };
    }
    aiCalls++;
    const sources = JSON.parse(b.messages[1].content).sources;
    const sid = (url) => sources.find((s) => s.url === url)?.id;
    const initial = { ...raw, cost: null, priceQuote: '', sourceId: sid(first.url) };
    const rows =
      aiCalls === 1
        ? [initial]
        : [
            {
              ...initial,
              cost: 18,
              priceQuote: 'Adult admission S$18 per person.',
              priceSourceId: sid(foundPrice.url),
            },
            {
              ...raw,
              name: 'Other Games',
              sourceId: sid(alternatives.url),
              cost: 15,
              priceQuote: 'Adult admission S$15 per person.',
            },
            {
              ...raw,
              name: 'Third Games',
              sourceId: sid(alternatives.url),
              cost: null,
              priceQuote: '',
            },
          ];
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ activities: rows }) } }],
      }),
    };
  };
  const r = await discoverActivities(o, { fetchImpl: mock, now: Date.now() + 56789 });
  assert.equal(aiCalls, 2);
  assert.ok(calls.some((q) => q.includes('"Example Games"')));
  assert.ok(calls.some((q) => q.includes('alternatives')));
  assert.ok(calls.length <= 8);
  assert.equal(r.activities.length, 3);
  assert.equal(r.activities[0].cost, 18);
  assert.equal(r.activities[0].priceSourceUrl, foundPrice.url);
  const ranked = generateOptions(o, r.activities);
  assert.equal(ranked.options.length, 3);
  assert.equal(ranked.options[2].conditionalBudget, true);
  assert.equal(r.activities.find((a) => a.name === 'Third Games').cost, null);
});
const {
  geminiFailure,
  pickModel,
  normModel,
  settings,
  DEFAULT_MODEL,
  DEFAULT_BACKUP_MODEL,
} = require('../discovery');
function geminiEnv(env = {}) {
  for (const k of [
    'GEMINI_API_KEY',
    'GEMINI_API_KEY_BACKUP',
    'GEMINI_MODEL',
    'GEMINI_BACKUP_MODEL',
  ])
    delete process.env[k];
  Object.assign(process.env, { TAVILY_API_KEY: 'fake-key', GEMINI_API_KEY: 'fake-main-key' }, env);
}
const okAnswer = () => ({
  ok: true,
  json: async () => ({
    choices: [{ message: { content: JSON.stringify({ activities: [raw] }) } }],
  }),
});
const chatCalls = [];
// Mock for Tavily plus the Gemini chat and models endpoints. `chat(call)` decides each chat answer.
function geminiMock(chat, models) {
  return async (url, req) => {
    if (url.endsWith('/extract'))
      return {
        ok: true,
        json: async () => ({ results: [{ url: sources[0].url, raw_content: content }] }),
      };
    if (url.includes('tavily'))
      return {
        ok: true,
        json: async () => ({
          results: [{ url: sources[0].url, title: sources[0].title, content }],
        }),
      };
    if (url.endsWith('/openai/models')) return models ? models() : { ok: false, status: 500 };
    assert.ok(
      url.startsWith('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'),
      'Gemini chat calls use the v1beta OpenAI-compatible path'
    );
    const body = JSON.parse(req.body);
    assert.equal(body.response_format.type, 'json_object');
    assert.equal(
      'temperature' in body,
      false,
      'temperature is deprecated on current Gemini models'
    );
    const call = { key: req.headers.Authorization.replace('Bearer ', ''), model: body.model };
    chatCalls.push(call);
    return chat(call);
  };
}
const notFound = (model) => ({
  ok: false,
  status: 404,
  json: async () => [
    {
      error: {
        code: 404,
        message: `models/${model} is not found for API version v1beta, or is not supported for generateContent.`,
        status: 'NOT_FOUND',
      },
    },
  ],
});
const modelList =
  (...ids) =>
  () => ({ ok: true, json: async () => ({ data: ids.map((id) => ({ id: 'models/' + id })) }) });
let budgetN = 60;
const discoverWith = async (mock) => {
  chatCalls.length = 0;
  const o = outing();
  o.members[0].preferences.budget = budgetN++;
  return discoverActivities(o, { fetchImpl: mock });
};

test('the backup is a second Gemini route: the main call keeps priority and the backup runs only when it is out of credits or fails', async () => {
  geminiEnv({ GEMINI_API_KEY_BACKUP: 'fake-backup-key' });
  try {
    let r = await discoverWith(geminiMock(() => okAnswer()));
    assert.deepEqual(
      chatCalls.map((c) => [c.key, c.model]),
      [['fake-main-key', DEFAULT_MODEL]],
      'only the main route is called when it works'
    );
    for (const status of [429, 401, 500]) {
      r = await discoverWith(
        geminiMock((c) => (c.key === 'fake-main-key' ? { ok: false, status } : okAnswer()))
      );
      assert.equal(r.activities[0].name, 'Example Games', 'status ' + status);
      assert.deepEqual(
        chatCalls.map((c) => [c.key, c.model]),
        [
          ['fake-main-key', DEFAULT_MODEL],
          ['fake-backup-key', DEFAULT_BACKUP_MODEL],
        ],
        'main once, then the backup key and backup model: ' + status
      );
      if (status === 429) assert.match(r.retrievalNotes.join(' '), /Gemini backup was used/);
    }
    await assert.rejects(
      discoverWith(geminiMock(() => ({ ok: false, status: 429 }))),
      (e) => e.status === 429 && e.quotaProvider === 'Gemini'
    );
  } finally {
    geminiEnv();
  }
});
test('without a backup key the backup retries the main key on the backup model', async () => {
  geminiEnv();
  try {
    const r = await discoverWith(
      geminiMock((c) => (c.model === DEFAULT_MODEL ? { ok: false, status: 429 } : okAnswer()))
    );
    assert.equal(r.activities[0].name, 'Example Games');
    assert.deepEqual(
      chatCalls.map((c) => [c.key, c.model]),
      [
        ['fake-main-key', DEFAULT_MODEL],
        ['fake-main-key', DEFAULT_BACKUP_MODEL],
      ]
    );
    geminiEnv({ GEMINI_BACKUP_MODEL: DEFAULT_MODEL });
    await assert.rejects(
      discoverWith(geminiMock(() => ({ ok: false, status: 429 }))),
      (e) => e.quotaProvider === 'Gemini'
    );
    assert.equal(
      chatCalls.length,
      1,
      'a backup that would repeat the same key and model is not added'
    );
  } finally {
    geminiEnv();
  }
});
test('a backup key alone works when there is no main key', async () => {
  geminiEnv({ GEMINI_API_KEY: '', GEMINI_API_KEY_BACKUP: 'fake-backup-key' });
  try {
    await discoverWith(geminiMock(() => okAnswer()));
    assert.deepEqual(
      chatCalls.map((c) => [c.key, c.model]),
      [['fake-backup-key', DEFAULT_BACKUP_MODEL]]
    );
  } finally {
    geminiEnv();
  }
});
test('HTTP 404 on a retired model: the app asks which models the key can use, switches once and remembers it', async () => {
  geminiEnv({ GEMINI_MODEL: 'gemini-1.5-flash-retired' });
  try {
    const mock = geminiMock(
      (c) => (c.model === 'gemini-1.5-flash-retired' ? notFound(c.model) : okAnswer()),
      modelList(
        'gemini-1.5-flash-retired',
        'gemini-3.6-flash',
        'gemini-3.5-flash-lite-preview',
        'gemini-3.5-flash-lite',
        'gemini-3.5-flash-tts',
        'text-embedding-004'
      )
    );
    let r = await discoverWith(mock);
    assert.equal(r.activities[0].name, 'Example Games');
    assert.deepEqual(
      chatCalls.map((c) => c.model),
      ['gemini-1.5-flash-retired', 'gemini-3.5-flash-lite'],
      'one 404, then the preferred stable model, not a preview or tts model'
    );
    assert.match(
      r.retrievalNotes.join(' '),
      /gemini-1\.5-flash-retired was not available, so gemini-3\.5-flash-lite was used\. Set GEMINI_MODEL=gemini-3\.5-flash-lite/
    );
    r = await discoverWith(mock);
    assert.deepEqual(
      chatCalls.map((c) => c.model),
      ['gemini-3.5-flash-lite'],
      'the working model is reused: no second 404'
    );
  } finally {
    geminiEnv();
  }
});
test('HTTP 404 with no model list available falls through to the backup route; a persistent 404 is a clear 503', async () => {
  geminiEnv({ GEMINI_MODEL: 'gemini-0.9-gone' });
  try {
    const r = await discoverWith(
      geminiMock((c) => (c.model === 'gemini-0.9-gone' ? notFound(c.model) : okAnswer()))
    ); // models endpoint answers 500
    assert.equal(r.activities[0].name, 'Example Games');
    assert.deepEqual(
      chatCalls.map((c) => c.model),
      ['gemini-0.9-gone', DEFAULT_BACKUP_MODEL]
    );
    geminiEnv({ GEMINI_MODEL: 'gemini-0.8-gone', GEMINI_BACKUP_MODEL: 'gemini-0.7-gone' });
    await assert.rejects(
      discoverWith(geminiMock((c) => notFound(c.model))),
      (e) =>
        e.status === 503 &&
        /could not find or use the configured model/.test(e.message) &&
        !/models\/gemini|NOT_FOUND|generateContent/.test(e.message)
    );
  } finally {
    geminiEnv();
  }
});
test('a models/ prefix, spaces and quotes in GEMINI_MODEL no longer cause 404s', async () => {
  assert.equal(normModel(' "models/gemini-3.5-flash-lite" '), 'gemini-3.5-flash-lite');
  geminiEnv({ GEMINI_MODEL: ' models/gemini-3.5-flash-lite ' });
  try {
    assert.equal(settings().geminiModel, 'gemini-3.5-flash-lite');
    await discoverWith(geminiMock(() => okAnswer()));
    assert.equal(chatCalls[0].model, 'gemini-3.5-flash-lite');
  } finally {
    geminiEnv();
  }
});
test('pickModel prefers current stable text models and never returns the failing one', async () => {
  const pick = (ids, avoid = []) =>
    pickModel('k', new Set(avoid), async () => ({
      ok: true,
      json: async () => ({ data: ids.map((id) => ({ id: 'models/' + id })) }),
    }));
  assert.equal(await pick(['gemini-3.6-flash', 'gemini-3.5-flash-lite']), 'gemini-3.5-flash-lite');
  assert.equal(
    await pick(['gemini-3.6-flash', 'gemini-3.5-flash-lite'], ['gemini-3.5-flash-lite']),
    'gemini-3.6-flash'
  );
  assert.equal(
    await pick([
      'gemini-3.10-flash',
      'gemini-3.9-flash',
      'gemini-4.0-flash-preview',
      'gemini-3.9-flash-image',
    ]),
    'gemini-3.10-flash',
    'unknown newer ids are ordered by version number, not as decimals'
  );
  assert.equal(await pick(['gemini-3.5-flash-tts', 'text-embedding-004']), null);
  assert.equal(
    await pickModel('k', new Set(), async () => {
      throw Error('offline');
    }),
    null
  );
  assert.equal(await pickModel('k', new Set(), async () => ({ ok: false, status: 403 })), null);
});
test('the Gemini request asks for the publicFree flag and for JSON only', async () => {
  geminiEnv();
  try {
    let system = '';
    const inner = geminiMock(() => okAnswer());
    await discoverWith(async (url, req) => {
      if (url.includes('/chat/completions')) system = JSON.parse(req.body).messages[0].content;
      return inner(url, req);
    });
    assert.match(system, /publicFree/);
    assert.match(system, /JSON only/);
  } finally {
    geminiEnv();
  }
});
test('Gemini failures are classified without exposing provider text', () => {
  const missing = geminiFailure(404, { message: 'models/x is not found', status: 'NOT_FOUND' });
  assert.equal(missing.modelNotFound, true);
  assert.equal(missing.status, 503);
  assert.equal(
    geminiFailure(403, { message: 'The model gemini-x is no longer available to new users' })
      .modelNotFound,
    true
  );
  assert.equal(
    geminiFailure(400, { message: 'Too many tokens in context' }).modelNotFound,
    undefined
  );
  assert.match(
    geminiFailure(400, { message: 'Too many tokens in context' }).message,
    /request size/
  );
  const e = geminiFailure(400, { message: 'AIzaSecretKey private user notes' });
  assert.match(e.message, /HTTP 400/);
  assert.doesNotMatch(e.message, /AIza|private user/);
});
test('adult price on a table with other rates is accepted from a short quote', () => {
  const { sourcePrice } = require('../discovery');
  const page = 'Tickets: Adult $18, Child $12, Senior $14. Open daily.';
  assert.equal(
    sourcePrice({ cost: 18, category: 'games', priceQuote: 'Adult $18' }, { content: page }),
    18
  );
});
test('unknown prices trigger a search on the venue own website and pick up the official price', async () => {
  process.env.GEMINI_API_KEY = 'fake-key';
  process.env.TAVILY_API_KEY = 'fake-key';
  const aggregator = 'https://www.tripadvisor.com/games-review';
  const officialPage = 'https://examplegames.sg/tickets';
  const officialText = 'Example Games tickets. Adult $18 per entry. Child $12.';
  let domainSearch = null,
    aiCalls = 0;
  const mock = async (url, req) => {
    const body = JSON.parse(req.body);
    if (url.endsWith('/extract'))
      return {
        ok: true,
        json: async () => ({
          results: body.urls.includes(officialPage)
            ? [{ url: officialPage, raw_content: officialText }]
            : [],
        }),
      };
    if (url.includes('tavily')) {
      if (body.include_domains) {
        domainSearch = body.include_domains[0];
        return {
          ok: true,
          json: async () => ({
            results: [{ url: officialPage, title: 'Example Games Tickets', content: officialText }],
          }),
        };
      }
      if (/official website/.test(body.query))
        return {
          ok: true,
          json: async () => ({
            results: [
              { url: aggregator, title: 'x', content: 'x' },
              { url: 'https://examplegames.sg/', title: 'Example Games', content: 'Home' },
            ],
          }),
        };
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              url: aggregator,
              title: 'Example Games, Bugis',
              content: 'Example Games in Bugis. Fun for friends.',
            },
          ],
        }),
      };
    }
    aiCalls++;
    const priced = body.messages[0].content.includes('second search pass');
    const act = priced
      ? {
          name: 'Example Games',
          category: 'games',
          sourceId: 's1',
          priceSourceId: 's9',
          area: 'Bugis',
          cost: 18,
          priceQuote: 'Adult $18 per entry',
          durationMin: 90,
          reason: 'x',
        }
      : {
          name: 'Example Games',
          category: 'games',
          sourceId: 's1',
          priceSourceId: 's1',
          area: 'Bugis',
          cost: null,
          priceQuote: '',
          durationMin: 90,
          reason: 'x',
        };
    if (priced) {
      const ids = JSON.parse(body.messages[1].content).sources;
      const off = ids.find((s) => s.url === officialPage);
      act.priceSourceId = off.id;
    }
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ activities: [act] }) } }],
      }),
    };
  };
  const o = outing();
  o.members[0].preferences.budget = 33;
  const r = await discoverActivities(o, { fetchImpl: mock });
  assert.equal(domainSearch, 'examplegames.sg');
  assert.equal(r.activities[0].cost, 18);
  assert.match(r.retrievalNotes.join(' '), /own websites/);
});
