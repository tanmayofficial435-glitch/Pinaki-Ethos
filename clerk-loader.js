(function () {
  const scriptPromises = new Map();
  let configPromise;
  let clerkPromise;

  function loadScript(src, publishableKey) {
    if (scriptPromises.has(src)) return scriptPromises.get(src);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.crossOrigin = "anonymous";
      if (publishableKey) script.setAttribute("data-clerk-publishable-key", publishableKey);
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

  function clerkDomainFromKey(key) {
    if (!/^pk_(live|test)_/.test(key)) throw new Error("The secure sign-in configuration is invalid.");
    const encoded = key.split("_").slice(2).join("_");
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    let domain;
    try {
      domain = atob(padded).replace(/\$$/, "");
    } catch {
      throw new Error("The secure sign-in configuration is invalid.");
    }
    if (!/^[a-z0-9.-]+$/i.test(domain) || !domain.includes("clerk")) {
      throw new Error("The secure sign-in domain is invalid.");
    }
    return domain;
  }

  async function load(options) {
    const wantsUi = !!(options && options.ui);
    if (!clerkPromise) {
      clerkPromise = (async () => {
        const config = await getConfig();
        const domain = clerkDomainFromKey(config.publishableKey);
        const base = "https://" + domain + "/npm/@clerk/";
        if (wantsUi) await loadScript(base + "ui@1/dist/ui.browser.js");
        await loadScript(base + "clerk-js@6/dist/clerk.browser.js", config.publishableKey);
        if (!window.Clerk) throw new Error("Secure sign-in could not initialize. Please refresh and try again.");
        await window.Clerk.load();
        return window.Clerk;
      })().catch(error => {
        clerkPromise = null;
        throw error;
      });
    } else if (wantsUi && !window.__internal_ClerkUICtor) {
      const config = await getConfig();
      const domain = clerkDomainFromKey(config.publishableKey);
      await loadScript("https://" + domain + "/npm/@clerk/ui@1/dist/ui.browser.js");
    }
    return clerkPromise;
  }

  window.PinakiClerk = { load };
})();