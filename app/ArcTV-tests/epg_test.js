// Программа передач (0.8.16): конец раньше начала, наложения — EPG.fix (приложение) и clipEnds (сервер).
// Запуск: node ArcTV-tests/epg_test.js
const fs=require('fs'), vm=require('vm'), path=require('path');
process.argv[2]=process.argv[2]||path.join(__dirname,'..','ArcTV','js','epg.js'); process.argv[3]=process.argv[3]||require('./server_dir')('lib','epg.js');
const ctx={console, U:{}, CONFIG:{}, setTimeout};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(process.argv[2],'utf8')+';this.EPG=EPG;', ctx);
const EPG=ctx.EPG;
const day=86400, base=Date.UTC(2026,10,11,16,0)/1000, now=Date.UTC(2026,10,18,17,18)/1000;
function mk(){ const a=[]; for(let t=base;t<base+9*day;t+=1800){ a.push({s:t,e:t+1800,t:'x'}); }
  // испорченные: каждый день 03:30 UTC (05:30 Киев) — конец на сутки раньше
  for(const p of a){ const d=new Date(p.s*1000); if(d.getUTCHours()===3&&d.getUTCMinutes()===30){ p.e-=day; } }
  return a; }
// старый поиск на испорченных
EPG.data={hg:mk()}; const raw=EPG.at('hg',now);
EPG.data={hg:EPG.fix(mk())}; const fixed=EPG.at('hg',now);
const arr=EPG.data.hg, bad=arr.filter(p=>p.e<=p.s).length, over=arr.filter((p,i)=>arr[i+1]&&p.e>arr[i+1].s).length;
console.log('APP raw at:',raw, '| fixed at:', fixed&&new Date(fixed.s*1000).toISOString(), '| NEG left',bad,'overlaps',over,'len',arr.length);
// наложение (ошибка 0.8.11) и перемешанный порядок
const b=[{s:100,e:500,t:'a'},{s:50,e:100,t:'z'},{s:200,e:300,t:'b'},{s:300,e:250,t:'c'},{s:400,e:400,t:'d'}];
console.log('APP mixed:',JSON.stringify(EPG.fix(b)));
// сервер
const sv=fs.readFileSync(process.argv[3],'utf8'); const m={exports:{}};
const src=sv.slice(sv.indexOf('function clipEnds'), sv.indexOf('function toLines'));
const clip=new Function(src+';return clipEnds;')();
const sa=mk().map(p=>[p.s,p.e,p.t]); const sc=clip(sa);
console.log('SRV NEG left',sc.filter(p=>p[1]<=p[0]).length,'overlaps',sc.filter((p,i)=>sc[i+1]&&p[1]>sc[i+1][0]).length,'len',sc.length,'same-if-clean',clip([[1,2,'a'],[2,3,'b']]).length===2);
console.log('SRV mixed:',JSON.stringify(clip([[50,100,'z'],[100,500,'a'],[200,300,'b'],[300,250,'c'],[400,400,'d']])));
let fr=0, ff=0, n=0;
const R=mk(), F=EPG.fix(mk());
for(let t=base+3600; t<base+8*day; t+=300){ n++; EPG.data={hg:R}; if(!EPG.at('hg',t)) fr++; EPG.data={hg:F}; if(!EPG.at('hg',t)) ff++; }
console.log('moments',n,'not found: raw',fr,'fixed',ff);
