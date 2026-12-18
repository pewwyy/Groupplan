// Hourly availability adapter around the existing, unchanged fairness planner.
const { generateOptions: rankOptions } = require('./planner');

function dayPart(hour) {
  return hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening';
}

function fitsDuration(outing, start, durationMin) {
  if (!/^\d{2}:00$/.test(start.slot) || !Number.isFinite(durationMin) || durationMin <= 0) return false;
  const hour = Number(start.slot.slice(0, 2));
  const blocks = Math.ceil(durationMin / 60);
  if (hour + blocks > 24) return false;
  // A partial final hour still needs the full hourly availability block.
  for (let i = 0; i < blocks; i++) {
    const slot = String(hour + i).padStart(2, '0') + ':00';
    const w = outing.windows.find(w => w.date === start.date && w.slot === slot);
    if (!w || !outing.members.every(m => m.preferences?.availability.includes(w.id))) return false;
  }
  return true;
}

function generateOptions(outing, activities, maxOptions = 3) {
  if (!outing.members.length || !outing.members.every(m => m.preferences)) {
    return {ok:false, dominant:'time', message:'Wait until everyone has saved preferences.'};
  }
  const common = outing.windows.filter(w => outing.members.every(m => m.preferences.availability.includes(w.id)))
    .sort((a,b) => (a.date + a.slot).localeCompare(b.date + b.slot));
  if (!common.length) return {ok:false, dominant:'time', message:"There's no hourly block when everyone is available."};
  const candidates = [];
  const blockers = {time:0, excluded:0, budget:0, travel:0};
  for (const a of activities) {
    const starts = common.filter(w => a.slots.includes(dayPart(Number(w.slot.slice(0,2)))) && fitsDuration(outing, w, a.durationMin));
    if (!starts.length) { blockers.time++; continue; }
    // The original planner still handles budgets, exclusions, travel, and labels.
    // Pass only valid starts, adapting hourly labels to its activity day-part input.
    const adapted = {...outing, windows: starts.map(w => ({...w, slot:dayPart(Number(w.slot.slice(0,2)))}))};
    const result = rankOptions(adapted, [a], 1);
    if (!result.ok) { if (result.dominant in blockers) blockers[result.dominant]++; continue; }
    const option = result.options[0];
    const scores = outing.members.map(m => m.preferences.ratings[a.category]);
    candidates.push({...option, avg:scores.reduce((a,b) => a+b,0)/scores.length, activity:a});
  }
  if (!candidates.length) {
    const dominant = Object.keys(blockers).sort((a,b) => blockers[b]-blockers[a])[0];
    return {ok:false, dominant, message:activities.length ? 'All discovered candidates were ruled out by known limits, exclusions or insufficient continuous time.' : 'No source-backed activity candidates were returned.',
      detail:'Primary rejection counts: '+Object.entries(blockers).map(([key,count])=>key+': '+count).join(', ')};
  }
  const compare = (a,b) => b.min-a.min || b.avg-a.avg || (Number.isFinite(a.activity.cost)?a.activity.cost:Infinity)-(Number.isFinite(b.activity.cost)?b.activity.cost:Infinity) || a.activity.id.localeCompare(b.activity.id,'en',{numeric:true});
  candidates.sort(compare);
  const rest = candidates.slice(), picked = [], categories = new Set();
  while (picked.length < maxOptions && rest.length) {
    const choice = rest.find(c => c.min === rest[0].min && !categories.has(c.activity.category)) || rest[0];
    picked.push(choice); categories.add(choice.activity.category); rest.splice(rest.indexOf(choice),1);
  }
  return {ok:true, options:picked.sort(compare).map(({activity,...o},i) => ({...o, id:'o'+(i+1), avg:Math.round(o.avg*10)/10,
    explanation:o.explanation.replace('availability.', 'continuous activity availability (travel time is checked separately as an estimate).')}))};
}
module.exports = {generateOptions, fitsDuration, dayPart};
