const crypto = require("crypto");
const engine = require("./_lib/token-engine");
const COOKIE = "pe_admin_session";
const LEGACY = "__Host-pe_admin_session";
const TTL = 8 * 60 * 60;
function cookie(req,name){for(const part of String(req.headers.cookie||"").split(";")){const i=part.indexOf("=");if(i>=0&&part.slice(0,i).trim()===name)return part.slice(i+1).trim();}return "";}
function validAdmin(req){
 const secret=process.env.ADMIN_SESSION_SECRET||"";
 if((process.env.ADMIN_PASSWORD||"").length<12||secret.length<64)return false;
 const parts=(cookie(req,COOKIE)||cookie(req,LEGACY)).split(".");
 if(parts.length!==2||!/^[0-9]{13}$/.test(parts[0]))return false;
 const expected=Buffer.from(crypto.createHmac("sha256",secret).update(parts[0]).digest("base64url"));
 const actual=Buffer.from(parts[1]);
 if(expected.length!==actual.length||!crypto.timingSafeEqual(expected,actual))return false;
 const age=Date.now()-Number(parts[0]);return age>=-60000&&age<=TTL*1000;
}
function sameOrigin(req){
 const origin=req.headers.origin;const host=String(req.headers["x-forwarded-host"]||req.headers.host||"").split(",")[0].trim().toLowerCase();
 if(!origin||!host)return false;try{const u=new URL(origin);return u.host.toLowerCase()===host&&(u.protocol==="https:"||(u.protocol==="http:"&&["localhost","127.0.0.1"].includes(u.hostname)));}catch{return false;}
}
function body(req){if(req.body&&typeof req.body==="object")return req.body;if(typeof req.body==="string"){try{return JSON.parse(req.body)||{};}catch{}}return {};}
function replyError(res,error){const upstreamStatus=Number(error.status)||500;const status=(upstreamStatus===401||upstreamStatus===403)?502:(upstreamStatus>=400&&upstreamStatus<600?upstreamStatus:500);const message=(upstreamStatus===401||upstreamStatus===403)?"The connected Clerk service rejected its server credentials. Check CLERK_SECRET_KEY in Vercel.":(status===500?"Token management could not complete the request. Check the database configuration.":String(error.message||"Request failed.").slice(0,220));return res.status(status).json({ok:false,code:"TOKEN_SERVICE_ERROR",error:message});}
module.exports=async function(req,res){
 res.setHeader("Content-Type","application/json; charset=utf-8");res.setHeader("Cache-Control","no-store, no-cache, must-revalidate, private");res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("Referrer-Policy","no-referrer");
 if(!["GET","POST"].includes(req.method)){res.setHeader("Allow","GET, POST");return res.status(405).json({ok:false,error:"Method not allowed."});}
 if(!validAdmin(req))return res.status(401).json({ok:false,code:"ADMIN_SESSION_REQUIRED",error:"Management session expired. Sign in again."});
 if(req.method==="POST"&&!sameOrigin(req))return res.status(403).json({ok:false,error:"Request origin was not accepted."});
 try{
  if(req.method==="GET"){
   const allUsers=[];let offset=0;
   while(true){
    const page=await engine.clerk("/users?limit=100&offset="+offset+"&order_by=-created_at");
    if(!Array.isArray(page)||!page.length)break;
    allUsers.push(...page);offset+=page.length;
    if(page.length<100||offset>=10000)break;
   }
   const dbResults=await Promise.allSettled([
    engine.featureCosts(),engine.listTokenAccounts(),engine.listTokenActivity()
   ]);
   const dbReady=dbResults.every(x=>x.status==="fulfilled");
   const costs=dbResults[0].status==="fulfilled"?dbResults[0].value:{costs:{}};
   const accounts=dbResults[1].status==="fulfilled"?dbResults[1].value:[];
   const activity=dbResults[2].status==="fulfilled"?dbResults[2].value:[];
   const ownerEmail=String(process.env.PINAKI_OWNER_EMAIL||"tanmay.official435@gmail.com").trim().toLowerCase();
   const ownerId=String(process.env.PINAKI_OWNER_USER_ID||"").trim();
   const userMap=new Map();
   const list=allUsers.map(u=>{
    const email=(u.email_addresses||[]).find(e=>e.id===u.primary_email_address_id)?.email_address||(u.email_addresses||[])[0]?.email_address||"";
    const isOwner=(ownerId&&u.id===ownerId)||email.trim().toLowerCase()===ownerEmail;
    const name=[u.first_name,u.last_name].filter(Boolean).join(" ")||u.username||email||"Pinaki member";
    const row={id:u.id,name,email,isOwner,balance:isOwner?null:(dbReady?0:null)};
    userMap.set(u.id,row);return row;
   });
   for(const account of accounts){const u=userMap.get(account.user_id);if(u&&!u.isOwner)u.balance=Number(account.balance)||0;}
   const transactions=activity.map(x=>{
    const u=userMap.get(x.user_id);
    return {id:x.id,userId:x.user_id,name:u?.name||"Former/unknown member",email:u?.email||"",delta:Number(x.delta),amount:Math.abs(Number(x.delta)||0),balanceBefore:Number(x.balance_after)-Number(x.delta),balanceAfter:Number(x.balance_after),reason:x.reason,feature:x.feature,referenceId:x.reference_id,description:x.description,createdAt:x.created_at};
   });
   return res.status(200).json({ok:true,users:list,costs:costs.costs||{},transactions,memberCount:list.length,tokenDatabaseReady:dbReady,databaseWarning:dbReady?null:"Member accounts loaded. Apply cloudflare/migrations/0001_token_ledger.sql to the pinaki_tokens D1 database and configure the Cloudflare D1 API credentials in Vercel."});
  }
  const input=body(req);const action=String(input.action||"");
  if(action==="adjust"){
   const userId=String(input.userId||"");const delta=Number(input.delta);
   if(!/^user_[A-Za-z0-9_-]+$/.test(userId)||!Number.isSafeInteger(delta)||delta===0||Math.abs(delta)>10000000)return res.status(400).json({ok:false,error:"Enter a valid member and non-zero token adjustment."});
   const member=await engine.clerk("/users/"+encodeURIComponent(userId));
   const primaryEmail=(member.email_addresses||[]).find(e=>e.id===member.primary_email_address_id)?.email_address||(member.email_addresses||[])[0]?.email_address||"";
   const isOwner=(String(process.env.PINAKI_OWNER_USER_ID||"")===userId)||(primaryEmail.trim().toLowerCase()===String(process.env.PINAKI_OWNER_EMAIL||"tanmay.official435@gmail.com").trim().toLowerCase());
   if(isOwner)return res.status(400).json({ok:false,error:"The owner account has unlimited tokens and does not have a deductable balance."});
   await engine.ensureTokenAccount(userId,member.private_metadata||{},member.created_at);
   const before=await engine.supabaseRpc("pe_get_token_account",{p_user_id:userId});
   const result=await engine.adminAdjustTokens(userId,delta,"admin_adjustment",String(input.description||"Management adjustment").slice(0,160));
   return res.status(200).json({ok:true,message:"Token balance updated.",previousBalance:Number(before?.balance)||0,balance:Number(result.balance)||0,delta});
  }
  if(action==="cost"){
   const feature=String(input.feature||"");const cost=Number(input.cost);
   if(!/^[a-z0-9-]{2,80}$/.test(feature)||!Number.isSafeInteger(cost)||cost<1||cost>100000)return res.status(400).json({ok:false,error:"Enter a valid feature and a token cost of at least 1."});
   const result=await engine.setFeatureCost(feature,cost);
   return res.status(200).json({ok:true,message:"Feature token cost saved.",feature:result.feature,cost:result.cost});
  }
  if(action==="link-team-member"){
   const ownerId=String(input.ownerId||"");const memberId=String(input.memberId||"");
   if(!/^user_[A-Za-z0-9_-]+$/.test(ownerId)||!/^user_[A-Za-z0-9_-]+$/.test(memberId))return res.status(400).json({ok:false,error:"Choose valid owner and member accounts."});
   const result=await engine.supabaseRpc("pe_admin_link_team_member",{p_owner_id:ownerId,p_member_id:memberId});
   return res.status(200).json({ok:true,message:"Team membership linked.",linked:result.linked});
  }
  if(action==="allocate"){
   const ownerId=String(input.ownerId||"");const memberId=String(input.memberId||"");const amount=Number(input.amount);
   if(!/^user_[A-Za-z0-9_-]+$/.test(ownerId)||!/^user_[A-Za-z0-9_-]+$/.test(memberId)||!Number.isSafeInteger(amount)||amount<1)return res.status(400).json({ok:false,error:"Choose valid team accounts and a positive token amount."});
   const [owner,member]=await Promise.all([
    engine.clerk("/users/"+encodeURIComponent(ownerId)),
    engine.clerk("/users/"+encodeURIComponent(memberId))
   ]);
   await Promise.all([
    engine.ensureTokenAccount(ownerId,owner.private_metadata||{},owner.created_at),
    engine.ensureTokenAccount(memberId,member.private_metadata||{},member.created_at)
   ]);
   const allocationId=crypto.randomBytes(18).toString("hex");
   const result=await engine.allocateTeamTokens(ownerId,memberId,amount,allocationId);
   return res.status(200).json({ok:true,message:"Tokens allocated to the team member.",ownerBalance:result.ownerBalance,memberBalance:result.memberBalance});
  }
  return res.status(400).json({ok:false,error:"Unsupported token management action."});
 }catch(error){return replyError(res,error);}
};
