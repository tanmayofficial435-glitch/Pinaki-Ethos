(function(){
  if(window.__pinakiSharedUiInstalled)return;
  window.__pinakiSharedUiInstalled=true;
  const theme=document.createElement("link");
  theme.rel="stylesheet";
  theme.href="/luxury-theme.css";
  theme.dataset.pinakiLuxuryTheme="1";
  document.head.appendChild(theme);

  const logoCss=document.createElement("style");
  logoCss.textContent=".pe-brand-logo{width:34px;height:34px;flex:0 0 34px;display:inline-block;object-fit:contain;vertical-align:middle;border-radius:5px}.pe-brand-logo.pe-large{width:40px;height:40px;flex-basis:40px}.pe-logo-slot{display:inline-flex!important;align-items:center!important;justify-content:center!important;overflow:hidden}";
  document.head.appendChild(logoCss);

  document.documentElement.style.colorScheme="light";
  try{localStorage.setItem("prismTheme","light");localStorage.setItem("theme","light");}catch(e){}

  function addLogo(slot,large){
    if(!slot||slot.dataset.peLogoReady==="1")return;
    slot.dataset.peLogoReady="1";
    slot.classList.add("pe-logo-slot");
    const img=document.createElement("img");
    img.src="/pinaki-logo.svg";img.alt="Pinaki Ethos";
    img.className="pe-brand-logo"+(large?" pe-large":"");
    slot.replaceChildren(img);
  }
  function enforcePermanentLight(){
    document.documentElement.style.colorScheme="light";
    if(document.body){document.body.classList.add("light-theme");document.body.classList.remove("dark-theme","dark");}
    document.querySelectorAll("#themeToggle,#themeButton,#themeBtn,.theme,.theme-btn,.theme-toggle,[data-theme-toggle]").forEach(el=>el.remove());
    document.querySelectorAll(".mark,.logo-orb,.assistant-orb,.ai-orb,.brand-mark,.brand-icon,.logo-icon").forEach(el=>addLogo(el,el.classList.contains("logo-orb")));
    document.querySelectorAll("header .brand,header .logo,nav .brand,nav .logo,.top .brand").forEach(el=>{
      if(el.querySelector(".pe-brand-logo"))return;
      const existing=el.querySelector(".mark,.logo-orb,.brand-mark,.brand-icon,.logo-icon");
      if(existing){addLogo(existing,true);return;}
      const img=document.createElement("img");img.src="/pinaki-logo.svg";img.alt="";img.className="pe-brand-logo pe-large";el.insertBefore(img,el.firstChild);
    });
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",enforcePermanentLight,{once:true});
  else enforcePermanentLight();
})();