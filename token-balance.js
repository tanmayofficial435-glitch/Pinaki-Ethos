(function(){
  if(document.getElementById("pe-token-balance")) return;

  const PUBLISHABLE_KEY = "pk_live_Y2xlcmsucGluYWtpLWV0aG9zLnZlcmNlbC5hcHAk";
  const PROXY_URL = "https://pinaki-ethos.vercel.app/__clerk";
  const CLERK_SCRIPT_URL = PROXY_URL + "/npm/@clerk/clerk-js@6/dist/clerk.browser.js";

  const style=document.createElement("style");
  style.textContent="#pe-token-balance{position:fixed;right:22px;bottom:20px;z-index:99999;display:none;align-items:center;gap:9px;padding:11px 15px;border:1px solid rgba(180,151,94,.42);border-radius:4px;background:rgba(24,23,19,.96);color:#f4e8cb;text-decoration:none;font:700 12px/1.2 Inter,system-ui,sans-serif;letter-spacing:.03em;box-shadow:0 10px 30px rgba(0,0,0,.22);backdrop-filter:blur(12px)}#pe-token-balance strong{font-size:14px;color:#e2c88e}#pe-token-balance small{font-size:9px;color:#b9ae97;letter-spacing:.12em;text-transform:uppercase}@media(max-width:600px){#pe-token-balance{right:12px;bottom:12px;padding:9px 11px}}";
  document.head.appendChild(style);

  const link=document.createElement("a");
  link.id="pe-token-balance";
  link.href="/token-account.html";
  link.setAttribute("aria-label","View your Pinaki Ethos token balance");
  link.innerHTML='<span>✦</span><span><strong id="pe-token-number">—</strong><br><small>Available tokens</small></span>';
  document.body.appendChild(link);

  let clerkPromise;
  async function getClerk(){
    if(window.Clerk) return window.Clerk;
    if(!clerkPromise){
      clerkPromise=new Promise((resolve,reject)=>{
        const oldScript=document.querySelector('script[data-clerk-publishable-key]');
        if(oldScript) oldScript.remove();

        const script=document.createElement("script");
        script.defer=true;
        script.crossOrigin="anonymous";
        script.setAttribute("data-clerk-publishable-key",PUBLISHABLE_KEY);
        script.setAttribute("data-clerk-proxy-url",PROXY_URL);
        script.src=CLERK_SCRIPT_URL;

        const timeout=setTimeout(()=>reject(new Error("Secure sign-in took too long to load.")),15000);
        script.onload=()=>{clearTimeout(timeout);window.Clerk?resolve(window.Clerk):reject(new Error("Secure sign-in could not initialise."));};
        script.onerror=()=>{clearTimeout(timeout);reject(new Error("Secure sign-in could not load."));};
        document.head.appendChild(script);
      });
    }
    return clerkPromise;
  }

  async function getFreshToken(redirectToLogin){
    const clerk=await getClerk();
    await clerk.load();
    if(!clerk.session){
      if(redirectToLogin){
        const next=encodeURIComponent(location.pathname+location.search);
        location.assign("/login.html?redirect_url="+next);
      }
      return "";
    }
    const token=await clerk.session.getToken();
    if(token){
      localStorage.setItem("prismAuthToken",token);
      localStorage.setItem("prismToken",token);
      localStorage.setItem("token",token);
    }
    return token||"";
  }

  window.PinakiAuth=window.PinakiAuth||{};
  window.PinakiAuth.getToken=()=>getFreshToken(true);

  let refreshing=false;
  async function refresh(){
    if(refreshing) return;
    refreshing=true;
    try{
      const token=await getFreshToken(false);
      if(!token){link.style.display="none";return;}
      const response=await fetch("/api/token-account",{
        headers:{Authorization:"Bearer "+token},
        cache:"no-store",
        credentials:"same-origin"
      });
      const data=await response.json();
      if(response.status===401){link.style.display="none";return;}
      if(!response.ok||!data.ok) throw new Error(data.error||"Unavailable");
      document.getElementById("pe-token-number").textContent=data.isUnlimited
        ?"Unlimited":Number(data.balance||0).toLocaleString("en-IN");
      link.style.display="inline-flex";
      link.title="Your current Pinaki Ethos token balance";
    }catch(error){
      link.style.display="none";
      console.warn("Pinaki token balance is temporarily unavailable:",error.message);
    }finally{
      refreshing=false;
    }
  }

  refresh();
  window.addEventListener("focus",refresh);
  document.addEventListener("visibilitychange",function(){if(!document.hidden)refresh();});
  setInterval(refresh,60000);
})();
