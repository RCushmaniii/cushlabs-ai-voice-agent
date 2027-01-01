/**
 * Shows /consultation in English or Spanish, with roofing wording for visitors
 * who came from the roofing page. The texts live in the page itself, next to
 * each other: the element's own English, then data-es, data-roofing and
 * data-roofing-es. Booking messages are in booking.js, which listens for the
 * "cushlabs:language" event.
 */
const root = document.documentElement;
const button = document.getElementById("langSwitch");
const roofing = new URLSearchParams(location.search).get("from") === "roofing";

const TITLE = {
  en: document.title,
  es: "Agenda una llamada gratis con Robert | CushLabs",
};

const tidy = (text) => text.replace(/\s+/g, " ").trim();
const texts = [...document.querySelectorAll("[data-es], [data-roofing]")].map(
  (el) => {
    const { es, roofing: trade, roofingEs } = el.dataset;
    const en = (roofing && trade) || tidy(el.textContent);
    return { el, en, es: (roofing && roofingEs) || es || en };
  },
);
const labels = [...document.querySelectorAll("[data-es-label]")].map((el) => ({
  el,
  en: el.getAttribute("aria-label"),
  es: el.dataset.esLabel,
}));

function show(lang) {
  root.lang = lang;
  document.title = TITLE[lang];
  for (const text of texts) text.el.textContent = text[lang];
  for (const label of labels) label.el.setAttribute("aria-label", label[lang]);
  button.textContent = lang === "es" ? "English" : "Español";
  button.lang = lang === "es" ? "en" : "es";
  document.dispatchEvent(new Event("cushlabs:language"));
}

function remembered() {
  try {
    return localStorage.getItem("cushlabs-lang");
  } catch {
    return null; // storage can be blocked
  }
}

button.addEventListener("click", () => {
  const lang = root.lang === "es" ? "en" : "es";
  try {
    localStorage.setItem("cushlabs-lang", lang);
  } catch {
    // The choice then lasts for this page only.
  }
  show(lang);
});

const stored = remembered();
const wanted = stored || (navigator.language || "").slice(0, 2);
show(wanted === "es" ? "es" : "en");
