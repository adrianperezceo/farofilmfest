import fs from 'node:fs/promises';
import path from 'node:path';
const ROOT=process.cwd(),DIST=path.join(ROOT,'dist');
const errors=[];
async function read(rel){try{return await fs.readFile(path.join(DIST,rel),'utf8')}catch(e){errors.push(`${rel}: missing`);return ''}}
const pages={home:'index.html','2026':'2026-results/index.html','2025':'2025-results/index.html','2024':'2024-results/index.html','2023':'2023-results/index.html'};
const html={};for(const [k,p] of Object.entries(pages))html[k]=await read(p);
for(const [k,s] of Object.entries(html)){
  if(!s)continue;
  if(/class=["'][^"']*IwXXkw/i.test(s))errors.push(`${k}: Canva loader shell remains`);
  if(!/id=["']faro-v24-static["']/.test(s) && k!=='2026')errors.push(`${k}: static-flow CSS missing`);
  if(!/id=["']faro-v24-fit["']/.test(s) && k!=='2026')errors.push(`${k}: full-width fit script missing`);
  if(/\/_faro\//.test(s))errors.push(`${k}: old FARO proxy route remains`);
  if(/https?:\/\/farofilmfest\.com\/[^"'()\s<>]*_assets\//i.test(s))errors.push(`${k}: runtime FARO asset dependency remains`);
}
for(const pageKey of ['home','2026','2025','2024','2023']){
  for(const y of [2026,2025,2024,2023]){
    if(!new RegExp(`href=[\"']/${y}-results/`, 'i').test(html[pageKey]))errors.push(`${pageKey}: ${y} results/nav link missing`);
  }
}
if(!/BARTOGAY LAKE/i.test(html.home))errors.push('homepage: BARTOGAY LAKE missing');
if(!/Katya Mokolo\s*\|\s*FRANCE/i.test(html.home))errors.push('homepage: Katya Mokolo | FRANCE missing');
if(/OLMA DJON/i.test(html.home))errors.push('homepage: stale OLMA DJON remains');
if(!/Best Short Film/i.test(html['2026'])||!/Best Unproduced Screenplay/i.test(html['2026']))errors.push('2026: expected result categories missing');
if(/KAREEM[\s\S]{0,250}Best Queer|Best Queer[\s\S]{0,250}KAREEM/i.test(html['2026']))errors.push('2026: KAREEM incorrectly near Best Queer');
for(const y of [2025,2024,2023]){
  const s=html[String(y)];
  const sections=(s.match(/<section\b/gi)||[]).length;if(sections<5)errors.push(`${y}: suspiciously few sections (${sections})`);
  const text=s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();if(text.length<2500)errors.push(`${y}: suspiciously little content (${text.length} chars)`);
}
let report={};try{report=JSON.parse(await fs.readFile(path.join(DIST,'AUTONOMY-REPORT.json'),'utf8'))}catch{errors.push('AUTONOMY-REPORT.json missing')}
if(report.runtimeOriginDependency!==false)errors.push('autonomy report does not confirm runtimeOriginDependency=false');
if(!report.assetCount || report.assetCount<20)errors.push(`autonomy report assetCount suspicious: ${report.assetCount}`);
// Production builds must prove that every source section was hydrated live;
// no silent forensic fallback is accepted anymore.
let buildReport={};try{buildReport=JSON.parse(await fs.readFile(path.join(DIST,'BUILD-REPORT-V24.json'),'utf8'))}catch{errors.push('BUILD-REPORT-V24.json missing')}
if(buildReport.liveCapture===true){for(const p of buildReport.pages||[]){if(p.mode!=='live-section-capture')errors.push(`${p.out}: not a live section capture`);if((p.fallbackSections||0)!==0)errors.push(`${p.out}: ${p.fallbackSections} fallback sections used`);if((p.hydratedCount||0)<(p.sourceSectionCount||0))errors.push(`${p.out}: hydrated ${p.hydratedCount}/${p.sourceSectionCount} source sections`)}}
// Ensure every internal results route exists physically.
for(const rel of Object.values(pages)){try{await fs.access(path.join(DIST,rel))}catch{errors.push(`route file missing: ${rel}`)}}
if(errors.length){console.error('V24 VALIDATION FAILED');errors.forEach(e=>console.error(' - '+e));process.exit(1)}
console.log(`V24 VALIDATION PASS — ${report.assetCount} vendored assets, no loaders, 5 physical routes, autonomous runtime.`);
