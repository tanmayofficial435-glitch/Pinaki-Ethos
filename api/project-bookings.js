const crypto = require("crypto");
const COOKIE = "pe_admin_session";
function headers(res){res.setHeader("Content-Type","application/json; charset=utf-8");res.setHeader("Cache-Control","no-store, no-cache, must-revalidate, private");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Referrer-Policy","no-referrer");}
function body(req){if(req.body&&typeof req.body==="object")return req.body;if(typeof req.body==="string"){try{return JSON.parse(req.body)||{};}catch{}}return {};}
function originOK(req){const origin=req.headers.origin;const host=String(req.headers["x-forwarded-host"]||req.headers.host||"").split(",")[0].trim().toLowerCase();if(!origin||!host)return false;try{const u=new URL(origin);return u.host.toLowerCase()===host&&(u.protocol==="https:"||(u.protocol==="http:"&&["localhost","127.0.0.1"].includes(u.hostname)));}catch{return false;}}
function adminOK(req){const secret=process.env.ADMIN_SESSION_SECRET||"",password=process.env.ADMIN_PASSWORD||"";if(password.length<12||secret.length<64)return false;let value="";for(const part of String(req.headers.cookie||"").split(";")){const i=part.indexOf("=");if(i>=0&&part.slice(0,i).trim()===COOKIE)value=part.slice(i+1).trim();}const p=value.split(".");if(p.length!==2||!/^\d{13}$/.test(p[0]))return false;const expected=Buffer.from(crypto.createHmac("sha256",secret).update(p[0]).digest("base64url")),actual=Buffer.from(p[1]);if(expected.length!==actual.length||!crypto.timingSafeEqual(expected,actual))return false;const age=Date.now()-Number(p[0]);return age>=-60000&&age<=8*60*60*1000;}
async function db(path,options={}){const url=process.env.SUPABASE_URL||"",key=process.env.SUPABASE_SERVICE_ROLE_KEY||"";if(!url.startsWith("https://")||!key){const e=new Error("Booking database is not configured. Contact Pinaki Ethos support.");e.status=503;throw e;}const response=await fetch(url.replace(/\/+$/,"")+"/rest/v1/"+path,{method:options.method||"GET",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json",Prefer:options.prefer||"return=representation"},body:options.body?JSON.stringify(options.body):undefined,signal:AbortSignal.timeout(10000)});const raw=await response.text();let data=[];try{data=raw?JSON.parse(raw):[];}catch{}if(!response.ok){const e=new Error(data?.message||"Booking database request failed.");e.status=response.status>=500?503:400;throw e;}return data;}
const clean=(v,n)=>String(v||"").trim().slice(0,n);
module.exports=async function(req,res){headers(res);if(!["GET","POST","PATCH"].includes(req.method)){res.setHeader("Allow","GET, POST, PATCH");return res.status(405).json({ok:false,error:"Method not allowed."});}
try{
 if(req.method==="POST"){
  if(!originOK(req))return res.status(403).json({ok:false,error:"Request origin was not accepted."});
  const b=body(req);if(clean(b.website,120))return res.status(201).json({ok:true,booking:{id:"PEB-"+crypto.randomBytes(5).toString("hex").toUpperCase()},message:"Booking request received."});
  const promoCode=clean(b.promoCode,24).toUpperCase();if(promoCode&&promoCode!=="PINAKI1000")return res.status(400).json({ok:false,error:"That redemption code is not valid. Check the code and try again."});const name=clean(b.name,80),email=clean(b.email,160).toLowerCase(),phone=clean(b.phone,24),service=clean(b.service,80),date=clean(b.date,10),time=clean(b.time,20),budget=clean(b.budget,60),details=clean(b.details,2500)+(promoCode?"\n\nOffer redemption code: "+promoCode:"");
  if(name.length<2||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||phone.length<7||!service||!/^(20\d{2})-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.test(date)||!time||details.length<10)return res.status(400).json({ok:false,error:"Complete all required fields with valid contact and booking details."});
  const booking={booking_id:"PEB-"+crypto.randomBytes(6).toString("hex").toUpperCase(),customer_name:name,email,phone,service,preferred_date:date,preferred_time:time,budget,details,status:"pending"};
  const inserted=await db("pe_project_bookings",{method:"POST",body:booking});
  return res.status(201).json({ok:true,booking:{id:inserted?.[0]?.booking_id||booking.booking_id,status:"pending"},message:"Your booking request has been received. It is awaiting confirmation from Pinaki Ethos."});
 }
 if(!adminOK(req))return res.status(401).json({ok:false,error:"Management session expired. Sign in again."});
 if(req.headers.origin&&!originOK(req))return res.status(403).json({ok:false,error:"Request origin was not accepted."});
 if(req.method==="GET"){const rows=await db("pe_project_bookings?select=*&order=created_at.desc&limit=300");return res.status(200).json({ok:true,bookings:rows});}
 const b=body(req),id=clean(b.id,32),status=clean(b.status,20),note=clean(b.note,500);
 if(!/^PEB-[A-Fa-f0-9]{12}$/.test(id)||!["confirmed","declined","completed"].includes(status))return res.status(400).json({ok:false,error:"Choose a valid booking and status."});
 const updated=await db("pe_project_bookings?booking_id=eq."+encodeURIComponent(id),{method:"PATCH",body:{status,management_note:note,updated_at:new Date().toISOString()}});
 if(!updated.length)return res.status(404).json({ok:false,error:"Booking not found."});
 return res.status(200).json({ok:true,booking:updated[0],message:"Booking status updated."});
}catch(e){return res.status(Number(e.status)||500).json({ok:false,error:String(e.message||"Booking service failed.").slice(0,220)});}
};