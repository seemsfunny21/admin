import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import * as webpush from "jsr:@negrel/webpush@0.5.0";
const URL=Deno.env.get("SUPABASE_URL")!,KEY=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,ORIGIN="https://seemsfunny21.github.io";
const db=createClient(URL,KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const headers={"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
const fail=(error:string,status=400)=>reply({ok:false,error},status);
const sha=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");
async function secret(name:string){const r=await db.from("reminder_push_secrets").select("value").eq("name",name).single();if(r.error||!r.data)throw Error("Missing configuration");return r.data.value;}
async function authorized(token:unknown){if(typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token))return false;const r=await fetch(URL+"/functions/v1/system-maintenance",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"verify",adminToken:token}),signal:AbortSignal.timeout(8000)});return r.ok&&(await r.json()).ok===true}
let serverPromise:Promise<webpush.ApplicationServer>|null=null;
function server(){return serverPromise||=(async()=>{const v=await secret("vapid");return webpush.ApplicationServer.new({contactInformation:ORIGIN+"/admin/",vapidKeys:await webpush.importVapidKeys(v.exported as webpush.ExportedVapidKeys)})})().catch(e=>{serverPromise=null;throw e})}
function endpointValid(v:unknown):v is string{if(typeof v!=="string"||v.length>1600)return false;try{const u=new globalThis.URL(v);return u.protocol==="https:"&&!u.port&&!u.username&&!u.password&&!u.hash&&(u.hostname==="fcm.googleapis.com"||u.hostname.endsWith(".push.apple.com")||u.hostname.endsWith(".push.services.mozilla.com"))}catch{return false}}
const keyValid=(v:unknown,min:number,max:number)=>typeof v==="string"&&v.length>=min&&v.length<=max&&/^[A-Za-z0-9_-]+$/.test(v);
async function send(d:any,test=false,healthBody?:string){const app=await server();await app.subscribe({endpoint:d.endpoint,keys:{p256dh:d.p256dh,auth:d.auth}}).pushTextMessage(JSON.stringify({title:"Διαχείριση συστήματος",body:healthBody|| (test?"Η δοκιμαστική ειδοποίηση του Admin λειτουργεί.":"Εκκρεμεί το εβδομαδιαίο Backup. Κράτησε τα αντίγραφα στον υπολογιστή και επιβεβαίωσέ τα στο Admin."),tag:healthBody?"admin-system-health":test?"admin-test":"admin-weekly-backup",url:ORIGIN+"/admin/"}),{ttl:3600})}
async function receipt(){const r=await db.rpc("system_backup_receipt",{p_confirm:false});if(r.error)throw r.error;return r.data}
async function sendNativeFcm(cronToken:string,body:string,tag:string,deliveryKey:string,kind:"backup"|"health"){
 const response=await fetch("https://zrbmsziipzabnniqcpav.supabase.co/functions/v1/voltes-fcm",{
  method:"POST",headers:{"Content-Type":"application/json","x-admin-backup-cron":cronToken},
  body:JSON.stringify({action:"sendAdminBackup",body,tag,deliveryKey,kind}),signal:AbortSignal.timeout(10000)
 });
 const result=await response.json().catch(()=>({}));
 if(!response.ok||result.ok!==true)throw new Error("Native Admin FCM failed ("+response.status+"): "+String(result.error||"unknown"));
 return result;
}
async function dispatch(req:Request){const key=await secret("admin-backup-cron");if(req.headers.get("X-Admin-Backup-Cron")!==key.token)return fail("Forbidden",403);
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Athens",year:"numeric",month:"2-digit",day:"2-digit",weekday:"short",hour:"2-digit",hourCycle:"h23"}).formatToParts(new Date()).map(x=>[x.type,x.value]));
 const hour=Number(parts.hour);if(parts.weekday!=="Sun"||![9,12,15,18,21].includes(hour))return reply({ok:true,skipped:"outside schedule"});
 const status=await receipt();if(status.confirmed_at)return reply({ok:true,skipped:"confirmed"});
 const slot=status.sunday+":"+hour;const devices=await db.from("admin_backup_push_devices").select("*").eq("enabled",true).limit(10);if(devices.error)throw devices.error;
 let sent=0,failed=0;for(const d of devices.data||[]){if(d.last_slot===slot||d.disabled_kinds?.includes("backup"))continue;if((await receipt()).confirmed_at)break;
 const claim=await db.from("admin_backup_push_devices").update({last_slot:slot}).eq("endpoint_hash",d.endpoint_hash).eq("enabled",true).or("last_slot.is.null,last_slot.neq."+slot).select("endpoint_hash");if(claim.error)throw claim.error;if(!claim.data?.length)continue;
 try{await send(d);sent++}catch(e){failed++;const code=Number((e as any)?.response?.status||(e as any)?.status||0);if([404,410].includes(code))await db.from("admin_backup_push_devices").update({enabled:false}).eq("endpoint_hash",d.endpoint_hash)}
 }
 let nativeSent=0,nativeFailed=0;
 try{
  const native=await sendNativeFcm(key.token,"Εκκρεμεί το εβδομαδιαίο Backup. Κράτησε τα αντίγραφα στον υπολογιστή και επιβεβαίωσέ τα στο Admin.","admin-weekly-backup","backup-"+status.sunday+"-"+hour,"backup");
  nativeSent=Number(native.sent||0);nativeFailed=Number(native.failed||0);
 }catch(e){nativeFailed++;console.error("Native Admin backup dispatch failed",String(e).slice(0,250));}
 return reply({ok:true,sent,failed,nativeSent,nativeFailed});
}
async function healthDispatch(req:Request){
 const key=await secret("admin-backup-cron");if(req.headers.get("X-Admin-Backup-Cron")!==key.token)return fail("Forbidden",403);
 const issues:string[]=[];
 function inspect(label:string,data:any){
  if(!data||typeof data.capacity_percent!=="number"){issues.push(label+": δεν επιβεβαιώθηκε η κατάσταση");return}
  if(data.capacity_percent>=70)issues.push(label+": χωρητικότητα "+data.capacity_percent+"%");
  if(data.integrity_issues>0)issues.push(label+": "+data.integrity_issues+" ευρήματα ακεραιότητας");
  if(data.failed_jobs>0)issues.push(label+": "+data.failed_jobs+" αποτυχίες cron");
  if(data.job_deviations>0)issues.push(label+": "+data.job_deviations+" αποκλίσεις εργασιών");
  if(data.maintenance_failed)issues.push(label+": αποτυχία συντήρησης");
  if(data.health_stale||data.integrity_stale||data.nightly_stale)issues.push(label+": καθυστέρηση ελέγχων");
 }
 try{const r=await db.rpc("system_health_summary");if(r.error)throw r.error;inspect("Κεντρική βάση",r.data)}catch{issues.push("Κεντρική βάση: δεν επιβεβαιώθηκε η κατάσταση")}
 try{const k=await db.rpc("system_health_relay_config");if(k.error||typeof k.data!=="string"||!/^[a-f0-9]{64}$/.test(k.data))throw Error("relay unavailable");const r=await fetch("https://oikcdjnxkmgrpyedxera.supabase.co/functions/v1/system-maintenance",{method:"POST",headers:{"Content-Type":"application/json","X-System-Health-Relay":k.data},body:JSON.stringify({action:"health_relay"}),signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error("relay unavailable");inspect("Δρομολόγια", (await r.json()).data)}catch{issues.push("Δρομολόγια: δεν επιβεβαιώθηκε η κατάσταση")}
 if(!issues.length)return reply({ok:true,skipped:"healthy"});
 const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Athens",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
 const devices=await db.from("admin_backup_push_devices").select("*").eq("enabled",true).limit(10);if(devices.error)throw devices.error;
 let sent=0,failed=0;for(const d of devices.data||[]){
  if(d.disabled_kinds?.includes("health"))continue;
  if(d.last_health_day===day)continue;
  const claim=await db.from("admin_backup_push_devices").update({last_health_day:day}).eq("endpoint_hash",d.endpoint_hash).eq("enabled",true).or("last_health_day.is.null,last_health_day.lt."+day).select("endpoint_hash");if(claim.error)throw claim.error;if(!claim.data?.length)continue;
  const body=("Χρειάζεται έλεγχος: "+issues.slice(0,3).join(" · ")+". Άνοιξε το Admin.").slice(0,250);
  try{await send(d,false,body);sent++}catch(e){failed++;const code=Number((e as any)?.response?.status||(e as any)?.status||0);if([404,410].includes(code))await db.from("admin_backup_push_devices").update({enabled:false}).eq("endpoint_hash",d.endpoint_hash)}
 }
 let nativeSent=0,nativeFailed=0;
 try{
  const native=await sendNativeFcm(key.token,("Χρειάζεται έλεγχος: "+issues.slice(0,3).join(" · ")+". Άνοιξε το Admin.").slice(0,250),"admin-system-health","health-"+day,"health");
  nativeSent=Number(native.sent||0);nativeFailed=Number(native.failed||0);
 }catch(e){nativeFailed++;console.error("Native Admin health FCM failed",String(e).slice(0,250));}
 return reply({ok:true,issues:issues.length,sent,failed,nativeSent,nativeFailed});
}
Deno.serve(async req=>{if(req.method==="OPTIONS")return new Response(null,{status:204,headers});if(req.method!=="POST")return fail("Method not allowed",405);const origin=req.headers.get("Origin");if(origin&&origin!==ORIGIN)return fail("Forbidden",403);
 try{const raw=await req.text();if(raw.length>4500)return fail("Request too large",413);const p=JSON.parse(raw);if(p.action==="dispatch")return await dispatch(req);if(p.action==="health_dispatch")return await healthDispatch(req);
 if(!await authorized(p.adminToken))return fail("Απαιτείται σύνδεση διαχειριστή.",403);
 if(p.action==="config"){const v=await secret("vapid");return reply({ok:true,vapidPublicKey:v.publicKey})}
 const endpoint=p.subscription?.endpoint||p.endpoint;if(!endpointValid(endpoint))return fail("Μη έγκυρη συνδρομή.");
 const hash=await sha(endpoint);
 if(p.action==="subscribe"){const k=p.subscription?.keys;if(!keyValid(k?.p256dh,80,100)||!keyValid(k?.auth,20,30))return fail("Μη έγκυρη συνδρομή.");
 const existing=await db.from("admin_backup_push_devices").select("endpoint_hash").eq("endpoint_hash",hash).maybeSingle();if(existing.error)throw existing.error;if(!existing.data){const c=await db.from("admin_backup_push_devices").select("*",{head:true,count:"exact"}).eq("enabled",true);if(c.error)throw c.error;if((c.count||0)>=10)return fail("Όριο συσκευών.",429)}
 const r=await db.from("admin_backup_push_devices").upsert({endpoint_hash:hash,endpoint,p256dh:k.p256dh,auth:k.auth,enabled:true,updated_at:new Date().toISOString()},{onConflict:"endpoint_hash"});if(r.error)throw r.error;return reply({ok:true,enabled:true})}
 if(p.action==="preferences"||p.action==="set_preferences"){
   if(p.action==="set_preferences"){
    const values=p.disabled;if(!Array.isArray(values)||values.length>2||values.some((v:unknown)=>typeof v!=="string"||!["backup","health"].includes(v as string)))return fail("Invalid notification categories",400);
    const {error}=await db.from("admin_backup_push_devices").update({disabled_kinds:[...new Set(values)]}).eq("endpoint_hash",hash);if(error)throw error;
   }
   const {data:pref,error:pe}=await db.from("admin_backup_push_devices").select("disabled_kinds").eq("endpoint_hash",hash).single();if(pe)throw pe;
   return reply({ok:true,disabled:pref.disabled_kinds||[]});
  }
  if(p.action==="disable"){const r=await db.from("admin_backup_push_devices").update({enabled:false}).eq("endpoint_hash",hash);if(r.error)throw r.error;return reply({ok:true,enabled:false})}
 if(p.action==="status"){const r=await db.from("admin_backup_push_devices").select("enabled").eq("endpoint_hash",hash).maybeSingle();if(r.error)throw r.error;return reply({ok:true,enabled:r.data?.enabled===true})}
 if(p.action==="test"){const r=await db.from("admin_backup_push_devices").select("*").eq("endpoint_hash",hash).eq("enabled",true).maybeSingle();if(r.error)throw r.error;if(!r.data)return fail("Ενεργοποίησε τις ειδοποιήσεις.",409);const now=new Date(),cutoff=new Date(now.getTime()-60000).toISOString();const claim=await db.from("admin_backup_push_devices").update({last_test_at:now.toISOString()}).eq("endpoint_hash",hash).or("last_test_at.is.null,last_test_at.lt."+cutoff).select("endpoint_hash");if(claim.error)throw claim.error;if(!claim.data?.length)return fail("Περίμενε ένα λεπτό.",429);await send(r.data,true);return reply({ok:true,sent:true})}
 return fail("Unknown action",404);
 }catch{return fail("Προσωρινή αδυναμία υπηρεσίας ειδοποιήσεων.",503)}
});