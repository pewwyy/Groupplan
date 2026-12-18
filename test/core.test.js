const test=require('node:test'), assert=require('node:assert/strict');
const {generateOptions,fitsDuration}=require('../hourly-planner');
const {validateCandidates,sourcePrice,discoverActivities,DiscoveryError}=require('../discovery');
function outing(){const windows=['14:00','15:00','16:00'].map((slot,i)=>({id:'w'+i,date:'2026-12-20',slot}));
 const p={budget:30,availability:['w0','w1'],startArea:'Clementi',maxTravel:0,ratings:{food:1,outdoors:4,games:5,arts:3,sports:3},exclusions:[]};
 return {code:'TEST',windows,members:[{name:'Private Alex',id:'secret1',preferences:structuredClone(p)},{name:'Private Sam',id:'secret2',preferences:{...structuredClone(p),ratings:{...p.ratings,games:1}}}]};}
const a={id:'test',name:'Test games',category:'games',lat:1.3,lng:103.85,cost:10,slots:['Afternoon'],durationMin:90};
test('continuous hourly blocks, gaps, partial hour, midnight and fairness',()=>{
 const o=outing();assert.equal(fitsDuration(o,o.windows[0],90),true);assert.equal(fitsDuration(o,o.windows[1],90),false);
 assert.equal(fitsDuration(o,{date:'2026-12-20',slot:'23:00'},90),false);
 const r=generateOptions(o,[a,{...a,id:'outside',category:'outdoors'}]);assert.equal(r.options[0].activityId,'outside');
 o.members[1].preferences.availability=['w0','w2'];assert.equal(generateOptions(o,[a]).ok,false);
});
test('hard limits reject known expensive and excluded activities; unknown cost is not zero',()=>{
 const o=outing();assert.equal(generateOptions(o,[{...a,cost:31}]).ok,false);
 assert.equal(generateOptions(o,[{...a,cost:null}]).ok,false);
 o.members[0].preferences.exclusions=['games'];assert.equal(generateOptions(o,[a]).ok,false);
});
const content='Example Games in Bugis. Adult admission S$18 per person. Free entry for members only.';
const sources=[{id:'s1',url:'https://venue.example/info',title:'Example Games',content}];
const raw={name:'Example Games',category:'games',sourceId:'s1',area:'Bugis',cost:18,priceQuote:'Adult admission S$18 per person.',durationMin:90,reason:'Games suit the group.'};
test('valid source evidence is retained; invented names and source IDs are dropped',()=>{
 const r=validateCandidates({activities:[raw,{...raw,name:'Invented Venue'},{...raw,sourceId:'invented'}]},sources);
 assert.equal(r.length,1);assert.equal(r[0].cost,18);assert.equal(r[0].needsReview,false);assert.equal(r[0].sourceUrl,sources[0].url);
});
test('unsupported price, location and lower-bound prices remain review leads',()=>{
 const r=validateCandidates({activities:[{...raw,priceQuote:'Made up quote',area:'Yishun'}]},sources);
 assert.equal(r[0].cost,null);assert.equal(r[0].lat,null);assert.equal(r[0].needsReview,true);
 for(const q of ['From S$10 per person','S$10 per person for students','S$10–20 per person','S$10 per group'])
  assert.equal(sourcePrice({cost:10,priceQuote:q},{content:q}),null);
});
test('API requests are bounded, use search sources, and exclude personal details',async()=>{
 process.env.GROQ_API_KEY='fake-key';process.env.TAVILY_API_KEY='fake-key';
 let searchCount=0,groqCount=0;
 const mock=async(url,req)=>{
  const body=JSON.parse(req.body), serialized=req.body;
  for(const secret of ['Private Alex','Private Sam','secret1','startArea'])assert.equal(serialized.includes(secret),false);
  if(url.endsWith('/extract'))return {ok:true,json:async()=>({results:[{url:sources[0].url,raw_content:content}]})};
  if(url.includes('tavily')){searchCount++;assert.equal(body.search_depth,'basic');assert.equal(body.auto_parameters,false);return {ok:true,json:async()=>({results:[{url:sources[0].url,title:sources[0].title,content}]})};}
  groqCount++;return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({activities:[raw]})}}]})};
 };
 const o=outing();const r=await discoverActivities(o,{fetchImpl:mock});assert.equal(r.activities[0].name,'Example Games');assert.equal(searchCount,3);assert.equal(groqCount,1);
 const cached=await discoverActivities(o,{fetchImpl:()=>{throw Error('Should use cache')}});assert.equal(cached.cached,true);
});
test('quota errors are clear and do not retry or invoke a paid fallback',async()=>{
 const o=outing();o.members[0].preferences.budget=27;
 let calls=0;await assert.rejects(discoverActivities(o,{fetchImpl:async()=>{calls++;return {ok:false,status:429}}}),e=>e instanceof DiscoveryError&&e.status===429&&/limit/.test(e.message));assert.equal(calls,1);
});
test('frontend renders source details safely and handles unknown costs',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 let js=fs.readFileSync(path.join(__dirname,'..','public','index.html'),'utf8').split('<script>')[1].split('</script>')[0];
 js=js.replace(/route\(\);\s*$/, '');
 const element={addEventListener(){},innerHTML:''};
 const context=vm.createContext({document:{getElementById:()=>element},window:{addEventListener(){}},console});
 vm.runInContext(js,context);
 assert.equal(vm.runInContext('fmtCost(null)',context),'Price needs checking');
 assert.equal(vm.runInContext("slotLabel('23:00')",context),'11:00 pm–midnight');
 const html=vm.runInContext(`optionFacts({window:{date:'2026-12-20'},startTime:'14:00',durationMin:90,area:'Bugis',mapsUrl:'https://maps.example/',cost:18,travelMin:null,sourceUrl:'https://source.example/',sourceTitle:'<img src=x onerror=alert(1)>',priceQuote:'S$18 per person',warnings:['Check hours']})`,context);
 assert.ok(html.includes('&lt;img'));assert.equal(html.includes('<img src=x'),false);assert.ok(html.includes('Check hours'));
});
test('regression: unsupported area and missing price remain tentative voting options',()=>{
 const source={id:'s1',url:'https://venue.example/bayfront',title:'Example Games',content:'Example Games at Bayfront.'};
 const [candidate]=validateCandidates({activities:[{...raw,area:'Bayfront',cost:null,priceQuote:''}]},[source]);
 assert.equal(candidate.area,'Bayfront');assert.equal(candidate.lat,null);assert.equal(candidate.cost,null);
 const o=outing();for(const m of o.members)m.preferences.maxTravel=30;
 const r=generateOptions(o,[candidate]);assert.equal(r.ok,true);assert.equal(r.options[0].tentative,true);
 assert.deepEqual(r.options[0].unverifiedChecks,['budget fit','travel fit']);
 assert.equal(r.options[0].explanation.includes('Fits everyone'),false);
});
test('tentative mode still rejects known budget/exclusion/time conflicts',()=>{
 const o=outing(),web={...a,discovered:true};
 assert.equal(generateOptions(o,[{...web,cost:100}]).ok,false);
 o.members[0].preferences.exclusions=['games'];assert.equal(generateOptions(o,[{...web,cost:null}]).ok,false);
 o.members[0].preferences.exclusions=[];o.members[1].preferences.availability=['w2'];
 assert.equal(generateOptions(o,[{...web,cost:null}]).ok,false);
});
test('fuller source retrieval supplies missing evidence, with bounded usage',async()=>{
 const o=outing();o.members[0].preferences.budget=23;
 let extracts=0;
 const mock=async(url,req)=>{
  const body=JSON.parse(req.body);
  if(url.endsWith('/search'))return {ok:true,json:async()=>({results:[{url:'https://other.example/games',title:'Example Games',content:'Example Games at Bayfront.'}]})};
  if(url.endsWith('/extract')){extracts++;assert.ok(body.urls.length<=4);assert.equal(body.extract_depth,'basic');return {ok:true,json:async()=>({results:[{url:'https://other.example/games',raw_content:'Example Games at Bayfront. Adult admission S$18 per person.'}]})};}
  return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({activities:[{...raw,area:'Bayfront'}]})}}]})};
 };
 const r=await discoverActivities(o,{fetchImpl:mock});assert.equal(extracts,1);assert.equal(r.activities[0].cost,18);assert.equal(r.activities[0].area,'Bayfront');
 assert.match(r.retrievalNotes[0],/fuller text for 1/);
});
test('a supported starting price above the budget is still a known conflict',()=>{
 const source={id:'s1',url:'https://venue.example/price',title:'Example Games',content:'Example Games at Bayfront. From S$100 per person.'};
 const [candidate]=validateCandidates({activities:[{...raw,area:'Bayfront',cost:100,priceQuote:'From S$100 per person.'}]},[source]);
 assert.equal(candidate.cost,null);assert.equal(candidate.costFloor,100);
 assert.equal(generateOptions(outing(),[candidate]).ok,false);
});
