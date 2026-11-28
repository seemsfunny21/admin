// Central Admin routes API. The predictions session is checked server-side on every action.
const base=Deno.env.get("SUPABASE_URL")||"";
const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const origin="https://seemsfunny21.github.io";
const headers={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"content-type,x-predictions-session","Access-Control-Allow-Methods":"POST,OPTIONS","Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const reply=(body,status=200)=>new Response(status===204?null:JSON.stringify(body),{status,headers});
const uid=x=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const validDay=x=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+"T00:00:00Z"))&&new Date(x+"T00:00:00Z").toISOString().slice(0,10)===x;
const validTime=x=>typeof x==="string"&&x.length<=40&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(x)&&validDay(x.slice(0,10))&&Number.isFinite(Date.parse(x));
const day=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Athens",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day};
async function db(path,body){if(!base||!key)throw Error("Η βάση δεν είναι διαθέσιμη.");const r=await fetch(base+"/rest/v1/"+path,{method:body===undefined?"GET":"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});const d=await r.json();if(!r.ok)throw Error(typeof d.message==="string"?d.message:"Σφάλμα βάσης.");return d}
const runFields="id,service_date,route_code,driver_id,departure_at,arrival_at,estimated_return_at,estimation_samples,updated_at";
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return reply(null,204);
 if(req.method!=="POST")return reply({error:"Μη επιτρεπτή μέθοδος."},405);
 const reqOrigin=req.headers.get("origin");if(reqOrigin&&reqOrigin!==origin)return reply({error:"Μη επιτρεπτή προέλευση."},403);
 const token=req.headers.get("x-predictions-session")||"";
 if(!/^[a-f0-9]{64}$/.test(token))return reply({error:"Χρειάζεται σύνδεση."},401);
 try{
  const a=await fetch("https://zrbmsziipzabnniqcpav.supabase.co/functions/v1/predictions-account",{method:"POST",headers:{"Content-Type":"application/json","x-predictions-session":token},body:JSON.stringify({action:"work_access"}),signal:AbortSignal.timeout(8000)});
  if(!a.ok)return reply({error:"Η σύνδεση δεν είναι ενεργή."},a.status===401?401:403);
  const u=await a.json();if(u.approved!==true||u.is_admin!==true)return reply({error:"Απαιτείται Admin."},403);
  const raw=await req.text();if(raw.length>6000)return reply({error:"Μεγάλο αίτημα."},413);
  let b;try{b=JSON.parse(raw)}catch{return reply({error:"Μη έγκυρο αίτημα."},400)}
  if(!b||typeof b!=="object"||Array.isArray(b))return reply({error:"Μη έγκυρο αίτημα."},400);
  if(b.action==="state"){
   const today=day();const [routes,drivers,rows]=await Promise.all([db("dromologia_routes?select=code,name,sort_order,active&order=sort_order.asc"),db("dromologia_drivers?select=id,name,is_active&order=name.asc"),db("dromologia_runs?select="+runFields+"&service_date=eq."+today+"&order=departure_at.asc")]);
   return reply({today,routes,drivers,rows});
  }
  if(b.action==="history"){
   if(!validDay(b.from)||!validDay(b.to)||b.from>b.to||!Number.isSafeInteger(b.offset)||b.offset<0||b.offset>25000)return reply({error:"Μη έγκυρο διάστημα."},400);
   const rows=await db("dromologia_runs?select="+runFields+"&service_date=gte."+b.from+"&service_date=lte."+b.to+"&order=service_date.desc,departure_at.asc,id.asc&limit=100&offset="+b.offset);
   return reply({rows});
  }
  if(b.action==="audit"){
   if((b.run_id!=null&&!uid(b.run_id))||!Number.isSafeInteger(b.offset??0)||(b.offset??0)<0||(b.offset??0)>25000)return reply({error:"Μη έγκυρη καταχώριση."},400);
   const rows=await db("dromologia_audit?select=id,run_id,action,old_value,new_value,reason,created_at"+(b.run_id?"&run_id=eq."+b.run_id:"")+"&order=created_at.desc,id.desc&limit=100&offset="+(b.offset??0));
   return reply({rows});
  }
  if(b.action==="correct"||b.action==="remove"){
   const reason=typeof b.p_reason==="string"?b.p_reason.trim():"";
   if(!uid(b.p_run)||reason.length<4||reason.length>500)return reply({error:"Μη έγκυρη καταχώριση ή αιτιολογία."},400);
   if(b.action==="correct"){
    if(!uid(b.p_driver)||!validTime(b.p_departure)||(b.p_arrival!==null&&(!validTime(b.p_arrival)||Date.parse(b.p_arrival)<Date.parse(b.p_departure))))return reply({error:"Μη έγκυρος οδηγός ή χρόνος."},400);
    const result=await db("rpc/dromologia_correct",{p_run:b.p_run,p_driver:b.p_driver,p_departure:b.p_departure,p_arrival:b.p_arrival,p_reason:reason});
    return reply({ok:true,result});
   }
   const result=await db("rpc/dromologia_remove",{p_run:b.p_run,p_reason:reason});return reply({ok:true,result});
  }
  return reply({error:"Άγνωστη ενέργεια."},400);
 }catch(e){console.error("admin routes request failed");return reply({error:e instanceof Error?e.message:"Αδυναμία σύνδεσης."},400)}
});
