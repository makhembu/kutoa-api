/**
 * Kutoa API Utils
 */

export const generateId = () => crypto.randomUUID();

export const createResponse = (data, meta = {}, status = 200, headers = {}) => {
  return new Response(JSON.stringify({
    data,
    meta: {
      timestamp: new Date().toISOString(),
      version: "1.0",
      request_id: crypto.randomUUID(),
      ...meta
    }
  }), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers
    }
  });
};

export const createErrorResponse = (code, message, field = null, status = 400) => {
  return new Response(JSON.stringify({
    error: { code, message, field }
  }), {
    status,
    headers: { "Content-Type": "application/json" }
  });
};

export const validateApiKey = (request, env) => {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.substring(7);
  // In a real app, you'd check this against KV or a secret
  return token === env.API_KEY;
};

export const signWebhook = async (payload, secret) => {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(JSON.stringify(payload))
  );
  const hashArray = Array.from(new Uint8Array(signature));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
  return `sha256=${hashHex}`;
};

export const getRateLimitHeaders = (remaining) => {
  return {
    "X-RateLimit-Limit": "1000",
    "X-RateLimit-Remaining": remaining.toString(),
    "X-RateLimit-Reset": (Math.floor(Date.now() / 1000) + 60).toString()
  };
};
