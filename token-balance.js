(function(){
  if(document.getElementById("pe-token-balance")) return;
  const style=document.createElement("style");
  style.textContent="#pe-token-balance{position:fixed;right:22px;bottom:20px;z-index:99999;display:none;align-items:center;gap:9px;padding:11px 15px;border:1px solid rgba(180,151,94,.42);border-radius:4px;background:rgba(24,23,19,.96);color:#f4e8cb;text-decoration:none;font:700 12px/1.2 Inter,system-ui,sans-serif;letter-spacing:.03em;box-shadow:0 10px 30px rgba(0,0,0,.22);backdrop-filter:blur(12px)}#pe-token-balance strong{font-size:14px;color:#e2c88e}#pe-token-balance small{font-size:9px;color:#b9ae97;letter-spacing:.12em;text-transform:uppercase}@media(max-width:600px){#pe-token-balance{right:12px;bottom:12px;padding:9px 11px}}";
  document.head.appendChild(style);
  const link=document.createElement("a");
  link.id="pe-token-balance";link.href="/token-account.html";link.setAttribute("aria-label","View your Pinaki Ethos token balance");
  link.innerHTML='<span>✦</span><span><strong id="pe-token-number">—</strong><br><small>Available tokens</small></span>';
  document.body.appendChild(link);
  function getToken(){return localStorage.getItem("prismAuthToken")||localStorage.getItem("prismToken")||localStorage.getItem("token")||""}
  async function refresh(){
    const token=getToken();
    if(!token){link.style.display="none";return}
    try{
      const response=await fetch("/api/token-account",{headers:{Authorization:"Bearer "+token},cache:"no-store",credentials:"same-origin"});
      const data=await response.json();
      if(!response.ok||!data.ok)throw new Error(data.error||"Unavailable");
      document.getElementById("pe-token-number").textContent=Number(data.balance||0).toLocaleString("en-IN");
      link.style.display="inline-flex";
      link.title="Your current Pinaki Ethos token balance";
    }catch(error){
      link.style.display="inline-flex";
      document.getElementById("pe-token-number").textContent="View";
      link.title="Open your token account";
    }
  }
  refresh();
  window.addEventListener("focus",refresh);
  document.addEventListener("visibilitychange",function(){if(!document.hidden)refresh()});
  setInterval(refresh,60000);
})();