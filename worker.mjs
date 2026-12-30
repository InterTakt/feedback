import {normalizePayload,issueFields,boundedJson,MAX_BYTES} from './feedback-contract.mjs'
import {botConfigured,mintInstallationToken} from './github-app-auth.mjs'
const REPO='https://api.github.com/repos/InterTakt/feedback/issues'
const DAY=86400000,BUCKET=600000,KEEP=7*DAY
const json=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
const err=(status,code)=>json(status,{ok:false,code})
const good=n=>json(201,{ok:true,reference:'IT-'+n})
const botDiagnostic=e=>typeof e?.message==='string'&&/^bot-(?:key-invalid|installation-(?:scope|request|response|http-[1-5][0-9]{2})|token-(?:scope|repository|request|response|http-[1-5][0-9]{2}))$/.test(e.message)?e.message:'bot-connection'
const unavailable=code=>json(503,{ok:false,code:'unavailable',diagnostic:code})
const enc=new TextEncoder()
const hex=x=>[...new Uint8Array(x)].map(b=>b.toString(16).padStart(2,'0')).join('')
async function ipKey(ip,secret,day){
 if(typeof secret!=='string'||secret.length<32||typeof ip!=='string'||!ip||ip.length>100)throw Error('unavailable')
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return hex(await crypto.subtle.sign('HMAC',key,enc.encode(day+':'+ip)))
}
const digest=async x=>hex(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(x))))
export async function ingress(request,env,now=Date.now()){
 try{
  const u=new URL(request.url)
  if(u.protocol==='https:'&&u.pathname==='/health'&&!u.search&&!u.hash&&request.method==='GET')return json(200,{ok:true,enabled:env.FEEDBACK_ENABLED==='true'&&!!env.GATE&&botConfigured(env)&&!!env.IP_HASH_SECRET});
  if(u.protocol!=='https:'||u.pathname!=='/v1/report'||u.search||u.hash)return err(404,'not-found')
  if(request.method!=='POST')return err(405,'method')
  if(env.FEEDBACK_ENABLED!=='true'||!env.GATE||!botConfigured(env)||!env.IP_HASH_SECRET)return err(503,'disabled')
  if((request.headers.get('content-type')??'').split(';')[0].trim().toLowerCase()!=='application/json'||!['','identity'].includes((request.headers.get('content-encoding')??'').toLowerCase()))return err(415,'type')
  // Only Cloudflare's ingress-set connecting IP; do not honor spoofable
  // forwarded headers. No raw IP or user text persisted or logged.
  const day=Math.floor(now/DAY),key=await ipKey(request.headers.get('CF-Connecting-IP'),env.IP_HASH_SECRET,day)
  if(env.EDGE_LIMIT){const r=await env.EDGE_LIMIT.limit({key});if(!r.success)return err(429,'rate')}
  let payload;try{payload=normalizePayload(await boundedJson(request,MAX_BYTES))}catch{return err(400,'invalid')}
  const stub=env.GATE.get(env.GATE.idFromName('public-feedback-v1'))
  return await stub.fetch('https://internal.invalid/accept',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({payload,key,day})})
 }catch{return err(503,'unavailable')}
}
export default {fetch:(request,env)=>ingress(request,env)}
// One globally serialized durable reservation ledger. Tiny project: <=60
// accepted requests/day. Only UUID, digest, status, reference, timestamps and
// short-lived pseudonymous rate counters persisted, never report content.
export class FeedbackGate{
 constructor(ctx,env,deps={}){this.ctx=ctx;this.env=env;this.now=deps.now??Date.now;this.fetcher=deps.fetch??((...args)=>globalThis.fetch(...args));this.botToken=null;this.botPending=null;this.mint=deps.mint??mintInstallationToken}
 async bot(){
  if(this.botToken&&this.botToken.expires>this.now()+120000)return this.botToken
  if(!this.botPending)this.botPending=this.mint(this.env,this.fetcher,this.now()).then(t=>{this.botToken=t;return t}).finally(()=>{this.botPending=null})
  return this.botPending
 }
 #newState(now){return {day:Math.floor(now/DAY),bucket:Math.floor(now/BUCKET),global:0,ipDay:{},ipBucket:{},reports:{}}}
 #prune(s,now){
  const d=Math.floor(now/DAY),b=Math.floor(now/BUCKET)
  if(s.day!==d){s.day=d;s.global=0;s.ipDay={}}
  if(s.bucket!==b){s.bucket=b;s.ipBucket={}}
  for(const [k,r] of Object.entries(s.reports))if(now-r.created>KEEP)delete s.reports[k]
  return s
 }
 async fetch(request){
  if(this.env.FEEDBACK_ENABLED!=='true'||!botConfigured(this.env))return err(503,'disabled')
  let x,payload
  try{x=await boundedJson(request,MAX_BYTES+1024);payload=normalizePayload(x.payload);if(typeof x.key!=='string'||!/^[a-f0-9]{64}$/.test(x.key)||x.day!==Math.floor(this.now()/DAY))return err(400,'invalid')}catch{return err(400,'invalid')}
  const now=this.now(),id='r:'+payload.submissionId,hash=await digest(payload),ip='i:'+x.key,store=this.ctx.storage
  let reservation
  try{
   reservation=await store.transaction(async tx=>{
    const s=this.#prune(await tx.get('state')??this.#newState(now),now),r=s.reports[id]
    if(r)return r.hash!==hash?{state:'conflict'}:r
    if(s.global>=60||(s.ipDay[ip]??0)>=10||(s.ipBucket[ip]??0)>=3)return {state:'rate'}
    s.global++;s.ipDay[ip]=(s.ipDay[ip]??0)+1;s.ipBucket[ip]=(s.ipBucket[ip]??0)+1
    s.reports[id]={state:'pending',hash,created:now};await tx.put('state',s)
    return {state:'reserved'}
   })
  }catch{return err(503,'unavailable')}
  if(reservation.state==='success')return good(reservation.number)
  if(reservation.state==='rate')return err(429,'rate')
  if(reservation.state==='failed'&&reservation.diagnostic)return unavailable(reservation.diagnostic)
  if(reservation.state!=='reserved')return err(409,'uncertain')
  // Ensure cleanup scheduled. Failure here cannot permit a duplicate;
  // pending record was persisted before any external side effect.
  try{if(await store.getAlarm()===null)await store.setAlarm(now+DAY)}catch{}
  let result={state:'unknown'},stage='bot'
  try{
   const bot=await this.bot()
   stage='repository';const metaRes=await this.fetcher(REPO.slice(0,-7),{method:'GET',redirect:'manual',headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+bot.token,'X-GitHub-Api-Version':'2022-11-28','User-Agent':'InterTakt-Public-Feedback-Relay'},signal:AbortSignal.timeout(6000)})
   const meta=metaRes.status===200?await boundedJson(metaRes,128*1024):null
   if(metaRes.status!==200)await metaRes.body?.cancel()
   // The chosen public visibility must be verified before sending.
   if(!meta||meta.private!==false||meta.visibility!=='public'||typeof meta.full_name!=='string'||meta.full_name.toLowerCase()!=='intertakt/feedback'||meta.has_issues!==true)throw Error('public repository not confirmed')
   stage='submit';const r=await this.fetcher(REPO,{method:'POST',redirect:'manual',headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+bot.token,'X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/json','User-Agent':'InterTakt-Public-Feedback-Relay'},body:JSON.stringify(issueFields(payload)),signal:AbortSignal.timeout(10000)})
   if(r.status===201){
    // GitHub issue response includes private metadata; only number used.
    const z=await boundedJson(r,128*1024)
    if(Number.isSafeInteger(z.number)&&z.number>0&&z.number<=999999999&&z.user?.type==='Bot'&&z.user?.login?.toLowerCase()===bot.actor.toLowerCase()){
     // Single authorized installation test only; never closes any other report.
     if(payload.submissionId==='50f4818d-2156-4159-b641-80e76590f62a'&&payload.category==='bug'&&payload.title==='[Einrichtungstest] Feedback-Bot'&&payload.description==='Rein technischer Einrichtungstest; keine echten Spielerdaten.'&&!payload.technical){
      const closed=await this.fetcher(REPO+'/'+z.number,{method:'PATCH',redirect:'manual',headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+bot.token,'X-GitHub-Api-Version':'2022-11-28','Content-Type':'application/json','User-Agent':'InterTakt-Public-Feedback-Relay'},body:JSON.stringify({state:'closed',state_reason:'completed'}),signal:AbortSignal.timeout(10000)})
      if(closed.status!==200){await closed.body?.cancel();throw Error('test close not confirmed')}
      const check=await boundedJson(closed,128*1024);if(check.number!==z.number||check.state!=='closed'||check.closed_by?.login?.toLowerCase()!==bot.actor.toLowerCase())throw Error('test close not confirmed')
     }
     result={state:'success',number:z.number}
    }
   }else{await r.body?.cancel();result={state:[400,401,403,404,410,422,429].includes(r.status)?'failed':'unknown'}}
  }catch(e){if(stage!=='submit')result={state:'failed',diagnostic:stage==='bot'?botDiagnostic(e):'repository-not-confirmed'}}
  try{
   await store.transaction(async tx=>{const s=await tx.get('state'),r=s?.reports[id];if(!r||r.state!=='pending'||r.hash!==hash)throw Error('reservation missing');s.reports[id]={...r,...result};await tx.put('state',s)})
  }catch{return err(409,'uncertain')}
  return result.state==='success'?good(result.number):result.state==='failed'?(result.diagnostic?unavailable(result.diagnostic):err(503,'unavailable')):err(409,'uncertain')
 }
 async alarm(){
  const store=this.ctx.storage,now=this.now()
  const keep=await store.transaction(async tx=>{const old=await tx.get('state');if(!old)return false;const s=this.#prune(old,now);if(!Object.keys(s.reports).length&&!Object.keys(s.ipDay).length&&!Object.keys(s.ipBucket).length){await tx.delete('state');return false}await tx.put('state',s);return true})
  if(keep)await store.setAlarm(now+DAY)
 }
}
