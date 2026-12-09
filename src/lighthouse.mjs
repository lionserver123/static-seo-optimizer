import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
const base=new URL(process.env.SITE_URL);
const prefix=base.pathname.replace(/\/$/,'')+'/';
const report=path.resolve('lighthouse-report');
await fs.mkdir(report,{recursive:true});
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2','.woff':'font/woff','.avif':'image/avif'};
const runs=Number(process.env.LH_RUNS||3);
if(!Number.isInteger(runs)||runs<1||runs>5)throw Error('lighthouse-runs must be 1–5');
const rows=[];
for(const [label,dir] of [['before','website'],['after','dist']]){
 const root=path.resolve(dir);
 const server=http.createServer(async(req,res)=>{
  try{
   const u=new URL(req.url,'http://localhost');
   if(!u.pathname.startsWith(prefix)){res.writeHead(404).end();return;}
   const rel=decodeURIComponent(u.pathname.slice(prefix.length));
   const target=path.resolve(root,rel);
   if(target!==root&&!target.startsWith(root+path.sep)){res.writeHead(403).end();return;}
   for(const f of [target,path.join(target,'index.html'),target+'.html']){
    try{const st=await fs.stat(f);if(!st.isFile())continue;const data=await fs.readFile(f);res.writeHead(200,{'Content-Type':mime[path.extname(f)]||'application/octet-stream'});res.end(data);return;}catch{}
   }
   res.writeHead(404).end();
  }catch{res.writeHead(400).end();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(4173,'127.0.0.1',resolve)});
 try{
  const out=path.join(report,label);await fs.mkdir(out,{recursive:true});
  const url='http://127.0.0.1:4173'+prefix;
  for(let i=1;i<=runs;i++){
   const file=path.join(out,'run-'+i);
   await new Promise((resolve,reject)=>{
    const child=spawn('npx',['--yes','--package=lighthouse@12.6.0','lighthouse',url,'--output=json','--output=html','--output-path='+file,'--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage','--quiet'],{stdio:'inherit'});
    child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Lighthouse exit '+code)));
   });
   const lhr=JSON.parse(await fs.readFile(file+'.report.json','utf8'));
   if(lhr.runtimeError)throw Error(lhr.runtimeError.message);
   const row={label,run:i};
   for(const k of ['performance','seo','accessibility','best-practices'])row[k]=lhr.categories[k]?.score==null?null:lhr.categories[k].score*100;
   for(const k of ['largest-contentful-paint','first-contentful-paint','cumulative-layout-shift','total-blocking-time','speed-index'])row[k]=lhr.audits[k]?.numericValue??null;
   rows.push(row);
  }
 }finally{await new Promise(resolve=>server.close(resolve));}
}
const median=a=>{const b=a.filter(Number.isFinite).sort((x,y)=>x-y);return b.length?(b[Math.floor((b.length-1)/2)]+b[Math.floor(b.length/2)])/2:null};
const keys=Object.keys(rows[0]).filter(k=>!['label','run'].includes(k));
const lines=['## Lighthouse V1.5 — mobile lab, homepage','', '| Metric | Before median | After median |','|---|---:|---:|'];
for(const k of keys){const vals=['before','after'].map(l=>median(rows.filter(r=>r.label===l).map(r=>r[k])));lines.push('| '+k+' | '+vals.map(v=>v===null?'N/A':v.toFixed(2)).join(' | ')+' |');}
lines.push('','Local HTTP simulation; absolute production URLs and third-party requests may reach live hosts. Scores are lab measurements, not field CWV.');
await fs.writeFile(path.join(report,'summary.json'),JSON.stringify(rows,null,2));
await fs.writeFile(path.join(report,'summary.md'),lines.join('\n'));
if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,lines.join('\n')+'\n');
console.log(lines.join('\n'));
