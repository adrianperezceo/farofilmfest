import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium';

const ROOT=process.cwd();
const SRC=path.join(ROOT,'src');
const DIST=path.join(ROOT,'dist');
const OFFLINE=process.env.V24_OFFLINE==='1';
const TEST_PLACEHOLDERS=process.env.V24_TEST_PLACEHOLDERS==='1';
const CACHE=process.env.NETLIFY_CACHE_DIR?path.join(process.env.NETLIFY_CACHE_DIR,'faro-autonomous-v24'):null;
const BASE=1105;
const VIEW_H=1483;

const PAGES=[
  {kind:'home',url:'https://farofilmfest.com/',out:'index.html'},
  {kind:'archive',url:'https://farofilmfest.com/2026-results',sourceYear:2026,targetYear:2025,out:'2025-results/index.html'},
  {kind:'archive',url:'https://farofilmfest.com/2025-results',sourceYear:2025,targetYear:2024,out:'2024-results/index.html'},
  {kind:'archive',url:'https://farofilmfest.com/2024-winners-nominees',sourceYear:2024,targetYear:2023,out:'2023-results/index.html'}
];

async function exists(p){try{await fs.access(p);return true}catch{return false}}
async function copyDir(a,b){await fs.mkdir(b,{recursive:true});for(const e of await fs.readdir(a,{withFileTypes:true})){const x=path.join(a,e.name),y=path.join(b,e.name);if(e.isDirectory())await copyDir(x,y);else await fs.copyFile(x,y)}}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function routeFor(y){return `/${y}-results/`}

async function readyPage(page,url){
  await page.setViewport({width:BASE,height:VIEW_H,deviceScaleFactor:1});
  page.setDefaultTimeout(60000); page.setDefaultNavigationTimeout(75000);
  await page.setExtraHTTPHeaders({'Accept-Language':'en-GB,en;q=0.9,pt;q=0.8'});
  const r=await page.goto(url,{waitUntil:'domcontentloaded',timeout:75000});
  if((r?.status()||0)>=400) throw new Error(`${url} HTTP ${r.status()}`);
  await page.waitForNetworkIdle({idleTime:800,timeout:18000}).catch(()=>{});
  await page.waitForFunction(()=>document.querySelectorAll('section.rGeu6w').length>0,{timeout:45000});
  await page.evaluate(async()=>{try{await document.fonts?.ready}catch{}});
}

async function sectionCount(page){return page.evaluate(()=>document.querySelectorAll('section.rGeu6w').length)}

async function scrollSectionIntoView(page,index,attempt=0){
  await page.evaluate(({index,attempt})=>{
    const secs=[...document.querySelectorAll('section.rGeu6w')];
    const sec=secs[index]; if(!sec)return;
    const sc=document.querySelector('.ZRRuDw');
    const offsets=[0,-180,180,-70,70,-260,260,0];
    if(sc && sc.scrollHeight>sc.clientHeight+50){
      const sr=sec.getBoundingClientRect(), cr=sc.getBoundingClientRect();
      const target=sr.top-cr.top+sc.scrollTop+(offsets[attempt%offsets.length]||0);
      sc.scrollTo({top:Math.max(0,target),behavior:'instant'});
      sc.dispatchEvent(new Event('scroll',{bubbles:true}));
      sc.dispatchEvent(new Event('wheel',{bubbles:true}));
    }
    // This also scrolls the closest scrollable ancestor in Chromium and is
    // useful when Canva changes the exact wrapper used by its virtualizer.
    sec.scrollIntoView({block:attempt%2?'center':'start',inline:'nearest',behavior:'instant'});
    if(sc)sc.dispatchEvent(new Event('scroll',{bubbles:true}));
  },{index,attempt});
}

async function sectionState(page,index){
  return page.evaluate(i=>{
    const sec=document.querySelectorAll('section.rGeu6w')[i]; if(!sec)return {exists:false};
    const loaders=[...sec.querySelectorAll('.IwXXkw')].filter(x=>getComputedStyle(x).display!=='none'&&getComputedStyle(x).visibility!=='hidden');
    const loader=loaders.length>0;
    const visual=!!sec.querySelector('.DF_utQ,img,picture,video,svg,canvas');
    const txt=(sec.innerText||sec.textContent||'').replace(/\s+/g,' ').trim();
    const imgs=[...sec.querySelectorAll('img')];
    const visible=[...sec.querySelectorAll('*')].filter(el=>{const c=getComputedStyle(el),r=el.getBoundingClientRect();return c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity||1)>0&&r.width>1&&r.height>1}).length;
    return {exists:true,loader,loaderCount:loaders.length,visual,textLength:txt.length,imgCount:imgs.length,loadedImages:imgs.filter(x=>x.complete&&x.naturalWidth>0).length,height:sec.getBoundingClientRect().height,visibleNodes:visible};
  },index);
}

async function hydrateSection(page,index,label){
  let state={exists:false,loader:true};
  for(let attempt=0;attempt<16;attempt++){
    await scrollSectionIntoView(page,index,attempt);
    await sleep(attempt<5?450:700);
    await page.waitForNetworkIdle({idleTime:250,timeout:1400}).catch(()=>{});
    await page.evaluate(async()=>{try{await document.fonts?.ready}catch{}}).catch(()=>{});
    state=await sectionState(page,index);
    const imagesReady=state.imgCount===0 || state.loadedImages>0;
    if(state.exists && !state.loader && imagesReady && (state.visual || state.textLength>0) && state.visibleNodes>0){
      // Mark the exact section we froze. The validator uses this to make sure
      // a page was not silently replaced with an old virtualized forensic shell.
      await page.evaluate(i=>{const sec=document.querySelectorAll('section.rGeu6w')[i];if(!sec)return;sec.querySelectorAll('.IwXXkw').forEach(x=>x.remove());sec.setAttribute('data-faro-live-hydrated','true');},index);
      return await sectionState(page,index);
    }
  }
  throw new Error(`${label}: section ${index+1} failed to hydrate after 16 attempts (${JSON.stringify(state)})`);
}

async function makeSemanticFallback(page,index){
  return page.evaluate(i=>{
    const sec=document.querySelectorAll('section.rGeu6w')[i]; if(!sec)return false;
    const norm=s=>(s||'').replace(/\s+/g,' ').trim();
    const source=[...sec.querySelectorAll('div[style*="opacity: 0"] p')].map(p=>norm(p.textContent)).filter(Boolean);
    if(!source.length){sec.querySelectorAll('.IwXXkw').forEach(x=>x.remove());return true;}
    const h=Math.max(140,Math.round(sec.getBoundingClientRect().height));sec.innerHTML='';
    const wrap=document.createElement('div');wrap.className='faro-semantic-final';wrap.style.minHeight=h+'px';
    for(const text of source){const p=document.createElement('p');p.textContent=text;const u=text.toUpperCase();const heading=/^(NOMEADOS|NOMINEES|MELHOR\b|BEST\b|RESULTADOS|OFFICIAL|SEMI[- ]?FINAL|GÊNESE|GENESIS|CATEGORIAS|AWARD CATEGORIES|REGRAS|RULES|SEND US YOUR PROJECT|FARO\b)/i.test(text)||(text.length<95&&u===text&&/[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]/.test(text));if(heading)p.className='faro-semantic-heading';wrap.append(p)}
    sec.append(wrap);sec.setAttribute('data-faro-semantic-fallback','true');return true;
  },index);
}

async function captureAllSections(page,label,{strictLive=true}={}){
  const n=await sectionCount(page); const sections=[]; let fallbacks=0; const states=[];
  // Prime Canva's virtualizer once from top to bottom. This loads dynamic
  // chunks before we freeze each section individually.
  for(let i=0;i<n;i++){await scrollSectionIntoView(page,i,0);await sleep(140)}
  await page.waitForNetworkIdle({idleTime:400,timeout:3500}).catch(()=>{});
  for(let i=0;i<n;i++){
    let state;
    try{state=await hydrateSection(page,i,label)}
    catch(e){
      if(strictLive)throw e;
      await makeSemanticFallback(page,i);fallbacks++;state=await sectionState(page,i);
    }
    await page.evaluate(async i=>{const sec=document.querySelectorAll('section.rGeu6w')[i];if(!sec)return;const imgs=[...sec.querySelectorAll('img')];await Promise.all(imgs.map(img=>img.complete?Promise.resolve():new Promise(r=>{const done=()=>r();img.addEventListener('load',done,{once:true});img.addEventListener('error',done,{once:true});setTimeout(done,2000)})));},i).catch(()=>{});
    const html=await page.evaluate(i=>document.querySelectorAll('section.rGeu6w')[i]?.outerHTML||'',i);
    if(strictLive && /IwXXkw/.test(html))throw new Error(`${label}: loader remained in captured section ${i+1}`);
    sections.push(html);states.push(state);
    console.log(`  ${label}: captured hydrated section ${i+1}/${n} — ${state.imgCount} imgs, ${state.textLength} text chars`);
  }
  await page.evaluate(()=>{const sc=document.querySelector('.ZRRuDw');if(sc)sc.scrollTop=0;window.scrollTo(0,0)});
  return {sections,fallbacks,states};
}

async function stitchSections(page,sectionHtml){
  await page.evaluate(list=>{
    const secs=[...document.querySelectorAll('section.rGeu6w')];
    list.forEach((html,i)=>{if(!secs[i]||!html)return;const t=document.createElement('template');t.innerHTML=html.trim();const el=t.content.firstElementChild;if(el)secs[i].replaceWith(el);});
  },sectionHtml);
}

async function addFrozenStyles(page){
  await page.evaluate(()=>{
    const old=document.getElementById('faro-v24-static');if(old)old.remove();
    const st=document.createElement('style');st.id='faro-v24-static';st.textContent=`
html,body{margin:0!important;padding:0!important;width:100%!important;min-height:100%!important;height:auto!important;overflow-x:hidden!important;overflow-y:auto!important;background:#edece4!important}
#root,.yIDCqA,main._8OlyIw,._4KoDHA,.l3vAqg,._65lpxA,.ZRRuDw,.ZRRuDw>div{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;width:100%!important;position:relative!important}
main._8OlyIw,._4KoDHA{display:block!important}
.ZRRuDw{overflow:visible!important;overscroll-behavior:auto!important}
.KYQZFA{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;display:flex!important;flex-direction:column!important;width:1105px!important;transform:none!important;transform-origin:top left!important}
section.rGeu6w{flex:none!important;visibility:visible!important;opacity:1!important}
.faro-semantic-final{box-sizing:border-box;width:1105px;padding:42px 26px 52px;background:#edece4;color:#000;font-family:YAFdJvAvvwQ_0,Arial,sans-serif;columns:2;column-gap:54px}
.faro-semantic-final p{break-inside:avoid;margin:0 0 10px;font-size:13.174px;line-height:18px;letter-spacing:.08em;white-space:pre-wrap}
.faro-semantic-final .faro-semantic-heading{font-family:YADZ-Xh6OAQ_0,YAFdJvAvvwQ_0,Arial,sans-serif;font-size:20.6833px;line-height:28px;letter-spacing:.18em;margin:24px 0 12px;font-weight:400}
@media(max-width:760px){.faro-semantic-final{columns:1;padding:28px 20px}.faro-semantic-final p{font-size:14px;line-height:20px}}
`;
    document.head.append(st);
    // Remove any remaining virtualizer/loading shells. Never leave an infinite loader in the frozen site.
    document.querySelectorAll('.IwXXkw').forEach(x=>x.remove());
    document.querySelectorAll('img').forEach(img=>{if(img.currentSrc)img.src=img.currentSrc;img.removeAttribute('loading');img.removeAttribute('data-src');img.removeAttribute('data-srcset');});
    document.querySelectorAll('source[srcset]').forEach(x=>{if(x.srcset)x.setAttribute('srcset',x.srcset)});
  });
}

async function applyFullWidthScript(page){
  await page.evaluate(BASE=>{
    const sc=document.createElement('script');sc.id='faro-v24-fit';sc.textContent=`(function(){const BASE=${BASE};function fit(){const stage=document.querySelector('.KYQZFA');if(!stage)return;const w=document.documentElement.clientWidth||innerWidth||BASE;stage.style.width=BASE+'px';stage.style.zoom=String(w/BASE);stage.style.transform='none';const nav=document.querySelector('nav.jDe9Eg');if(nav){nav.style.width='100%';nav.style.maxWidth='none';}document.documentElement.style.height='auto';document.body.style.height='auto';}addEventListener('resize',fit,{passive:true});if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fit,{once:true});else fit();addEventListener('load',fit,{once:true});setTimeout(fit,60)})();`;
    document.body.append(sc);
  },BASE);
}

async function transformHomepage(page){
  return page.evaluate(()=>{
    const norm=s=>(s||'').replace(/\s+/g,' ').trim();
    const secs=[...document.querySelectorAll('section.rGeu6w')];
    const find=y=>secs.find(s=>new RegExp(`access\\s*${y}\\b`,'i').test(norm(s.innerText||s.textContent)));
    const p26=find(2026),p25=find(2025),p24=find(2024); if(!p26||!p25||!p24)throw new Error('Homepage archive panels not found after full hydration');
    const walk=(root,fn)=>{const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode())n.nodeValue=fn(n.nodeValue||'')};
    const href=(root,url)=>{root.querySelectorAll('a').forEach(a=>{a.href=url;a.removeAttribute('target')});if(getComputedStyle(root).position==='static')root.style.position='relative';const a=document.createElement('a');a.href=url;a.setAttribute('aria-label',norm(root.innerText).slice(0,100));a.style.cssText='position:absolute;inset:0;z-index:999;display:block;background:transparent';root.append(a)};
    const fresh=p26.cloneNode(true);fresh.setAttribute('data-faro-result-panel','2026');
    const imgs=[...fresh.querySelectorAll('img')];let hero=imgs[0],area=-1;imgs.forEach(x=>{const r=x.getBoundingClientRect(),a=r.width*r.height;if(a>area){area=a;hero=x}});if(hero){hero.src='/local-assets/bartogay-lake.jpg';hero.removeAttribute('srcset');hero.alt='Bartogay Lake';}
    walk(fresh,s=>s
      .replace(/Un\s+Amigo\s+Na\s+Noite\s*[“"]?A\s+Friend\s+In\s+The\s+Night[”"]?/ig,'BARTOGAY LAKE')
      .replace(/Un\s+Amigo\s+Na\s+Noite/ig,'BARTOGAY LAKE')
      .replace(/A\s+Friend\s+In\s+The\s+Night/ig,'BARTOGAY LAKE')
      .replace(/Vinicius\s+de\s+Castro\s+Gomes\s*,?\s*Filipe\s+Coelho\s*\|\s*ITALY/ig,'Katya Mokolo | FRANCE')
      .replace(/Vinicius\s+de\s+Castro\s+Gomes/ig,'Katya Mokolo')
      .replace(/Filipe\s+Coelho\s*\|?\s*ITALY/ig,'| FRANCE'));
    // Clean split remnants but keep the requested subtitle visible.
    const leaves=[...fresh.querySelectorAll('*')].filter(x=>!x.children.length);for(const el of leaves){const t=norm(el.textContent);if(/^Filipe Coelho$/i.test(t))el.textContent='';}
    href(fresh,'/2026-results/');p26.parentNode.insertBefore(fresh,p26);
    const shift=(root,from,to,url)=>{walk(root,s=>s.replace(new RegExp(`\\b${from}\\b`,'g'),String(to)));root.setAttribute('data-faro-result-panel',String(to));href(root,url)};
    shift(p26,2026,2025,'/2025-results/');shift(p25,2025,2024,'/2024-results/');shift(p24,2024,2023,'/2023-results/');
    const nav=document.querySelector('nav.jDe9Eg');if(nav){
      const ys=[...nav.querySelectorAll('a')].filter(a=>/^(2026|2025|2024|2023)$/.test(norm(a.textContent)));
      for(const a of ys){const y=norm(a.textContent);a.href=`/${y}-results/`;a.removeAttribute('target');}
      if(!ys.some(a=>norm(a.textContent)==='2023')){const a24=ys.find(a=>norm(a.textContent)==='2024');if(a24){const li=a24.closest('li')||a24,clone=li.cloneNode(true),ca=clone.matches('a')?clone:clone.querySelector('a');walk(ca,s=>s.replace(/2024/g,'2023'));ca.href='/2023-results/';ca.removeAttribute('target');li.after(clone)}}
      const home=[...nav.querySelectorAll('a')].find(a=>norm(a.textContent)==='Home');if(home){home.href='/';home.removeAttribute('target')}
      return {navHtml:nav.outerHTML,sections:[...document.querySelectorAll('section.rGeu6w')].length};
    }
    return {navHtml:'',sections:[...document.querySelectorAll('section.rGeu6w')].length};
  });
}

async function transformArchive(page,sourceYear,targetYear,navHtml){
  await page.evaluate(({sourceYear,targetYear,navHtml})=>{
    const norm=s=>(s||'').replace(/\s+/g,' ').trim();
    const walk=(root,fn)=>{const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode()){if(n.parentElement?.closest('style,script'))continue;n.nodeValue=fn(n.nodeValue||'')}};
    const f=String(sourceYear),t=String(targetYear),f2=f.slice(-2),t2=t.slice(-2);
    walk(document.body,s=>s.replace(new RegExp(`\\b${f}\\b`,'g'),t).replace(new RegExp(`([.\\-/])${f2}\\b`,'g'),`$1${t2}`));document.title=(document.title||'').replaceAll(f,t);
    const currentNav=document.querySelector('nav.jDe9Eg');
    if(navHtml){const tpl=document.createElement('template');tpl.innerHTML=navHtml.trim();const n=tpl.content.firstElementChild;if(n){if(currentNav)currentNav.replaceWith(n);else{const host=document.querySelector('.l3vAqg')||document.body;host.insertBefore(n,host.firstChild)}}}
    const nav=document.querySelector('nav.jDe9Eg');if(nav){for(const a of nav.querySelectorAll('a')){const x=norm(a.textContent);if(/^(2026|2025|2024|2023)$/.test(x)){a.href=`/${x}-results/`;a.removeAttribute('target')}else if(x==='Home'){a.href='/';a.removeAttribute('target')}}}
    const routeMap=new Map([['/2026-results','/2025-results/'],['/2026-winners-nominees','/2025-results/'],['/2025-results','/2024-results/'],['/2025-winners-nominees','/2024-results/'],['/2024-results','/2023-results/'],['/2024-winners-nominees','/2023-results/']]);
    for(const a of document.querySelectorAll('a[href]')){const raw=a.getAttribute('href');if(!raw||raw.startsWith('#')||/^(mailto:|tel:|javascript:)/i.test(raw))continue;try{const u=new URL(raw,document.baseURI);if(!/(^|\.)farofilmfest\.com$/i.test(u.hostname))continue;const p=u.pathname.replace(/\/+$/,'')||'/';if(p==='/'){a.href='/';a.removeAttribute('target')}else if(routeMap.has(p)){a.href=routeMap.get(p);a.removeAttribute('target')}}catch{}}
  },{sourceYear,targetYear,navHtml});
}

async function freezeRuntime(page){
  await page.evaluate(()=>{
    document.querySelectorAll('meta[http-equiv="refresh" i],base,link[rel="modulepreload"],link[as="script"]').forEach(x=>x.remove());
    document.querySelectorAll('script:not(#faro-v24-fit)').forEach(x=>x.remove());
  });
}

async function captureLive(browser,item,navHtml=''){
  const p=await browser.newPage();console.log(`V24 rendering ${item.url} section-by-section ...`);await readyPage(p,item.url);
  const label=item.kind==='home'?'homepage':String(item.targetYear);
  const cap=await captureAllSections(p,label,{strictLive:true});
  await stitchSections(p,cap.sections);await addFrozenStyles(p);
  let homeMeta=null;if(item.kind==='home')homeMeta=await transformHomepage(p);else await transformArchive(p,item.sourceYear,item.targetYear,navHtml);
  await applyFullWidthScript(p);await freezeRuntime(p);
  const finalState=await p.evaluate(()=>({loaders:document.querySelectorAll('.IwXXkw').length,hydrated:document.querySelectorAll('section.rGeu6w[data-faro-live-hydrated="true"]').length,sections:document.querySelectorAll('section.rGeu6w').length,semanticFallbacks:document.querySelectorAll('[data-faro-semantic-fallback="true"]').length}));
  if(finalState.loaders)throw new Error(`${label}: ${finalState.loaders} loaders survived final freeze`);
  if(finalState.semanticFallbacks)throw new Error(`${label}: semantic fallback unexpectedly used during live capture`);
  const sourceSections=cap.sections.length;if(finalState.hydrated<sourceSections)throw new Error(`${label}: only ${finalState.hydrated}/${sourceSections} source sections carry live hydration markers`);
  const html=await p.content();await p.close();return {html,fallbacks:cap.fallbacks,states:cap.states,navHtml:homeMeta?.navHtml||'',sectionCount:finalState.sections,hydratedCount:finalState.hydrated,sourceSectionCount:sourceSections};
}

async function staticRepairWithBrowser(browser,html,{home=false,sourceYear,targetYear,navHtml=''}){
  const p=await browser.newPage();await p.setViewport({width:BASE,height:VIEW_H});await p.setContent(html,{waitUntil:'domcontentloaded'});
  const n=await sectionCount(p);for(let i=0;i<n;i++){const st=await sectionState(p,i);if(st.loader)await makeSemanticFallback(p,i)}await addFrozenStyles(p);
  let meta=null;
  if(home){
    const adapted=await p.evaluate(()=>!!document.querySelector('[data-faro-result-panel="2026"]') && /BARTOGAY LAKE/i.test(document.body.innerText||''));
    if(adapted){meta=await p.evaluate(()=>({navHtml:document.querySelector('nav.jDe9Eg')?.outerHTML||''}));}
    else meta=await transformHomepage(p);
  } else if(sourceYear){
    const already=await p.evaluate(y=>new RegExp(`\\b${y}\\b`).test(document.title||''),targetYear);
    if(!already)await transformArchive(p,sourceYear,targetYear,navHtml);
    else if(navHtml){await p.evaluate(navHtml=>{const t=document.createElement('template');t.innerHTML=navHtml.trim();const n=t.content.firstElementChild,c=document.querySelector('nav.jDe9Eg');if(n){if(c)c.replaceWith(n);else(document.querySelector('.l3vAqg')||document.body).prepend(n)}},navHtml);}
  }
  await applyFullWidthScript(p);await freezeRuntime(p);const out=await p.content();await p.close();return {html:out,navHtml:meta?.navHtml||navHtml,sectionCount:n};
}

// ---------------- Asset localization ----------------
function assetInfoFromRef(raw,baseUrl='https://farofilmfest.com/'){
  if(!raw)return null;
  // Existing V20/V22 proxy refs in the bundled fallback/custom 2026 page.
  let m=raw.match(/^\/_faro\/(home|2026|2025|2024)\/(.+)$/);if(m){const scope=m[1],rel=m[2].split(/[?#]/)[0];const scoped={home:'https://farofilmfest.com/_assets/',2026:'https://farofilmfest.com/2026-results/_assets/',2025:'https://farofilmfest.com/2025-results/_assets/',2024:'https://farofilmfest.com/2024-winners-nominees/_assets/'}[scope];return {rel,candidates:[scoped+rel,'https://farofilmfest.com/_assets/'+rel]}}
  try{const u=new URL(raw,baseUrl);if(!/(^|\.)farofilmfest\.com$/i.test(u.hostname))return null;const i=u.pathname.indexOf('/_assets/');if(i<0)return null;const rel=u.pathname.slice(i+9).replace(/^\//,'');return {rel,candidates:[u.origin+u.pathname+u.search,'https://farofilmfest.com/_assets/'+rel]}}catch{return null}
}
function safeRel(s){const x=s.split(/[?#]/)[0].replace(/^\/+/, '');if(!x||x.includes('..'))throw new Error(`Unsafe asset ${s}`);return x}
function findAssetRefs(text,baseUrl){
  const out=[];const re=/(?:https?:\/\/farofilmfest\.com\/[^"'()\s<>]*?_assets\/[^"'()\s<>]+|\/_faro\/(?:home|2026|2025|2024)\/[^"'()\s<>]+|\/_assets\/[^"'()\s<>]+)/g;let m;while((m=re.exec(text))){const inf=assetInfoFromRef(m[0],baseUrl);if(inf)out.push({raw:m[0],...inf})}return out
}
async function fetchWithRetry(urls){let last;for(const url of [...new Set(urls)])for(let a=1;a<=3;a++){try{const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),30000);const r=await fetch(url,{redirect:'follow',signal:ctl.signal,headers:{'user-agent':'Mozilla/5.0 FARO archival snapshot'}});clearTimeout(timer);if(r.ok){const buf=Buffer.from(await r.arrayBuffer());if(buf.length)return {buf,url:r.url||url,contentType:r.headers.get('content-type')||''}}last=new Error(`${r.status} ${url}`)}catch(e){last=e}await sleep(250*a)}throw last||new Error('asset fetch failed')}
async function mapLimit(items,n,fn){let i=0;async function w(){while(true){const j=i++;if(j>=items.length)return;await fn(items[j],j)}}await Promise.all(Array.from({length:Math.min(n,items.length)},w))}

async function localizeAssets(){
  const htmlFiles=[];async function walk(d){for(const e of await fs.readdir(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory())await walk(p);else if(e.name.endsWith('.html'))htmlFiles.push(p)}}await walk(DIST);
  const taskMap=new Map();
  const add=(inf)=>{const rel=safeRel(inf.rel);let t=taskMap.get(rel);if(!t){t={rel,candidates:[]};taskMap.set(rel,t)}for(const c of inf.candidates)if(c&&!t.candidates.includes(c))t.candidates.push(c)};
  const htmlRaw=new Map();
  for(const p of htmlFiles){let s=await fs.readFile(p,'utf8');htmlRaw.set(p,s);for(const r of findAssetRefs(s))add(r)}
  const manifest=[];let processed=new Set();
  while(true){const batch=[...taskMap.values()].filter(t=>!processed.has(t.rel));if(!batch.length)break;
    await mapLimit(batch,10,async(t,idx)=>{processed.add(t.rel);const out=path.join(DIST,'assets','faro',t.rel);await fs.mkdir(path.dirname(out),{recursive:true});let buf,sourceUrl,contentType='';const cached=CACHE?path.join(CACHE,t.rel):null;
      if(cached&&await exists(cached)){buf=await fs.readFile(cached);sourceUrl='netlify-cache://'+t.rel}
      else if(TEST_PLACEHOLDERS){buf=Buffer.from(`V24_TEST ${t.rel}`);sourceUrl='placeholder://test'}
      else{const got=await fetchWithRetry(t.candidates);buf=got.buf;sourceUrl=got.url;contentType=got.contentType;if(cached){await fs.mkdir(path.dirname(cached),{recursive:true});await fs.writeFile(cached,buf)}}
      if(/\.css(?:$|\?)/i.test(t.rel)||/text\/css/i.test(contentType)){
        let css=buf.toString('utf8');const refs=[];
        css=css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi,(all,q,u)=>{if(/^(data:|blob:|#)/i.test(u))return all;const inf=assetInfoFromRef(u,sourceUrl);if(!inf)return all;add(inf);refs.push(inf);return `url(${q}/assets/faro/${safeRel(inf.rel)}${q})`});
        css=css.replace(/@import\s+(?:url\()?\s*(["'])([^"']+)\1\s*\)?/gi,(all,q,u)=>{const inf=assetInfoFromRef(u,sourceUrl);if(!inf)return all;add(inf);return `@import ${q}/assets/faro/${safeRel(inf.rel)}${q}`});buf=Buffer.from(css);
      }
      await fs.writeFile(out,buf);manifest.push({path:t.rel,bytes:buf.length,sha256:crypto.createHash('sha256').update(buf).digest('hex'),source:sourceUrl});
      if((idx+1)%25===0||idx+1===batch.length)console.log(`  asset batch: ${idx+1}/${batch.length}`);
    });
  }
  // Rewrite all known asset references in HTML to local paths.
  for(const [p,raw] of htmlRaw){let s=raw;s=s.replace(/(?:https?:\/\/farofilmfest\.com\/[^"'()\s<>]*?_assets\/|\/_faro\/(?:home|2026|2025|2024)\/|\/_assets\/)([^"'()\s<>?#]+)/g,(_m,rel)=>`/assets/faro/${safeRel(rel)}`);s=s.replace(/\scrossorigin=(?:"[^"]*"|'[^']*')/gi,'');await fs.writeFile(p,s)}
  manifest.sort((a,b)=>a.path.localeCompare(b.path));const totalBytes=manifest.reduce((n,x)=>n+x.bytes,0);await fs.writeFile(path.join(DIST,'AUTONOMY-REPORT.json'),JSON.stringify({version:24,generatedAt:new Date().toISOString(),runtimeOriginDependency:false,assetCount:manifest.length,totalBytes,assets:manifest},null,2));
  return {assetCount:manifest.length,totalBytes};
}

await fs.rm(DIST,{recursive:true,force:true});await copyDir(SRC,DIST);
let browser=null;let navHtml='';const report={version:24,generatedAt:new Date().toISOString(),pages:[],liveCapture:!OFFLINE};
try{
  chromium.setGraphicsMode=false;const executablePath=await chromium.executablePath();browser=await puppeteer.launch({args:await puppeteer.defaultArgs({args:chromium.args,headless:'shell'}),executablePath,headless:'shell',defaultViewport:{width:BASE,height:VIEW_H}});
  if(!OFFLINE){
    for(const item of PAGES){
      // Deliberately no silent fallback here. A successful production deploy
      // must contain every live Canva section fully hydrated.
      const got=await captureLive(browser,item,navHtml);if(item.kind==='home')navHtml=got.navHtml;
      const dest=path.join(DIST,item.out);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,got.html);
      report.pages.push({...item,mode:'live-section-capture',fallbackSections:got.fallbacks,sectionCount:got.sectionCount,sourceSectionCount:got.sourceSectionCount,hydratedCount:got.hydratedCount,bytes:got.html.length});
    }
  }else{
    for(const item of PAGES){const fallback=await fs.readFile(path.join(DIST,item.out),'utf8');const fixed=await staticRepairWithBrowser(browser,fallback,{home:item.kind==='home',sourceYear:item.sourceYear,targetYear:item.targetYear,navHtml});if(item.kind==='home')navHtml=fixed.navHtml;await fs.writeFile(path.join(DIST,item.out),fixed.html);report.pages.push({...item,mode:'offline-test-fallback',sectionCount:fixed.sectionCount});}
  }
}finally{if(browser)await browser.close()}

// Make the requested homepage subtitle explicit even if Canva split it into several tiny spans.
{
  const hp=path.join(DIST,'index.html');let s=await fs.readFile(hp,'utf8');s=s.replace(/OLMA DJON/g,'Katya Mokolo | FRANCE');await fs.writeFile(hp,s);
}
const assets=await localizeAssets();report.assets=assets;await fs.writeFile(path.join(DIST,'BUILD-REPORT-V24.json'),JSON.stringify(report,null,2));console.log(`V24 build complete: ${assets.assetCount} local FARO assets, ${(assets.totalBytes/1024/1024).toFixed(2)} MB`);
