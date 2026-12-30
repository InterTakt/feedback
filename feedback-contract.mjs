export const MAX_BYTES=12288
const CATEGORIES=Object.freeze({bug:'Fehler',suggestion:'Vorschlag'})
export const CATEGORIES_DE=CATEGORIES
const control=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/
const bytes=s=>new TextEncoder().encode(s).length
const fields=(x,allowed)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>allowed.includes(k))
const validId=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s)
function text(s,name,max,byteMax,multiline){
 if(typeof s!=='string')throw Error(name+' fehlt.')
 const t=s.replace(/\r\n?/g,'\n').trim()
 if(!t||t.length>max||bytes(t)>byteMax||control.test(t)||(!multiline&&/[\n\t]/.test(t)))throw Error(name+' ist leer, zu lang oder enthält unzulässige Zeichen.')
 return t
}
function reportText(x){
 if(!Object.hasOwn(CATEGORIES,x.category))throw Error('Bitte Fehler oder Vorschlag auswählen.')
 return {category:x.category,title:text(x.title,'Titel',120,480,false),description:text(x.description,'Beschreibung',4000,8192,true)}
}
function technical(x){
 if(!fields(x,['version','platform','arch'])||Object.keys(x).length!==3||
  typeof x.version!=='string'||!/^[0-9A-Za-z.+-]{1,64}$/.test(x.version)||
  !['win32','linux','darwin'].includes(x.platform)||!['x64','arm64','ia32','arm'].includes(x.arch))throw Error('Ungültige technische Angaben.')
 return {version:x.version,platform:x.platform,arch:x.arch}
}
export function normalizeDraft(x,actualTechnical){
 if(!fields(x,['category','title','description','includeTechnical'])||Object.keys(x).length!==4||typeof x.includeTechnical!=='boolean')throw Error('Ungültiges Feedbackformular.')
 return {...reportText(x),...(x.includeTechnical?{technical:technical(actualTechnical)}:{})}
}
export function normalizePayload(x){
 if(!fields(x,['schema','submissionId','consent','category','title','description','technical'])||x.schema!==1||x.consent!==true||!validId(x.submissionId))throw Error('Ungültige oder nicht bestätigte Meldung.')
 const y={schema:1,submissionId:x.submissionId,consent:true,...reportText(x),...(Object.hasOwn(x,'technical')?{technical:technical(x.technical)}:{})}
 if(bytes(JSON.stringify(y))>MAX_BYTES)throw Error('Meldung zu groß.')
 return y
}
export function plainReport(x){
 const t=x.technical
 return 'InterTakt – '+CATEGORIES[x.category]+'\nTitel: '+x.title+'\n\n'+x.description+(t?'\n\nTechnische Angaben: '+t.version+' · '+t.platform+' · '+t.arch:'')
}
export function issueFields(x){
 // Untrusted user text stays text, never an assignment, label, active
 // Markdown mention, image or external link. In body, indented code block
 // encloses each line, including blank lines/backticks/HTML.
 const safeTitle=x.title.replaceAll('@','＠').replaceAll('#','＃').replaceAll('<','‹').replaceAll('>','›').replaceAll('://','：//')
 const tail=x.technical?'\n\nTechnische Angaben: '+x.technical.version+' · '+x.technical.platform+' · '+x.technical.arch:''
 return {title:'['+CATEGORIES[x.category]+'] '+safeTitle,body:'Accountloses InterTakt-Feedback; Kategorie: '+CATEGORIES[x.category]+'\n\nBeschreibung (als Text):\n\n'+x.description.split('\n').map(l=>'    '+l).join('\n')+tail}
}
export async function boundedJson(response,limit=MAX_BYTES){
 const len=response.headers.get('content-length')
 if(len!==null&&(!/^\d+$/.test(len)||Number(len)>limit))throw Error('Antwort/Meldung zu groß.')
 if(!response.body)throw Error('Leere Antwort/Meldung.')
 const reader=response.body.getReader(),out=[];let n=0
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>limit){await reader.cancel();throw Error('Antwort/Meldung zu groß.')}out.push(value)}}finally{reader.releaseLock()}
 const data=new Uint8Array(n);let off=0;for(const c of out){data.set(c,off);off+=c.byteLength}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))
}
