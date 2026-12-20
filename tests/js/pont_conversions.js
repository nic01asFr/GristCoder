// Rejoue le pont injecte dans les ecrans (GRIST_BRIDGE_SCRIPT de widget.html) contre un faux Grist.
const fs=require('fs');const h=fs.readFileSync(process.argv[2],'utf8');
const m=h.match(/const GRIST_BRIDGE_SCRIPT =\n([\s\S]*?"\}\)\(\);";)/);
const src=eval(m[1].replace(/;$/,''));
const sent=[];let listeners=[];
global.window={addEventListener:(t,f)=>listeners.push(f),parent:null};
window.parent={postMessage:(msg)=>{sent.push(msg);setTimeout(()=>{let r;
 if(msg.action==='fetchTable'){const n=msg.args[0];
  if(n==='_grist_Tables')r={id:[1,2],tableId:['Interventions','Batiments']};
  else if(n==='_grist_Tables_column')r={id:[1,2,3,4,5,6],parentId:[1,1,1,1,1,2],colId:['Batiment','DatePrevue','Cout','Titre','Echeance','Nom'],type:['Ref:Batiments','Date','Numeric','Text','DateTime','Text']};
  else r={id:[1],Titre:['x']};}
 else r=true;
 listeners.forEach(f=>f({data:{type:'grist-bridge-response',callbackId:msg.callbackId,result:r}}));},1);}};
global.document={createElement:()=>({})};
const err=console.error;console.error=(...a)=>err('CONSOLE:',...a);
eval(src);
(async()=>{
 await window.grist.docApi.addRow('Interventions',{Batiment:'2',DatePrevue:'2027-01-15',Cout:'12,5',Titre:'t',Echeance:'2027-01-15T10:00:00Z'});
 await window.grist.docApi.updateRow('Interventions','3',{Batiment:'',DatePrevue:20833});
 sent.filter(s=>s.action==='applyUserActions').forEach(s=>console.log(JSON.stringify(s.args[0])));
 const u=window.grist.util; console.log(u.dateISO(1799971200), u.dateTexte(1799971200), u.fromDate('2027-01-15'));
 process.exit(0);
})();
