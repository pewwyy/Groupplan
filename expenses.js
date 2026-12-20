// Equal splitting in integer Singapore cents. Member references are display names,
// never the private membership tokens used to authorize requests.
function parseCents(value) {
  const s = String(value ?? '').trim();
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(s)) return null;
  const [whole, fraction = ''] = s.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return cents > 0 && cents <= 1000000 ? cents : null;
}
function ledger(expenses, names) {
  const balances = Object.fromEntries(names.map((n) => [n, 0]));
  let totalCents = 0;
  for (const e of expenses) {
    totalCents += e.amountCents;
    balances[e.payer] += e.amountCents;
    const base = Math.floor(e.amountCents / e.participants.length);
    const extra = e.amountCents % e.participants.length;
    // Stable outing-member order allocates indivisible cents.
    e.participants.forEach((name, i) => {
      balances[name] -= base + (i < extra ? 1 : 0);
    });
  }
  const net = names.map((name) => ({ name, cents: balances[name] }));
  const debtors = net.filter((n) => n.cents < 0).map((n) => ({ name: n.name, cents: -n.cents }));
  const creditors = net.filter((n) => n.cents > 0).map((n) => ({ ...n }));
  const transfers = [];
  let i = 0,
    j = 0;
  while (i < debtors.length && j < creditors.length) {
    const cents = Math.min(debtors[i].cents, creditors[j].cents);
    transfers.push({ from: debtors[i].name, to: creditors[j].name, cents });
    debtors[i].cents -= cents;
    creditors[j].cents -= cents;
    if (!debtors[i].cents) i++;
    if (!creditors[j].cents) j++;
  }
  return { totalCents, net, transfers };
}
module.exports = { parseCents, ledger };
