/**
 * Counts the steps a visitor takes: sample played, call started, call booked.
 *
 * It sends the step's name, the page, the language, one word about the outcome
 * and a random number that lasts until the tab closes. Never anything the
 * visitor said or typed. Nothing here may break or slow a page, so every
 * failure is ignored, and pages load this file in a way that survives a blocker.
 */

function visitId() {
  try {
    let id = sessionStorage.getItem("cushlabs-visit");
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem("cushlabs-visit", id);
    }
    return id;
  } catch {
    return null; // storage can be blocked
  }
}

/** The names and outcomes are listed in routes/events.js. Others are refused. */
export function track(event, outcome) {
  try {
    fetch("/api/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true, // still sent when the visitor leaves the page
      body: JSON.stringify({
        event,
        outcome,
        page: location.pathname
          .replace(/(\.html|\/)$/, "")
          .replace(/^\/demo\/.*/, "/demo"),
        lang: document.documentElement.lang,
        visit: visitId(),
      }),
    }).catch(() => {});
  } catch {
    // Counting is never worth an error.
  }
}
