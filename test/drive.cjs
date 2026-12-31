// Tests the Google Drive upload against a pretend Google. Run: node test/drive.cjs
const {chromium}=require(process.env.PLAYWRIGHT||'playwright');const http=require('http'),fs=require('fs'),path=require('path'),zlib=require('zlib');
const root=path.join(__dirname,'..');const types={'.js':'text/javascript','.html':'text/html','.css':'text/css'};
const srv=http.createServer((q,s)=>{const f=path.join(root,q.url==='/'?'index.html':q.url.split('?')[0]);fs.readFile(f,(e,b)=>e?s.writeHead(404).end():s.writeHead(200,{'content-type':types[path.extname(f)]||'application/octet-stream'}).end(b))}).listen(0);
let failures=0;const check=(name,ok,extra='')=>{console.log(ok?'ok  ':'FAIL',name,ok?'':extra);failures+=!ok};
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME||undefined,args:['--no-sandbox']});const p=await b.newPage({viewport:{width:390,height:844}});
 const errs=[];p.on('pageerror',e=>errs.push(e.message));
 const files=new Map();let n=0,fault=()=>null,posts=0,patches=0;
 await p.route('**/config.js',r=>r.fulfill({contentType:'text/javascript',body:'export const GOOGLE_CLIENT_ID="test-id";'}));
 await p.route('https://accounts.google.com/gsi/client',r=>r.fulfill({contentType:'text/javascript',body:`window.mode='ok';window.asked=0;window.google={accounts:{oauth2:{hasGrantedAllScopes:(a,s)=>a.scope===s,initTokenClient:c=>({requestAccessToken(){asked++;window.active=navigator.userActivation.isActive;setTimeout(()=>mode==='closed'?c.error_callback({type:'popup_closed'}):mode==='denied'?c.callback({error:'access_denied'}):c.callback({access_token:'T'+asked,expires_in:3599,scope:mode==='noscope'?'':c.scope}),50)}})}}}`}));
 const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
 await p.route('https://www.googleapis.com/**',async r=>{const q=r.request(),u=new URL(q.url()),m=q.method();const json=(status,o)=>r.fulfill({status,headers:cors,contentType:'application/json',body:JSON.stringify(o)});
  if(m==='OPTIONS')return r.fulfill({status:204,headers:cors});
  if(!/^Bearer T\d+$/.test(q.headers().authorization||''))return json(401,{error:{message:'no token'}});
  const f=fault(q,u);if(f==='abort')return r.abort();if(f&&f.status)return json(f.status,{error:{message:'injected',errors:[{reason:f.reason||''}]}});
  if(u.pathname.endsWith('/generateIds'))return json(200,{ids:Array.from({length:+u.searchParams.get('count')},()=>'g'+ ++n)});
  if(m==='GET'){const s=u.searchParams.get('q');const k=/value='([^']+)'/.exec(s)?.[1],par=/^'([^']+)' in parents/.exec(s)?.[1];
   const all=[...files.values()].filter(x=>k?x.appProperties?.scanner===k:x.parents?.[0]===par).filter(x=>!x.trashed);const at=+(u.searchParams.get('pageToken')||0);
   return json(200,{files:all.slice(at,at+7).map(({id,name})=>({id,name})),...(at+7<all.length&&{nextPageToken:String(at+7)})})}
  if(u.pathname.startsWith('/upload/')){const raw=q.postDataBuffer(),bd=/boundary=(.+)/.exec(q.headers()['content-type'])[1];const t=raw.toString('latin1').split('--'+bd);const meta=JSON.parse(Buffer.from(t[1].split('\r\n\r\n')[1],'latin1').toString().trim());const body=Buffer.from(t[2].slice(t[2].indexOf('\r\n\r\n')+4,-2),'latin1');
   if(m==='PATCH'){patches++;const id=u.pathname.split('/').pop();files.get(id).body=body;return json(200,{id})}
   posts++;const id=meta.id||'f'+ ++n;if(files.has(id))return json(409,{error:{message:'exists'}});files.set(id,{...meta,id,body});
   if(f==='lost')return r.abort();return json(200,{id})}
  if(m==='PATCH'){const id=u.pathname.split('/').pop();Object.assign(files.get(id),JSON.parse(q.postData()));return json(200,{id})}
  const id='d'+ ++n;files.set(id,{...JSON.parse(q.postData()),id});return json(200,{id})});
 const url=`http://localhost:${srv.address().port}/`;await p.goto(url);
 const seed=k=>p.evaluate(async k=>{const s=await import('./lib/store.js');for(let i=0;i<k;i++){const id=await s.addScan({batch:'Škatuľa 3',game:'pokemon',language:'English',condition:'Near Mint',finish:'Normal',first:false,time:Date.now(),status:'ok',why:'',card:{id:'1',name:'Pikachu é',set:'S',number:'1',rarity:'C'},matches:[],score:.9});await s.savePhoto(id,new Uint8Array([255,216,255,13,10,45,45,id&255]).buffer)}},k);
 await seed(25);await p.reload();const open=async()=>{await p.waitForFunction(()=>document.getElementById('total').textContent!=='0');await p.click('#toList');await p.waitForFunction(()=>window.google)};await open();
 const tap=async()=>{await p.click('#drive');await p.waitForFunction(()=>!document.getElementById('drive').disabled,null,{timeout:40000});return p.textContent('#driveState')};
 const photos=()=>[...files.values()].filter(x=>/jpg$/.test(x.name));
 for(const [m,re] of [['closed',/closed/],['denied',/not allowed/],['noscope',/Allow access/]]){await p.evaluate(m=>{mode=m},m);const t=await tap();check('sign-in '+m,re.test(t)&&files.size===0,t)}
 await p.evaluate(()=>{mode='ok'});
 let c=0;fault=(q,u)=>q.method()==='POST'&&u.pathname.startsWith('/upload/')?(c++,c===12?{status:401}:null):null;
 let t=await tap();check('token expires part way',/signed you out/.test(t)&&photos().length>0&&photos().length<25,t+photos().length);
 check('asked while the tap counted',await p.evaluate(()=>active));
 c=0;fault=(q,u)=>{if(!u.pathname.startsWith('/upload/'))return null;c++;return {2:'lost',4:{status:500},5:{status:403,reason:'userRateLimitExceeded'},6:'abort'}[c]||null};
 t=await tap();fault=()=>null;check('carries on and finishes',/Everything is in/.test(t),t);
 const names=photos().map(x=>x.name);check('25 photos, no copies',names.length===25&&new Set(names).size===25,names.length);
 check('photo bytes intact',photos().every(x=>x.body.equals(Buffer.from([255,216,255,13,10,45,45,+x.name.match(/(\d+)\.jpg/)[1]]))));
 check('folders',[...files.values()].filter(x=>/folder/.test(x.mimeType||'')).map(x=>x.name).join('|').replace(/\d/g,'0')==='Card scanner|Cards 0000-00-00 00.00');
 const xl=()=>[...files.values()].filter(x=>x.name==='cards.xlsx');check('one Excel file',xl().length===1);fs.writeFileSync('/tmp/drive.xlsx',xl()[0].body);
 posts=patches=0;t=await tap();check('again: only the Excel file is replaced',posts===0&&patches===1&&/Everything/.test(t),[posts,patches]);
 await p.screenshot({path:'/tmp/drive.png'});
 const link=await p.getAttribute('#driveState a','href');check('folder link',files.has(link.split('/').pop()));
 await p.selectOption('#filter','all');await p.click('#select');await p.locator('#rows button').nth(0).click();await p.locator('#rows button').nth(3).click();
 await p.screenshot({path:'/tmp/select.png'});check('remove button counts',await p.textContent('#removeSelected')==='Remove 2');
 const gone=await p.evaluate(()=>new Promise(r=>{indexedDB.open('card-scanner').onsuccess=e=>e.target.result.transaction('scans').objectStore('scans').getAllKeys().onsuccess=x=>r([x.target.result.at(-1),x.target.result.at(-4)])}));
 await p.click('#removeSelected');await p.click('#ask button[value=no]');check('cancel keeps the cards',/^25 cards/.test(await p.textContent('#summary')));
 await p.click('#removeSelected');await p.click('#ask button[value=yes]');await p.waitForFunction(()=>/^23 cards/.test(document.getElementById('summary').textContent));
 posts=0;t=await tap();check('removed photos go to the bin, the rest stays',posts===0&&/2 removed photos/.test(t)&&photos().filter(x=>x.trashed).map(x=>+x.name.match(/(\d+)\.jpg/)[1]).sort().join()===gone.sort().join(),t);
 fs.writeFileSync('/tmp/drive2.xlsx',xl()[0].body);t=await tap();check('nothing more to remove',!/removed/.test(t),t);
 fault=()=>({status:403,reason:'storageQuotaExceeded'});t=await tap();check('full Drive is explained',/full/.test(t),t);fault=()=>null;
 await p.click('#clear');await p.click('#ask button[value=yes]');await p.waitForTimeout(300);await seed(2);await p.reload();await open();await tap();
 check('after deleting all: new folder, old one untouched',xl().length===2&&photos().length===27);
 check('no page errors',errs.length===0,errs);console.log(failures?failures+' failed':'all passed');await b.close();srv.close();process.exit(failures?1:0)
})().catch(e=>{console.error(e);process.exit(1)});
