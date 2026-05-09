import { 
  createResponse, 
  createErrorResponse, 
  validateApiKey, 
  generateId,
  getRateLimitHeaders,
  signWebhook 
} from './utils.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // 1. Health check (unauthenticated)
    if (pathname === "/v1/health") {
      return createResponse({ status: "healthy", version: "1.0" });
    }

    // 2. Authentication
    if (!validateApiKey(request, env)) {
      return createErrorResponse("UNAUTHORIZED", "Invalid or missing API key", null, 401);
    }

    // 3. Rate Limiting (Simulated)
    const rateLimitRemaining = 999; 
    const commonHeaders = getRateLimitHeaders(rateLimitRemaining);

    // 4. Idempotency (for POST)
    const idempotencyKey = request.headers.get("Idempotency-Key");
    if (request.method === "POST" && idempotencyKey) {
      const cached = await env.KUTOA_KV.get(`idempotency:${idempotencyKey}`);
      if (cached) {
        return new Response(cached, { headers: { ...commonHeaders, "Content-Type": "application/json" } });
      }
    }

    // 5. Routing
    try {
      // POST /v1/members
      if (pathname === "/v1/members" && request.method === "POST") {
        const body = await request.json();
        if (!body.name || !body.phone) {
          return createErrorResponse("VALIDATION_ERROR", "Name and phone are required", "name/phone", 400);
        }
        const id = generateId();
        const member = { id, ...body, created_at: new Date().toISOString(), status: "active" };
        await env.KUTOA_KV.put(`member:${id}`, JSON.stringify(member));
        
        const res = createResponse(member, {}, 201, commonHeaders);
        if (idempotencyKey) {
          await env.KUTOA_KV.put(`idempotency:${idempotencyKey}`, await res.clone().text(), { expirationTtl: 86400 });
        }
        return res;
      }

      // GET /v1/members/:id
      if (pathname.startsWith("/v1/members/") && request.method === "GET") {
        const id = pathname.split("/").pop();
        if (id === "eligibility") return handleEligibility(request, env, commonHeaders); // handle /members/eligibility if it exists differently

        const member = await env.KUTOA_KV.get(`member:${id}`);
        if (!member) return createErrorResponse("NOT_FOUND", "Member not found", "id", 404);
        
        return createResponse(JSON.parse(member), {}, 200, commonHeaders);
      }

      // POST /v1/contributions
      if (pathname === "/v1/contributions" && request.method === "POST") {
        const body = await request.json();
        const { member_id, amount, date } = body;
        if (!member_id || !amount) return createErrorResponse("VALIDATION_ERROR", "member_id and amount required", "body", 400);
        
        const id = generateId();
        const contribution = { id, ...body, timestamp: new Date().toISOString() };
        await env.KUTOA_KV.put(`contribution:${id}`, JSON.stringify(contribution));
        
        // Update member balance/history (simplified)
        const memberData = await env.KUTOA_KV.get(`member:${member_id}`);
        if (memberData) {
          const member = JSON.parse(memberData);
          member.last_payment = contribution.timestamp;
          await env.KUTOA_KV.put(`member:${member_id}`, JSON.stringify(member));
        }

        // Trigger Webhook Logic (Async)
        ctx.waitUntil(triggerWebhook(env, "contribution.received", contribution));

        return createResponse(contribution, {}, 201, commonHeaders);
      }

      // GET /v1/members/:id/eligibility
      if (pathname.includes("/eligibility") && request.method === "GET") {
        const id = pathname.split("/")[3];
        const memberData = await env.KUTOA_KV.get(`member:${id}`);
        if (!memberData) return createErrorResponse("NOT_FOUND", "Member not found", "id", 404);
        
        const member = JSON.parse(memberData);
        // Logic: Eligible if last payment was within 3 months
        const lastPayment = new Date(member.last_payment || 0);
        const threeMonthsAgo = new Date();
        threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
        
        const isEligible = lastPayment > threeMonthsAgo;
        return createResponse({ 
          member_id: id, 
          eligible: isEligible, 
          reason: isEligible ? "Recent payment recorded" : "No payment in last 3 months" 
        }, {}, 200, commonHeaders);
      }

      // Webhook Registration
      if (pathname === "/v1/webhooks" && request.method === "POST") {
        const { url, event } = await request.json();
        const id = generateId();
        const webhook = { id, url, event, secret: generateId() };
        await env.KUTOA_KV.put(`webhook:${id}`, JSON.stringify(webhook));
        return createResponse(webhook, {}, 201, commonHeaders);
      }

      return createErrorResponse("NOT_FOUND", "Endpoint not found", null, 404);

    } catch (err) {
      console.error(err);
      return createErrorResponse("INTERNAL_SERVER_ERROR", "An unexpected error occurred", null, 500);
    }
  }
};

async function triggerWebhook(env, event, payload) {
  const webhooks = await env.KUTOA_KV.list({ prefix: "webhook:" });
  for (const key of webhooks.keys) {
    const webhook = JSON.parse(await env.KUTOA_KV.get(key.name));
    if (webhook.event === event || webhook.event === "*") {
      const signature = await signWebhook(payload, webhook.secret);
      try {
        await fetch(webhook.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Webhook-Signature": signature
          },
          body: JSON.stringify(payload)
        });
      } catch (e) {
        console.error(`Webhook failed for ${webhook.url}`);
      }
    }
  }
}
