const {chromium}=require('/opt/node-tools/node_modules/playwright');
const fs=require('fs');
(async()=>{
 const b=await chromium.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-video-capture='+__dirname+'/v.mjpeg']});
 const c=await b.newContext({viewport:{width:390,height:844},acceptDownloads:true});
 await c.route('https://hanclinto.github.io/**',r=>{const f=r.request().url().split('/').pop();
  r.fulfill({body:fs.readFileSync('cat/'+({'catalog-feed-v2.json':'feed.json'}[f]||f)),headers:{'access-control-allow-origin':'*'}})});
 const p=await c.newPage(); const err=[];
 p.on('pageerror',e=>err.push(e.message)); p.on('console',m=>m.type()=='error'&&err.push(m.text()));
 await p.goto('http://localhost:8099/'); await p.screenshot({path:'s1.png'});
 // log detector status changes
 await p.evaluate(()=>{window.log=[];const t0=performance.now();new MutationObserver(()=>log.push([Math.round(performance.now()-t0),document.getElementById('status').textContent,document.getElementById('count').textContent,!document.getElementById('repeat').hidden])).observe(document.getElementById('scan'),{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']})});
 await p.fill('#name','Box 3'); if(process.env.SET) await p.fill('#set',process.env.SET); await p.click('text=Start scanning');
 if(process.env.BAD){await p.waitForSelector('#toast:not([hidden])');console.log(await p.textContent('#toast'),'| back on setup:',await p.isVisible('#setup'));await b.close();return} await p.waitForFunction(()=>/Drop/.test(document.getElementById('status').textContent),null,{timeout:60000});
 console.log('toast:',await p.textContent('#toast')); await p.waitForTimeout(4000); await p.screenshot({path:'s2.png'});
 await p.waitForTimeout(8000); await p.click('#pause');
 await p.waitForTimeout(2500); console.log(JSON.stringify(await p.evaluate(()=>log)));
 await p.click('#finish-scan'); await p.waitForTimeout(800); 
 await p.selectOption('#filter','all'); await p.waitForTimeout(500); await p.screenshot({path:'s3.png',fullPage:true});
 console.log(await p.textContent('#summary')); console.log((await p.locator('#rows button').allInnerTexts()).map(x=>x.replace(/\n/g,' | ')).join('\n'));
 console.log(JSON.stringify(await p.evaluate(()=>new Promise(r=>{indexedDB.open('card-scanner').onsuccess=e=>e.target.result.transaction('scans').objectStore('scans').getAll().onsuccess=x=>r(x.target.result.map(s=>[s.id,s.status,s.why,s.matches.slice(0,2).map(m=>[m.id,m.score])]))}))));
 await p.selectOption('#filter','check'); 
 if(await p.locator('#rows button').count()){ await p.locator('#rows button').first().click(); await p.waitForTimeout(400); await p.screenshot({path:'s4.png'});
  if(process.env.SET){console.log('errors',err);await b.close();return} await p.fill('#query','testcard 5 reprint'); await p.waitForTimeout(2500); console.log('search:',await p.locator('#choices').innerText()); await p.locator('#choices input').first().check(); await p.click('dialog[open] button[value=save]'); await p.waitForTimeout(400); console.log(await p.textContent('#summary')); }
 const [d]=await Promise.all([p.waitForEvent('download'),p.click('#export')]); await d.saveAs((process.env.OUT||'out')+'.xlsx'); await p.click('#photos'); await p.waitForTimeout(200); await p.click('#photoFiles button'); await p.waitForSelector('#photoFiles button.main'); await p.screenshot({path:'s5.png'}); const [z]=await Promise.all([p.waitForEvent('download'),p.click('#photoFiles button')]); await z.saveAs((process.env.OUT||'out')+'.zip'); console.log(z.suggestedFilename()); await p.click('#photoBox menu button'); console.log(d.suggestedFilename());
 await p.reload(); await p.waitForTimeout(500); console.log('after reload',await p.textContent('#total'));
 console.log('errors',err); await b.close();
})().catch(e=>{console.error(e);process.exit(1)});
