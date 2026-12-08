/**
 * Deterministic "do not call us again" detection over a call transcript.
 *
 * The agent has a mark_do_not_call tool and is told to use it. This is the
 * backstop for the call where it does not: every finished call's transcript is
 * scanned, and a match puts the number on the do-not-call list regardless of
 * what the model decided. It errs toward blocking. Losing a prospect to a false
 * match costs one call; calling back someone who said stop costs the
 * reputation of the whole test in a town the size of Ajijic.
 *
 * Only the callee's lines are scanned. The agent saying "no volveremos a
 * llamar" while confirming a request must not, by that alone, be the trigger.
 */

const PATTERNS = [
  // Spanish
  /\bno\s+(?:(?:me|nos|le|les)\s+)?vuelva[ns]?\s+a\s+(?:llamar|marcar|hablar|molestar|buscar)/i,
  /\bno\s+(?:(?:me|nos)\s+)?(?:llame[ns]?|marque[ns]?|hable[ns]?)\s+(?:m[aá]s|nunca|otra\s+vez|de\s+nuevo|jam[aá]s)/i,
  /\bya\s+no\s+(?:(?:me|nos)\s+)?(?:llame[ns]?|marque[ns]?|hable[ns]?|est[eé]n?\s+(?:llamando|marcando))/i,
  /\bdeje[ns]?\s+de\s+(?:llamar|marcar|hablar|molestar)/i,
  /\b(?:quite[ns]?|borre[ns]?|elimine[ns]?|saque[ns]?|d[eé][ns]?\s+de\s+baja)\s+(?:(?:me|nos)\s+)?(?:de\s+(?:su|la|esa)\s+(?:lista|base)|(?:mi|este|nuestro|el|ese)\s+(?:n[uú]mero|tel[eé]fono))/i,
  /\b(?:qu[ií]te(?:n)?(?:me|nos)|b[oó]rre(?:n)?(?:me|nos)|d[eé](?:n)?(?:me|nos)\s+de\s+baja)\b/i,
  /\bno\s+quiero\s+(?:que\s+(?:me|nos)\s+(?:llamen|marquen|vuelvan\s+a)|(?:m[aá]s|recibir)\s+llamadas)/i,
  /\bno\s+queremos\s+(?:que\s+nos\s+(?:llamen|marquen|vuelvan\s+a)|(?:m[aá]s|recibir)\s+llamadas)/i,
  /\bno\s+(?:(?:me|nos)\s+)?molesten\b/i,
  // English
  /\b(?:do\s+not|don'?t|never)\s+(?:ever\s+)?call\s+(?:(?:me|us|here|this\s+number)\s+)?(?:again|back\s+again|anymore|any\s+more|ever)/i,
  /\b(?:do\s+not|don'?t)\s+call\s+(?:me|us|here|this\s+number)\b(?!\s+(?:back\s+)?(?:today|now|right\s+now|this\s+(?:morning|afternoon|week)|until|before|after|at|on|tomorrow|later))/i,
  /\bnever\s+call\b/i,
  /\bstop\s+calling\b/i,
  /\b(?:take|remove|delete)\s+(?:me|us|my\s+number|our\s+number|this\s+number)\s+(?:off|from)\b/i,
  /\bremove\s+(?:me|us|my\s+number|our\s+number|this\s+number)\b/i,
  /\b(?:do[\s-]not[\s-]call|no[\s-]call)\s+list\b/i,
  /\blose\s+(?:this|my|our)\s+number\b/i,
];

/**
 * Pull the callee's side out of a Vapi transcript ("AI: …" / "User: …" lines).
 * A transcript with no role prefixes is treated as entirely the callee's, which
 * is the safe direction.
 */
function calleeText(transcript) {
  const text = String(transcript || "");
  const lines = text.split(/\r?\n/);
  if (!lines.some((l) => /^\s*(AI|Assistant|Bot|User|Customer)\s*:/i.test(l)))
    return text;

  let role = null;
  const kept = [];
  for (const line of lines) {
    const m = line.match(/^\s*(AI|Assistant|Bot|User|Customer)\s*:\s*(.*)$/i);
    if (m) {
      role = /^(user|customer)$/i.test(m[1]) ? "callee" : "agent";
      if (role === "callee") kept.push(m[2]);
    } else if (role === "callee") {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

/** @returns {{requested: boolean, match: string|null}} */
function detectDoNotCall(transcript) {
  const text = calleeText(transcript);
  for (const pattern of PATTERNS) {
    const m = text.match(pattern);
    if (m) return { requested: true, match: m[0] };
  }
  return { requested: false, match: null };
}

module.exports = { detectDoNotCall, calleeText, PATTERNS };
