(function(){
 const src="/favicon.svg";
 const theme=document.createElement("link");
 theme.rel="stylesheet";
 theme.href="/luxury-theme.css";
 theme.dataset.pinakiLuxuryTheme="1";
 document.head.appendChild(theme);
 const css=document.createElement("style");
 css.textContent=".pe-brand-logo{width:34px;height:34px;flex:0 0 34px;display:inline-block;object-fit:contain;vertical-align:middle;border-radius:5px}.pe-brand-logo.pe-large{width:40px;height:40px;flex-basis:40px}.pe-logo-slot{display:inline-flex!important;align-items:center!important;justify-content:center!important;overflow:hidden}";
 document.head.appendChild(css);
 function logo(slot,large){
  if(!slot||slot.dataset.peLogoReady==="1")return;
  slot.dataset.peLogoReady="1";slot.classList.add("pe-logo-slot");
  const img=document.createElement("img");img.src=src;img.alt="Pinaki Ethos";img.className="pe-brand-logo"+(large?" pe-large":"");
  slot.replaceChildren(img);
 }
 document.querySelectorAll(".mark,.logo-orb,.assistant-orb,.ai-orb,.brand-mark,.brand-icon,.logo-icon").forEach(el=>logo(el,el.classList.contains("logo-orb")));
 document.querySelectorAll("header .brand,header .logo,nav .brand,nav .logo,.top .brand").forEach(el=>{
  if(el.querySelector(".pe-brand-logo"))return;
  const existing=el.querySelector(".mark,.logo-orb,.brand-mark,.brand-icon,.logo-icon");
  if(existing){logo(existing,true);return;}
  const img=document.createElement("img");img.src=src;img.alt="";img.className="pe-brand-logo pe-large";el.insertBefore(img,el.firstChild);
 });
})();