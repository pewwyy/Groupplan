const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
test('complete app: web discovery, saved source snapshots, heat map, voting, restart, stale search and missing keys',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gp-ai-test-'));
 for(const f of ['server.js','config.js','planner.js','hourly-planner.js','discovery.js','storage.js','activities.json'])fs.copyFileSync(path.join(__dirname,'..',f),path.join(root,f));
 fs.cpSync(path.join(__dirname,'..','public'),path.join(root,'public'),{recursive:true});
 const mock=path.join(root,'mock.cjs');
 fs.writeFileSync(mock,`global.fetch=async(url,req)=>{
 const missing=require('node:fs').existsSync('unknown-fixture');
 if(url.endsWith('/extract')) return {ok:true,json:async()=>({results:[]})};
 if(url.includes('tavily')) return {ok:true,json:async()=>({results:[{url:'https://example.com/games',title:'Example Games',content:missing?'Example Games at Bayfront.':'Example Games in Bugis. Adult admission S$18 per person.'}]})};
 await new Promise(r=>setTimeout(r,200));
 return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({activities:[{name:'Example Games',category:'games',area:missing?'Bayfront':'Bugis',sourceId:'s1',cost:missing?null:18,priceQuote:missing?'':'Adult admission S$18 per person.',durationMin:90}]})}}]})};};`);
 const port=33000+Math.floor(Math.random()*1000);let proc;
 async function start(keys=true){proc=spawn(process.execPath,['--require',mock,'server.js'],{cwd:root,env:{...process.env,RENDER:'false',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',SUPABASE_SERVICE_ROLE_KEY:'',PORT:String(port),DATA_DIR:path.join(root,'persistent'),GROQ_API_KEY:keys?'fake-key':'',TAVILY_API_KEY:keys?'fake-key':''},stdio:['ignore','pipe','pipe']});
  await new Promise((resolve,reject)=>{proc.stdout.once('data',resolve);proc.once('error',reject);proc.once('exit',c=>reject(Error('Server exited '+c)))});}
 async function stop(){if(proc&&proc.exitCode===null){proc.kill();await new Promise(r=>proc.once('exit',r));}}
 t.after(async()=>{await stop();fs.rmSync(root,{recursive:true,force:true})});
 async function api(method,endpoint,body){const r=await fetch(`http://localhost:${port}${endpoint}`,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,data:await r.json()};}
 async function create(){const c=(await api('POST','/api/outings',{name:'AI test',organiser:'Alex',dates:['2026-12-20'],slots:['14:00','15:00','16:00']})).data;const url='/api/outings/'+c.code;
  const j=(await api('POST',url+'/join',{name:'Sam'})).data;
  const prefs={budget:30,availability:['w1','w2'],startArea:'Clementi',maxTravel:0,ratings:{food:3,outdoors:4,games:5,arts:3,sports:3},exclusions:[]};
  for(const id of [c.memberId,j.memberId])assert.equal((await api('PUT',url+'/preferences',{memberId:id,preferences:prefs})).status,200);
  return {c,j,url,prefs};}
 await start();
 let {c,j,url,prefs}=await create();
 let view=(await api('GET',url+'?me='+c.memberId)).data;
 assert.equal(view.groupAvailability.counts.w1,2);
 assert.equal(fs.existsSync(path.join(root,'persistent','data.json')),true);
 assert.equal(fs.existsSync(path.join(root,'data.json')),false);
 assert.equal((await api('GET','/healthz')).data.status,'ok');assert.equal((await api('GET',url)).data.groupAvailability,null);
 let gen=await api('POST',url+'/generate',{memberId:c.memberId,mode:'web'});assert.equal(gen.status,200);assert.equal(gen.data.discovery.mode,'web');assert.equal(gen.data.options[0].name,'Example Games');assert.equal(gen.data.options[0].startTime,'14:00');assert.ok(gen.data.options[0].sourceUrl);
 const str=JSON.stringify(gen.data);assert.equal(str.includes('fake-key'),false);assert.equal(str.includes(j.memberId),false);
 assert.equal((await api('PUT',url+'/vote',{memberId:c.memberId,optionId:'o1'})).status,200);assert.equal((await api('PUT',url+'/vote',{memberId:j.memberId,optionId:'o1'})).status,200);
 assert.equal((await api('POST',url+'/confirm',{memberId:c.memberId})).data.status,'confirmed');
 await stop();await start();view=(await api('GET',url+'?me='+c.memberId)).data;assert.equal(view.options[0].name,'Example Games');assert.equal(view.status,'confirmed');
 // Regression from the user's run: missing costs and an unmapped area must not suppress voting.
 fs.writeFileSync(path.join(root,'unknown-fixture'),'yes');
 ({c,j,url,prefs}=await create());
 await api('PUT',url+'/preferences',{memberId:c.memberId,preferences:{...prefs,budget:28,maxTravel:30}});
 gen=await api('POST',url+'/generate',{memberId:c.memberId,mode:'web'});
 assert.equal(gen.status,200);assert.equal(gen.data.status,'voting');assert.equal(gen.data.options[0].cost,null);
 assert.equal(gen.data.options[0].tentative,true);assert.equal(gen.data.options[0].travelMin,null);
 assert.equal(gen.data.options[0].area,'Bayfront');assert.equal(gen.data.options[0].unverifiedChecks.includes('budget fit'),true);
 fs.unlinkSync(path.join(root,'unknown-fixture'));
 // A fresh profile bypasses the search cache; concurrent edits must invalidate pending results.
 ({c,j,url,prefs}=await create());await api('PUT',url+'/preferences',{memberId:j.memberId,preferences:{...prefs,budget:29}});
 const pending=api('POST',url+'/generate',{memberId:c.memberId,mode:'web'});
 await new Promise(r=>setTimeout(r,70));
 assert.equal((await api('POST',url+'/generate',{memberId:c.memberId,mode:'web'})).status,409);
 await api('PUT',url+'/preferences',{memberId:j.memberId,preferences:{...prefs,budget:25}});
 assert.equal((await pending).status,409);assert.equal((await api('GET',url+'?me='+c.memberId)).data.status,'collecting');
 await stop();await start(false);({c,j,url}=await create());
 gen=await api('POST',url+'/generate',{memberId:c.memberId,mode:'web'});assert.equal(gen.status,503);assert.match(gen.data.error,/\.env/);
 ({c,j,url}=await create());gen=await api('POST',url+'/generate',{memberId:c.memberId,mode:'sample'});assert.equal(gen.status,200);assert.equal(gen.data.discovery.mode,'sample');assert.ok(gen.data.options.length);
});
