/**
 * A box for typing an email address during a web call, because speech gets
 * unusual addresses wrong. It is hidden until a call starts.
 */

const TEXT = {
  en: {
    label: "Type your email instead of spelling it",
    send: "Send",
    sent: "Sent to the assistant.",
    invalid: "That address looks incomplete.",
  },
  es: {
    label: "Escribe tu correo en lugar de deletrearlo",
    send: "Enviar",
    sent: "Enviado al asistente.",
    invalid: "Parece que el correo está incompleto.",
  },
};

const STYLE = `
.email-box { max-width: 380px; margin: 16px auto 28px; text-align: center; }
.email-box[hidden] { display: none; }
.email-box label { display: block; margin-bottom: 8px; font-size: 0.9rem; color: var(--text-main, #fafafa); opacity: 0.8; }
.email-box div { display: flex; gap: 8px; }
.email-box input { flex: 1; min-width: 0; padding: 10px 12px; font: inherit; color: inherit; background: transparent; border: 1px solid rgba(128, 128, 128, 0.5); border-radius: 8px; }
.email-box button { padding: 10px 16px; font: inherit; font-weight: 600; cursor: pointer; color: inherit; background: transparent; border: 1px solid rgba(128, 128, 128, 0.5); border-radius: 8px; }
.email-box p { min-height: 1.2em; margin: 6px 0 0; font-size: 0.85rem; opacity: 0.8; }
`;

export function attachEmailBox(vapi) {
  const anchor = document.getElementById("statusText");
  if (!anchor) return;

  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.append(style);

  const form = document.createElement("form");
  form.className = "email-box";
  form.hidden = true;
  form.noValidate = true;
  form.innerHTML = `
    <label for="callEmail"></label>
    <div><input id="callEmail" type="email" autocomplete="email" maxlength="254" /><button type="submit"></button></div>
    <p role="status"></p>`;
  form.style.fontFamily = getComputedStyle(anchor).fontFamily;
  anchor.after(form);

  const [label, input, button, note] = ["label", "input", "button", "p"].map(
    (s) => form.querySelector(s),
  );
  let text = TEXT.en;

  const hide = () => {
    form.hidden = true;
    form.reset();
  };
  vapi.on("call-start", () => {
    let lang = "en";
    try {
      lang = localStorage.getItem("cushlabs-lang") === "es" ? "es" : "en";
    } catch {
      // Storage can be blocked; English is the page's default.
    }
    text = TEXT[lang];
    label.textContent = text.label;
    button.textContent = text.send;
    note.textContent = "";
    form.hidden = false;
  });
  vapi.on("call-end", hide);
  vapi.on("error", hide);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const email = input.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      note.textContent = text.invalid;
      return;
    }
    vapi.send({
      type: "add-message",
      message: { role: "system", content: `TYPED EMAIL: ${email}` },
      triggerResponseEnabled: true,
    });
    note.textContent = text.sent;
  });
}
