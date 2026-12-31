(function () {
  const scriptPromises = new Map();
  let configPromise;
  let clerkPromise;

  function proxyBase() {
    return window.location.origin + "/__clerk";
  }

  function loadScript(src, publishableKey, proxyUrl) {
    if (scriptPromises.has(src)) return scriptPromises.get(src);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.crossOrigin = "anonymous";
      if (publishableKey) script.setAttribute("data-clerk-publishable-key", publishableKey);
      if (proxyUrl) script.setAttribute("data-clerk-proxy-url", proxyUrl);
      script.onload = resolve;
      script.onerror = () => reject(new Error("Secure sign-in could not load. Please refresh and try again."));
      document.head.appendChild(script);
    });
    scriptPromises.set(src, promise);
    return promise;
  }

  async function getConfig() {
    if (!configPromise) {
      configPromise = fetch("/api/clerk-config", { cache: "no-store", credentials: "same-origin" })
        .then(async response => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok || !data.publishableKey) {
            throw new Error(data.error || "Secure sign-in is not configured for this deployment.");
          }
          return data;
        });
    }
    return configPromise;
  }

  async function load(options) {
    const wantsUi = !!(options && options.ui);
    if (!clerkPromise) {
      clerkPromise = (async () => {
        const config = await getConfig();
        const proxyUrl = proxyBase();
        const base = proxyUrl + "/npm/@clerk/";
        if (wantsUi) await loadScript(base + "ui@1/dist/ui.browser.js", null, proxyUrl);
        await loadScript(base + "clerk-js@6/dist/clerk.browser.js", config.publishableKey, proxyUrl);
        if (!window.Clerk) throw new Error("Secure sign-in could not initialize. Please refresh and try again.");
        await window.Clerk.load();
        return window.Clerk;
      })().catch(error => {
        clerkPromise = null;
        throw error;
      });
    } else if (wantsUi && !window.__internal_ClerkUICtor) {
      const proxyUrl = proxyBase();
      await loadScript(proxyUrl + "/npm/@clerk/ui@1/dist/ui.browser.js", null, proxyUrl);
    }
    return clerkPromise;
  }

  window.PinakiClerk = { load };
})();
