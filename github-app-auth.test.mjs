import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,verify,webcrypto} from 'node:crypto'
import {makeAppJwt,mintInstallationToken,botConfigured} from './github-app-auth.mjs'
if(!globalThis.crypto)globalThis.crypto=webcrypto
const now=Date.UTC(2026,11,30,19,58),{publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048}),id='12345'
const env=type=>({GITHUB_APP_ID:id,GITHUB_APP_PRIVATE_KEY:privateKey.export({format:'pem',type})})
function check(jwt){
 const [h,p,s]=jwt.split('.');assert.equal(JSON.parse(Buffer.from(h,'base64url')).alg,'RS256')
 const payload=JSON.parse(Buffer.from(p,'base64url'))
 assert.deepEqual(payload,{iat:Math.floor(now/1000)-60,exp:Math.floor(now/1000)+540,iss:id})
 assert.ok(verify('RSA-SHA256',Buffer.from(h+'.'+p),publicKey,Buffer.from(s,'base64url')))
}
const goodIns={id:88,app_id:12345,app_slug:'intertakt-feedback',target_type:'Organization',account:{login:'InterTakt'},repository_selection:'selected'}
const goodToken={token:'test-short-lived-installation-token',expires_at:new Date(now+3600000).toISOString(),permissions:{issues:'write',metadata:'read'},repository_selection:'selected',repositories:[{full_name:'InterTakt/feedback'}]}
test('JWT signed with exact RSA PKCS1 or PKCS8 key, bounded lifetime',async()=>{
 for(const t of ['pkcs1','pkcs8'])check(await makeAppJwt(env(t),now))
 assert.equal(botConfigured({GITHUB_ISSUES_TOKEN:'old-pat'}),false)
 await assert.rejects(()=>makeAppJwt({...env('pkcs1'),GITHUB_APP_ID:'invalid'},now))
 await assert.rejects(()=>makeAppJwt({...env('pkcs1'),GITHUB_APP_PRIVATE_KEY:'x'.repeat(600)},now))
})
test('installation identity, repository and permission scope verified; no personal token fallback',async()=>{
 let calls=0
 const fetcher=async(url,o)=>{calls++;assert.equal(o.redirect,'manual');check(o.headers.Authorization.slice(7))
 if(o.method==='GET'){assert.equal(url,'https://api.github.com/repos/InterTakt/feedback/installation');return new Response(JSON.stringify(goodIns))}
 assert.equal(url,'https://api.github.com/app/installations/88/access_tokens');assert.deepEqual(JSON.parse(o.body),{repositories:['feedback'],permissions:{issues:'write'}})
 return new Response(JSON.stringify(goodToken),{status:201})}
 assert.deepEqual(await mintInstallationToken(env('pkcs1'),fetcher,now),{token:goodToken.token,expires:now+3600000,actor:'intertakt-feedback[bot]'});assert.equal(calls,2)
})
test('reject wrong owner, actor, app, broad repository selection and excessive token rights',async()=>{
 for(const patch of [{account:{login:'Wrong'}},{app_slug:'personal-name'},{app_id:999},{repository_selection:'all'},{target_type:'User'}]){
  let calls=0;await assert.rejects(()=>mintInstallationToken(env('pkcs8'),async()=>{calls++;return new Response(JSON.stringify({...goodIns,...patch}))},now));assert.equal(calls,1)
 }
 for(const patch of [{permissions:{issues:'write',contents:'write'}},{repository_selection:'all'},{repositories:[{full_name:'InterTakt/game'}]},{expires_at:new Date(now+10000).toISOString()}]){
  await assert.rejects(()=>mintInstallationToken(env('pkcs8'),async(_u,o)=>o.method==='GET'?new Response(JSON.stringify(goodIns)):new Response(JSON.stringify({...goodToken,...patch}),{status:201}),now))
 }
})
test('default runtime fetch retains global receiver and diagnostics distinguish request from response',async()=>{
 const original=globalThis.fetch
 try{
  globalThis.fetch=async function(_url,o){assert.equal(this,globalThis);return o.method==='GET'?new Response(JSON.stringify(goodIns)):new Response(JSON.stringify(goodToken),{status:201})}
  assert.equal((await mintInstallationToken(env('pkcs1'),undefined,now)).actor,'intertakt-feedback[bot]')
  await assert.rejects(()=>mintInstallationToken(env('pkcs1'),async()=>{throw Error('SECRET')},now),/bot-installation-request/)
  await assert.rejects(()=>mintInstallationToken(env('pkcs1'),async()=>new Response('invalid'),now),/bot-installation-response/)
 }finally{globalThis.fetch=original}
})
test('redirect responses are rejected without following or forwarding credentials',async()=>{
 let calls=0
 await assert.rejects(()=>mintInstallationToken(env('pkcs1'),async(_u,o)=>{calls++;assert.equal(o.redirect,'manual');return new Response(null,{status:302,headers:{Location:'https://example.invalid/'}})},now),/bot-installation-http-302/)
 assert.equal(calls,1)
})
