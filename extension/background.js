/* Service worker: default settings + catalog fetching with host permissions. */
const api = globalThis.browser ?? globalThis.chrome;

api.runtime.onInstalled.addListener(() => {
  api.storage.local.get({ achloc_settings: null }).then((stored) => {
    if (!stored.achloc_settings) {
      return api.storage.local.set({
        achloc_settings: {
          enabled: true,
          language: "russian",
          catalogUrl:
            "https://achlocalizer.github.io/achlocalizer-catalog/v1/index.json",
          cacheTtlMinutes: 360,
        },
      });
    }
    return undefined;
  });
});

api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "achloc:fetchText") return undefined;
  const url = String(message.url || "");
  if (!/^https?:\/\//i.test(url)) {
    sendResponse({ ok: false, error: "Разрешены только http(s)-адреса" });
    return undefined;
  }
  fetch(url, { cache: "no-store", credentials: "omit", redirect: "follow" })
    .then(async (response) => {
      if (!response.ok) throw new Error("HTTP " + response.status);
      const text = await response.text();
      sendResponse({ ok: true, text });
    })
    .catch((error) => {
      sendResponse({ ok: false, error: String(error && error.message ? error.message : error) });
    });
  return true; // keep the message channel open for the async response
});
