(function(){
 const css=document.createElement("link");
 css.rel="stylesheet";css.href="/luxury-theme.css";css.dataset.pinakiReferenceUi="1";
 document.head.appendChild(css);
 function enforce(){
  document.documentElement.style.colorScheme="light";
  if(document.body){document.body.classList.add("light-theme");document.body.classList.remove("dark-theme","dark");}
  try{localStorage.setItem("prismTheme","light");localStorage.setItem("theme","light");}catch(_){}
  document.querySelectorAll("#themeToggle,#themeButton,#themeBtn,.theme-btn,.theme-toggle,button.theme,[data-theme-toggle],button[onclick*='toggleTheme'],button[onclick*='Theme']").forEach(el=>el.remove());
  document.querySelectorAll("button,a").forEach(el=>{
   const label=(el.getAttribute("aria-label")||el.textContent||"").trim();
   if(/^(light|dark)(\\s+mode)?$|^(🌙|☀️)$|^(switch to )?(light|dark) theme$/i.test(label))el.remove();
  });
 }
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",enforce,{once:true});else enforce();
 const observer=new MutationObserver(enforce);observer.observe(document.documentElement,{childList:true,subtree:true});
 const ribbonText="Founder: Tanmay Satpute  ✦  Co-founder: Prajwal Ghosh  ✦  An initiative by Pinaki";
 function addRibbon(){
  if(!document.body||document.querySelector(".creator-ribbon,.founder-ribbon,.top-ribbon,.announcement-bar"))return;
  if(!document.querySelector("nav,.navbar,.topbar,header"))return;
  const bar=document.createElement("div");bar.className="creator-ribbon";bar.textContent=ribbonText;
  const nav=document.querySelector("nav,.navbar,.topbar,header");
  nav.parentNode.insertBefore(bar,nav);
 }
 function brandLogos(){
  const src="/favicon.svg";
  document.querySelectorAll(".mark,.logo-orb,.assistant-orb,.ai-orb,.brand-mark,.brand-icon,.logo-icon").forEach(slot=>{
   if(slot.dataset.peLogoReady==="1")return;slot.dataset.peLogoReady="1";
   const img=document.createElement("img");img.src=src;img.alt="";img.width=34;img.height=34;
   img.style.cssText="width:34px;height:34px;object-fit:contain;border-radius:8px";
   slot.replaceChildren(img);
  });
 }
 function ready(){enforce();addRibbon();brandLogos();}
 if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",ready,{once:true});else ready();
})();