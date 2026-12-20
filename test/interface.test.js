const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const js = html
  .split('<script>')[1]
  .split('</script>')[0]
  .replace(/route\(\);\s*$/, '');
function setup() {
  const elements = {};
  const get = (id) =>
    (elements[id] ??= {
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
  const run = (code) => vm.runInContext(code, context);
  run(js);
  context.state = {
    status: 'collecting',
    windows: [{ id: 'w1', slot: '14:00', date: '2027-01-02' }],
    members: [{ name: 'A', submitted: true }],
    you: { name: 'A', isOrganiser: true, preferences: null },
    options: [],
    groupAvailability: null,
  };
  run('S=state');
  return { get, run, context };
}
test('AI action is the only recommendation control and the wizard lists all MRT origins', () => {
  const { run, get } = setup();
  const form = run('prefsForm()');
  assert.equal((form.match(/<section data-step=/g) || []).length, 3);
  assert.equal(
    (
      form
        .split('<datalist')[1]
        .split('</datalist>')[0]
        .match(/<option /g) || []
    ).length,
    146
  );
  run('drawLive()');
  assert.match(get('actions').innerHTML, /Find outings with AI/);
  assert.doesNotMatch(html, /discoveryMode/);
});
test('wizard navigation preserves values and blocks invalid stations', () => {
  const { get, run } = setup(),
    form = get('pForm');
  const panels = [0, 1, 2].map((i) => ({ dataset: { step: i }, hidden: i !== 0 }));
  form.querySelector = (x) => (x.startsWith('#') ? get(x.slice(1)) : null);
  form.querySelectorAll = (x) => (x === '[data-step]' ? panels : []);
  get('agrid').querySelectorAll = () => [];
  run('wirePrefsForm()');
  get('nextStep').onclick();
  assert.equal(panels[1].hidden, false);
  get('budget').value = '25';
  get('area').value = 'Imaginary';
  get('nextStep').onclick();
  assert.match(get('perr').innerHTML, /station/);
  assert.equal(panels[1].hidden, false);
  get('area').value = 'tampines';
  get('nextStep').onclick();
  assert.equal(panels[2].hidden, false);
  assert.equal(get('area').value, 'Tampines');
  get('prevStep').onclick();
  assert.equal(get('budget').value, '25');
});
test('voting compares three choices with escaped names, time, ratings and active vote', () => {
  const { run, get, context } = setup();
  context.state.status = 'voting';
  context.state.you.vote = 'o2';
  context.state.options = [1, 2, 3].map((i) => ({
    id: 'o' + i,
    name: '<Venue ' + i + '>',
    area: 'Bugis',
    category: 'games',
    window: context.state.windows[0],
    durationMin: 90,
    startTime: '14:00',
    cost: 12,
    travelMin: 20,
    groupFit: {
      maxTravelMin: 35,
      memberCount: 2,
      travelKnownCount: 2,
      averageRating: 4,
      lowestRating: 3,
    },
    fairness: 'Good',
    explanation: 'Group fit',
  }));
  run('drawMain()');
  const body = get('main').innerHTML;
  assert.equal((body.match(/data-act="vote"/g) || []).length, 3);
  assert.match(body, /&lt;Venue 1&gt;/);
  assert.match(body, /Your vote/);
  assert.match(body, /3:30 pm/);
  assert.match(body, /35 min/);
});
test('quota notice appears in the confirmed plan clipboard summary', () => {
  const { context, run } = setup();
  Object.assign(context.state, {
    status: 'confirmed',
    confirmed: { optionId: 'o1' },
    discovery: { fallback: 'quota' },
    options: [
      {
        id: 'o1',
        name: 'Museum',
        startTime: '14:00',
        durationMin: 90,
        area: 'Bugis',
        cost: 10,
        window: context.state.windows[0],
      },
    ],
  });
  assert.match(run('planSummary()'), /curated backup/);
});

test('unknown-price card shows a visible source link and budget warning', () => {
  const { run, context } = setup();
  context.option = {
    id: 'o1',
    name: 'Example Activity',
    category: 'games',
    area: 'Bugis',
    window: context.state.windows[0],
    durationMin: 60,
    startTime: '14:00',
    cost: null,
    priceLabel: 'Unknown',
    priceSourceUrl: 'https://example.com/venue',
    sourceUrl: 'https://example.com/venue',
    conditionalBudget: true,
    budgetNote: 'Price unknown — budget fit is not verified.',
    fairness: 'Group fit',
  };
  const body = run('comparisonCard(option,null)');
  assert.match(body, /<strong>Unknown<\/strong>/);
  assert.match(body, /href="https:\/\/example.com\/venue"/);
  assert.match(body, /Check venue pricing/);
  assert.match(body, /budget fit is not verified/);
  assert.doesNotMatch(body, /<strong>Free<\/strong>/);
});
test('saved availability merges consecutive hours into ranges per date', () => {
  const { run, context } = setup();
  const hrs = ['08:00', '09:00', '10:00', '13:00', '14:00', '15:00'];
  context.state.windows = [
    ...hrs.map((slot, i) => ({ id: 'a' + i, date: '2026-12-15', slot })),
    { id: 'b0', date: '2026-12-16', slot: '19:00' },
    { id: 'b1', date: '2026-12-16', slot: '20:00' },
  ];
  context.state.you.preferences = {
    budget: 20,
    availability: context.state.windows.map((w) => w.id),
    startArea: 'Bugis',
    maxTravel: 0,
    ratings: {},
    exclusions: [],
    dietary: [],
  };
  assert.deepEqual(JSON.parse(run('JSON.stringify(fmtAvailability(S.windows))')), [
    'Tue, 15 Dec: 8 am–11 am / 1 pm–4 pm',
    'Wed, 16 Dec: 7 pm–9 pm',
  ]);
});
