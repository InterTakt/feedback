import {boundedJson} from './feedback-contract.mjs'
const API='https://api.github.com',REPO='InterTakt/feedback'
const enc=new TextEncoder()
const numeric=s=>typeof s==='string'&&/^[1-9][0-9]{0,15}$/.test(s)&&Number.isSafeInteger(Number(s))
export function botConfigured(env){
 return numeric(env.GITHUB_APP_ID)&&typeof env.GITHUB_APP_PRIVATE_KEY==='string'&&env.GITHUB_APP_PRIVATE_KEY.length>=500&&env.GITHUB_APP_PRIVATE_KEY.length<=16000
}
function concat(...xs){const a=new Uint8Array(xs.reduce((n,x)=>n+x.length,0));let i=0;for(const x of xs){a.set(x,i);i+=x.length}return a}
function der(tag,body){let n=body.length,l=[];if(n<128)l=[n];else{while(n){l.unshift(n&255);n=Math.floor(n/256)}l.unshift(0x80|l.length)}return concat(Uint8Array.from([tag,...l]),body)}
function pkcs8(pem){
 if(typeof pem!=='string'||pem.length>16000)throw Error('invalid key')
 const m=/^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\s*([A-Za-z0-9+/=\s]+)\s*-----END \1-----$/.exec(pem.trim())
 if(!m)throw Error('invalid key')
 const s=m[2].replace(/\s/g,''),bytes=Uint8Array.from(atob(s),x=>x.charCodeAt(0))
 if(bytes.length<500||bytes.length>12000)throw Error('invalid key')
 if(m[1]==='PRIVATE KEY')return bytes
 // PKCS#1 RSA private key wrapped in PKCS#8 PrivateKeyInfo for WebCrypto.
 const version=Uint8Array.of(0x02,0x01,0x00),rsaAlgorithm=Uint8Array.of(0x30,0x0d,0x06,0x09,0x2a,0x86,0x48,0x86,0xf7,0x0d,0x01,0x01,0x01,0x05,0x00)
 return der(0x30,concat(version,rsaAlgorithm,der(0x04,bytes)))
}
const b64url=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'')
export async function makeAppJwt(env,now=Date.now()){
 if(!botConfigured(env))throw Error('bot not configured')
 const key=await crypto.subtle.importKey('pkcs8',pkcs8(env.GITHUB_APP_PRIVATE_KEY),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign'])
 const t=Math.floor(now/1000),header=b64url(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'}))),payload=b64url(enc.encode(JSON.stringify({iat:t-60,exp:t+540,iss:env.GITHUB_APP_ID}))),input=header+'.'+payload
 return input+'.'+b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,enc.encode(input)))
}
const headers=jwt=>({Accept:'application/vnd.github+json',Authorization:'Bearer '+jwt,'X-GitHub-Api-Version':'2022-11-28','User-Agent':'InterTakt-Public-Feedback-Relay'})
export async function mintInstallationToken(env,fetcher=(...args)=>globalThis.fetch(...args),now=Date.now()){
 let jwt;try{jwt=await makeAppJwt(env,now)}catch{throw Error('bot-key-invalid')}
 let r;try{r=await fetcher(API+'/repos/'+REPO+'/installation',{method:'GET',redirect:'manual',headers:headers(jwt),signal:AbortSignal.timeout(6000)})}catch{throw Error('bot-installation-request')}
 if(r.status!==200){await r.body?.cancel();throw Error('bot-installation-http-'+r.status)}
 let ins;try{ins=await boundedJson(r,128*1024)}catch{throw Error('bot-installation-response')}
 if(!Number.isSafeInteger(ins.id)||ins.id<=0||String(ins.app_id)!==env.GITHUB_APP_ID||ins.target_type!=='Organization'||ins.account?.login?.toLowerCase()!=='intertakt'||ins.repository_selection!=='selected'||typeof ins.app_slug!=='string'||!/^intertakt-feedback(?:-[a-z0-9-]+)?$/.test(ins.app_slug))throw Error('bot-installation-scope')
 let res;try{res=await fetcher(API+'/app/installations/'+ins.id+'/access_tokens',{method:'POST',redirect:'manual',headers:{...headers(jwt),'Content-Type':'application/json'},body:JSON.stringify({repositories:['feedback'],permissions:{issues:'write'}}),signal:AbortSignal.timeout(6000)})}catch{throw Error('bot-token-request')}
 if(res.status!==201){await res.body?.cancel();throw Error('bot-token-http-'+res.status)}
 let t;try{t=await boundedJson(res,128*1024)}catch{throw Error('bot-token-response')}
 const expiry=Date.parse(t.expires_at)
 if(typeof t.token!=='string'||t.token.length<20||t.token.length>4096||/\s/.test(t.token)||!Number.isFinite(expiry)||expiry<=now+120000||expiry>now+90*60000||t.permissions?.issues!=='write'||Object.entries(t.permissions).some(([p,v])=>p!=='issues'&&!(p==='metadata'&&v==='read'))||t.repository_selection!=='selected')throw Error('bot-token-scope')
 if(t.repositories!==undefined&&(!Array.isArray(t.repositories)||t.repositories.length!==1||t.repositories[0]?.full_name?.toLowerCase()!=='intertakt/feedback'))throw Error('bot-token-repository')
 return {token:t.token,expires:expiry,actor:ins.app_slug+'[bot]'}
}
