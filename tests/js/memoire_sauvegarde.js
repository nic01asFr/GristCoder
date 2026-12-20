const store={}; let quota=600000;
global.localStorage={getItem:k=>k in store?store[k]:null,setItem:(k,v)=>{const t=Object.entries(store).reduce((n,[a,b])=>a===k?n:n+b.length,0);if(t+v.length>quota)throw new Error('QuotaExceeded');store[k]=v;},removeItem:k=>{delete store[k]}};
global.window=global; require(require('path').join(__dirname,'..','..','harness','agent-memory.js'));
const M=window.HarnessMemory; let m=M.create('doc:x');
m.add({role:'system',content:'consignes'});
m.add({role:'user',content:'Construis une app'});
for(let i=0;i<30;i++){ m.add({role:'assistant',toolCalls:[{id:'t'+i,name:'canvas_write',args:{code:'x'.repeat(250000)}}]}); m.add({role:'tool',toolCallId:'t'+i,name:'canvas_write',content:'ok'.repeat(3000)}); }
m.add({role:'assistant',content:'Fini.'});
const lu=JSON.parse(store['gcHarnessConv:doc:x']); console.log('sauvé', lu.messages.length,'messages, premier:', lu.messages[0].content, '| taille', store['gcHarnessConv:doc:x'].length);
// redémarrage tel que _semer le fait
const m2=M.create('doc:x'); const anciens=m2.all().filter(x=>x.role!=='system'); console.log('relu', anciens.length);
m2.reset({garder:true}); m2.suspendre(true); m2.add({role:'system',content:'consignes'}); m2.add({role:'system',content:'schema'.repeat(1000)});
console.log('pendant le semis, gardé:', JSON.parse(store['gcHarnessConv:doc:x']).messages.length);
anciens.forEach(x=>m2.add(x)); m2.suspendre(false);
console.log('après semis:', JSON.parse(store['gcHarnessConv:doc:x']).messages.length);
store['autre']='y'.repeat(560000);
m2.add({role:'user',content:'encore'}); console.log('stockage presque plein:', JSON.parse(store['gcHarnessConv:doc:x']).messages.length, 'dernier', JSON.parse(store['gcHarnessConv:doc:x']).messages.slice(-1)[0].content);
