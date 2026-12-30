import test from 'node:test'
import assert from 'node:assert/strict'
import {webcrypto,randomUUID} from 'node:crypto'
import {FeedbackGate,ingress} from './worker.mjs'
if(!globalThis.crypto)globalThis.crypto=webcrypto
const now=Date.UTC(2026,11,30,19,0),DAY=86400000
const draft=(submissionId=randomUUID(),description='Test @team <person>')=>({schema:1,submissionId,consent:true,category:'bug',title:'Test @team https://example.invalid',description,technical:{version:'0.1.0-alpha.11',platform:'win32',arch:'x64'}})
const env={FEEDBACK_ENABLED:'true',GITHUB_APP_ID:'123',GITHUB_APP_PRIVATE_KEY:'x'.repeat(600),IP_HASH_SECRET:'test-secret-'.repeat(4)}
function fixture(mode='ok'){
 let state,alarm=null,last=Promise.resolve(),posts=0,gets=0,patches=0,t=now,release=null
 const storage={
  async get(){return state?structuredClone(state):undefined},
  async put(_,x){state=structuredClone(x)},
  async delete(){state=null},
  async getAlarm(){return alarm},
  async setAlarm(x){alarm=x},
  transaction(fn){const next=last.then(()=>fn(storage));last=next.catch(()=>{});return next}
 }
 const fetcher=async(url,o)=>{
  assert.equal(o.redirect,'manual');assert.equal(o.headers.Authorization,'Bearer private-test-only')
  if(o.method==='GET'){
   gets++;assert.equal(url,'https://api.github.com/repos/InterTakt/feedback')
   return new Response(JSON.stringify({private:mode==='private',visibility:mode==='private'?'private':'public',has_issues:true,full_name:'InterTakt/feedback'}))
  }
  if(o.method==='PATCH'){patches++;assert.equal(url,'https://api.github.com/repos/InterTakt/feedback/issues/1');assert.deepEqual(JSON.parse(o.body),{state:'closed',state_reason:'completed'});return new Response(JSON.stringify({number:1,state:'closed',closed_by:{login:'intertakt-feedback[bot]'}}),{status:200})}
  posts++;assert.equal(url,'https://api.github.com/repos/InterTakt/feedback/issues')
  const b=JSON.parse(o.body);if(mode!=='test-close'){assert.ok(b.title.includes('＠team'));assert.ok(b.title.includes('：//'))};assert.ok(b.body.includes('    '))
  assert.ok(!JSON.stringify(b).includes('submissionId'));assert.ok(!JSON.stringify(b).includes('private-test-only'))
  if(mode==='timeout')throw Error('timeout')
  if(mode==='pending')await new Promise(r=>release=r)
  return new Response(JSON.stringify({number:posts,user:{type:'Bot',login:'intertakt-feedback[bot]'},html_url:'private url',secret:'must not leak'}),{status:201})
 }
 const gate=new FeedbackGate({storage},env,{now:()=>t,fetch:fetcher,mint:async()=>{if(mode==='auth-error')throw Error('bot-installation-http-404');if(mode==='unknown-auth-error')throw Error('SECRET-MUST-NOT-LEAK');return {token:'private-test-only',expires:now+60*60000,actor:'intertakt-feedback[bot]'}}})
 const binding={idFromName(x){assert.equal(x,'public-feedback-v1');return x},get(){return{fetch:(url,o)=>gate.fetch(new Request(url,o))}}}
 const invoke=(p,ip='192.0.2.1',headers={})=>ingress(new Request('https://worker.invalid/v1/report',{method:'POST',headers:{'Content-Type':'application/json','CF-Connecting-IP':ip,...headers},body:JSON.stringify(p)}),{...env,GATE:binding},t)
 return {invoke,gate,storage,status:()=>({posts,gets,patches,state,alarm}),setTime:x=>{t=x},release:()=>release?.()}
}
test('public scoped API and duplicate request id, report details not returned or stored',async()=>{
 const f=fixture(),p=draft();let r=await f.invoke(p);assert.equal(r.status,201);assert.deepEqual(await r.json(),{ok:true,reference:'IT-1'})
 r=await f.invoke(p);assert.equal(r.status,201);assert.equal((await r.json()).reference,'IT-1')
 assert.equal(f.status().posts,1);assert.equal(f.status().gets,1)
 const stored=JSON.stringify(f.status().state);for(const x of ['192.0.2.1','Test @team','private-test-only','private url'])assert.ok(!stored.includes(x))
 r=await f.invoke({...p,description:'changed'});assert.equal(r.status,409);assert.equal(f.status().posts,1)
})
test('unexpected private repository fails closed, no upstream issue',async()=>{const f=fixture('private');const r=await f.invoke(draft());assert.equal(r.status,503);assert.equal((await r.json()).diagnostic,'repository-not-confirmed');assert.equal(f.status().posts,0);assert.equal(f.status().gets,1)})
test('timeout pending/unknown prevents any repeat upstream create',async()=>{const f=fixture('timeout'),p=draft();assert.equal((await f.invoke(p)).status,409);assert.equal((await f.invoke(p)).status,409);assert.equal(f.status().posts,1)})
test('simultaneous duplicate reserved before outbound POST',async()=>{const f=fixture('pending'),p=draft();let first=f.invoke(p);for(let i=0;i<100&&!f.status().posts;i++)await new Promise(r=>setTimeout(r,5));assert.equal(f.status().posts,1);assert.equal((await f.invoke(p)).status,409);f.release();assert.equal((await first).status,201);assert.equal(f.status().posts,1)})
test('limits: per-IP bucket/day, global max, expiry',async()=>{
 const f=fixture();for(let i=0;i<3;i++)assert.equal((await f.invoke(draft())).status,201);assert.equal((await f.invoke(draft())).status,429)
 for(let b=1;b<=2;b++){f.setTime(now+b*600000);for(let i=0;i<3;i++)assert.equal((await f.invoke(draft())).status,201)}
 f.setTime(now+1800000);assert.equal((await f.invoke(draft())).status,201);assert.equal((await f.invoke(draft())).status,429)
 for(let i=0;i<50;i++)assert.equal((await f.invoke(draft(),'192.0.2.'+(i+2))).status,201);assert.equal((await f.invoke(draft(),'192.0.2.252')).status,429);assert.equal(f.status().posts,60)
 f.setTime(now+8*DAY);await f.gate.alarm();assert.equal(f.status().state,null)
})
test('reject invalid, unconsented, oversized, malformed headers, disabled, GET',async()=>{
 const f=fixture();assert.equal((await f.invoke({...draft(),consent:false})).status,400);assert.equal((await f.invoke({...draft(),extra:'x'})).status,400);assert.equal((await f.invoke(draft(undefined,'x'.repeat(13000)))).status,400);assert.equal((await f.invoke(draft(),'192.0.2.1',{'Content-Encoding':'gzip'})).status,415);assert.equal(f.status().posts,0)
 const r=await ingress(new Request('https://worker.invalid/v1/report'),env,now);assert.equal(r.status,405)
})

test('safe preflight diagnostics, never raw errors and no issue POST',async()=>{for(const [mode,diagnostic] of [['auth-error','bot-installation-http-404'],['unknown-auth-error','bot-connection']]){const f=fixture(mode),p=draft();for(let i=0;i<2;i++){const r=await f.invoke(p);assert.equal(r.status,503);assert.deepEqual(await r.json(),{ok:false,code:'unavailable',diagnostic})}assert.equal(f.status().posts,0);assert.equal(f.status().gets,0);assert.ok(!JSON.stringify(f.status().state).includes('SECRET-MUST-NOT-LEAK'))}})

test('only exact one-time setup report closes by bot; normal reports never close',async()=>{const f=fixture('test-close'),p={schema:1,submissionId:'50f4818d-2156-4159-b641-80e76590f62a',consent:true,category:'bug',title:'[Einrichtungstest] Feedback-Bot',description:'Rein technischer Einrichtungstest; keine echten Spielerdaten.'};assert.equal((await f.invoke({...p,submissionId:randomUUID()})).status,201);assert.equal(f.status().patches,0);const g=fixture('test-close');assert.equal((await g.invoke(p)).status,201);assert.equal(g.status().patches,1);assert.equal((await g.invoke(p)).status,201);assert.equal(g.status().patches,1)})
