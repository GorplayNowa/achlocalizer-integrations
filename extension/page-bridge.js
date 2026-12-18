/* Runs in the page's MAIN world (manifest content_scripts world: "MAIN").
 * Steam Community now deletes #valve-ssr-data during hydration and exposes
 * the payload as window.SSR.  This bridge forwards it to the isolated content
 * script via DOM events (the detail is a JSON string, so it crosses worlds).
 */
(function () {
  "use strict";

  const startedAt = Date.now();

  function readPayload() {
    try {
      const ssr = window.SSR;
      if (ssr && ssr.renderContext) {
        // Prefer waiting until React hydration is finished so replacing text
        // nodes does not race with hydration; fall back after 1.5 s anyway.
        if (ssr.hydrated !== true && Date.now() - startedAt < 1500) return null;
        return { renderContext: ssr.renderContext, loaderData: ssr.loaderData };
      }
      const el = document.getElementById("valve-ssr-data");
      if (el && el.textContent) return JSON.parse(el.textContent);
    } catch (err) {
      /* ignore and retry */
    }
    return null;
  }

  function publish() {
    const payload = readPayload();
    if (!payload) return false;
    try {
      document.dispatchEvent(
        new CustomEvent("achloc:ssr-data", { detail: JSON.stringify(payload) })
      );
      return true;
    } catch (err) {
      return false;
    }
  }

  document.addEventListener("achloc:request-ssr", publish);
  if (!publish()) {
    let attempts = 0;
    const timer = setInterval(() => {
      if (publish() || ++attempts >= 50) clearInterval(timer);
    }, 100);
  }
})();
