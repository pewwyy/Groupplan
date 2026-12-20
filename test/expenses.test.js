const test = require('node:test'),
  assert = require('node:assert/strict');
const { ledger, parseCents } = require('../expenses');
test('integer cents, input bounds and equal splits', () => {
  assert.equal(parseCents('12.34'), 1234);
  assert.equal(parseCents('1.2'), 120);
  for (const x of ['0', '-5', '1.035', '1e2', '10000.01', '', 'Infinity'])
    assert.equal(parseCents(x), null);
  const names = ['Alex', 'Sam', 'Jo'];
  const result = ledger(
    [
      { amountCents: 1000, payer: 'Alex', participants: names },
      { amountCents: 600, payer: 'Sam', participants: ['Sam', 'Jo'] },
    ],
    names
  );
  assert.equal(result.totalCents, 1600);
  assert.equal(
    result.net.reduce((sum, n) => sum + n.cents, 0),
    0
  );
  assert.deepEqual(result.transfers, [
    { from: 'Sam', to: 'Alex', cents: 33 },
    { from: 'Jo', to: 'Alex', cents: 633 },
  ]);
});
test('one participant, person paying on behalf of others and settled group', () => {
  assert.deepEqual(
    ledger([{ amountCents: 500, payer: 'A', participants: ['B'] }], ['A', 'B']).transfers,
    [{ from: 'B', to: 'A', cents: 500 }]
  );
  assert.deepEqual(
    ledger([{ amountCents: 500, payer: 'A', participants: ['A'] }], ['A', 'B']).transfers,
    []
  );
});

test('expense frontend renders safe names and copies suggested repayments', () => {
  const fs = require('node:fs'),
    vm = require('node:vm'),
    path = require('node:path');
  const js = fs
    .readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')
    .split('<script>')[1]
    .split('</script>')[0]
    .replace(/route\(\);\s*$/, '');
  const element = { addEventListener() {}, innerHTML: '', dataset: {} },
    context = vm.createContext({
      document: { getElementById: () => element },
      window: { addEventListener() {} },
      console,
    });
  vm.runInContext(js, context);
  context.state = {
    name: 'Outing',
    members: [{ name: 'Alex' }, { name: '<Sam>' }],
    you: { name: 'Alex' },
    expenses: {
      totalCents: 1000,
      net: [
        { name: 'Alex', cents: 500 },
        { name: '<Sam>', cents: -500 },
      ],
      entries: [
        {
          id: 'test',
          title: '<Dinner>',
          payer: 'Alex',
          amountCents: 1000,
          participants: ['Alex', '<Sam>'],
          canDelete: true,
        },
      ],
      transfers: [{ from: '<Sam>', to: 'Alex', cents: 500 }],
    },
  };
  const form = vm.runInContext('S=state; expenseSection()', context);
  assert.match(form, /&lt;Sam&gt;/);
  assert.match(form, /expenseForm/);
  vm.runInContext('drawExpenseLedger()', context);
  assert.match(element.innerHTML, /&lt;Dinner&gt;/);
  assert.match(element.innerHTML, /S\$5.00/);
  assert.match(vm.runInContext('expenseSummary()', context), /<Sam> pays Alex: S\$5.00/);
});
