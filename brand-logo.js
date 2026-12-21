(function(){
  if(window.__pinakiSharedUiInstalled)return;
  window.__pinakiSharedUiInstalled=true;
  const link=document.createElement("link");
  link.rel="stylesheet";
  link.href="/luxury-theme.css";
  link.dataset.pinakiSharedUi="1";
  document.head.appendChild(link);
  document.documentElement.style.colorScheme="light";
  try{
    localStorage.setItem("prismTheme","light");
    localStorage.setItem("theme","light");
  }catch(e){}
  function enforcePermanentLight(){
    document.documentElement.style.colorScheme="light";
    if(document.body){
      document.body.classList.add("light-theme");
      document.body.classList.remove("dark-theme","dark");
    }
    document.querySelectorAll("#themeToggle,#themeButton,#themeBtn,.theme,.theme-btn,.theme-toggle,[data-theme-toggle]").forEach(el=>el.remove());
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",enforcePermanentLight,{once:true});
  else enforcePermanentLight();
})();