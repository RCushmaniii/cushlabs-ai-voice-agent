/**
 * The handful of Vapi API calls outbound calling needs. Reads the private key
 * from the environment at call time and never logs it.
 */

const BASE = "https://api.vapi.ai";

function key() {
  const k = process.env.VAPI_API_PRIVATE_KEY;
  if (!k) throw new Error("VAPI_API_PRIVATE_KEY is not set");
  return k;
}

async function request(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key()}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  if (!res.ok) {
    const message = Array.isArray(data?.message)
      ? data.message.join("; ")
      : data?.message || data?.raw || "";
    const err = new Error(`Vapi ${method} ${path} → ${res.status}: ${message}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

module.exports = {
  createCall: (body) => request("POST", "/call", body),
  listCalls: (limit) => request("GET", `/call?limit=${limit}`),
  getCall: (id) => request("GET", `/call/${id}`),
  getAssistant: (id) => request("GET", `/assistant/${id}`),
  listAssistants: () => request("GET", "/assistant?limit=100"),
  createAssistant: (body) => request("POST", "/assistant", body),
  updateAssistant: (id, body) => request("PATCH", `/assistant/${id}`, body),
  getPhoneNumber: (id) => request("GET", `/phone-number/${id}`),
};
