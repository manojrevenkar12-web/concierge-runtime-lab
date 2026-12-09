// HTTP service around the runtime.
//   POST /v1/messages   a signed-in person asks something (Bearer token)
//   POST /v1/events     the HR event bus delivers an event (HMAC-signed body); 503 asks for redelivery
//   POST /v1/feedback   the person flags a reply as wrong
//   GET  /v1/approvals  actions waiting for a person
//   GET  /metrics       Prometheus text
//   GET  /healthz, /readyz

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { ConciergeRuntime } from "../runtime/agent.js";
import type { EventAgent, HrEventMessage } from "../runtime/events.js";
import type { Minutes, Reply } from "../runtime/types.js";

export interface ServiceDeps {
  runtime: ConciergeRuntime;
  events: EventAgent;
  authenticate(token: string): string | null;
  webhookSecret: string;
  now(): Minutes;
  ready(): Promise<boolean>;
}

const MessageBody = z.object({
  text: z.string().min(1).max(4000),
  agent: z.object({ id: z.string(), publisher_id: z.string() }).optional(),
});
const FeedbackBody = z.object({ message_id: z.string(), flagged: z.boolean() });
const EventBody = z.object({
  eventId: z.string(),
  workerId: z.string(),
  version: z.number().int().positive(),
  type: z.enum(["hire", "job_change", "termination"]),
  managerId: z.string().nullable(),
  profile: z.array(z.string()),
  previousProfile: z.array(z.string()),
});

const BUCKETS = [250, 500, 1000, 2000, 4000, 8000, 16000];

class Metrics {
  replies = new Map<string, number>();
  costUsd = 0;
  tokens = { input: 0, cached: 0, output: 0 };
  verifierFailures = 0;
  latency = BUCKETS.map(() => 0);
  latencyCount = 0;
  latencySum = 0;
  events = new Map<string, number>();

  observe(r: Reply): void {
    this.replies.set(r.kind, (this.replies.get(r.kind) ?? 0) + 1);
    this.costUsd += r.usage.costUsd;
    this.tokens.input += r.usage.inputTokens;
    this.tokens.cached += r.usage.cachedTokens;
    this.tokens.output += r.usage.outputTokens;
    if (r.checks.verifier === "fail") this.verifierFailures++;
    for (let i = 0; i < BUCKETS.length; i++) {
      if (r.latencyMs <= (BUCKETS[i] as number)) this.latency[i] = (this.latency[i] ?? 0) + 1;
    }
    this.latencyCount++;
    this.latencySum += r.latencyMs;
  }

  render(): string {
    const lines = ["# TYPE crl_replies_total counter"];
    for (const [k, v] of this.replies) lines.push(`crl_replies_total{kind="${k}"} ${v}`);
    lines.push(
      "# TYPE crl_model_cost_usd_total counter",
      `crl_model_cost_usd_total ${this.costUsd.toFixed(6)}`,
    );
    lines.push("# TYPE crl_model_tokens_total counter");
    for (const [k, v] of Object.entries(this.tokens)) lines.push(`crl_model_tokens_total{type="${k}"} ${v}`);
    lines.push(
      "# TYPE crl_verifier_failures_total counter",
      `crl_verifier_failures_total ${this.verifierFailures}`,
    );
    lines.push("# TYPE crl_reply_latency_ms histogram");
    for (const [i, b] of BUCKETS.entries())
      lines.push(`crl_reply_latency_ms_bucket{le="${b}"} ${this.latency[i]}`);
    lines.push(
      `crl_reply_latency_ms_bucket{le="+Inf"} ${this.latencyCount}`,
      `crl_reply_latency_ms_sum ${this.latencySum}`,
      `crl_reply_latency_ms_count ${this.latencyCount}`,
    );
    lines.push("# TYPE crl_events_total counter");
    for (const [k, v] of this.events) lines.push(`crl_events_total{result="${k}"} ${v}`);
    return `${lines.join("\n")}\n`;
  }
}

export function sign(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function buildApp(deps: ServiceDeps): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  const metrics = new Metrics();

  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    (req as unknown as { rawBody: string }).rawBody = String(body);
    try {
      done(null, body ? JSON.parse(String(body)) : {});
    } catch {
      done(Object.assign(new Error("invalid JSON"), { statusCode: 400 }), undefined);
    }
  });

  const fail = (code: string, message: string, requestId: string) => ({
    error: { code, message, requestId },
  });

  app.get("/healthz", async () => ({ ok: true }));
  app.get("/readyz", async (_req, reply) =>
    (await deps.ready()) ? { ok: true } : reply.code(503).send({ ok: false }),
  );
  app.get("/metrics", async (_req, reply) => reply.type("text/plain; version=0.0.4").send(metrics.render()));

  app.post("/v1/messages", async (req, reply) => {
    const auth = req.headers.authorization ?? "";
    const userId = auth.startsWith("Bearer ") ? deps.authenticate(auth.slice(7)) : null;
    if (!userId) return reply.code(401).send(fail("unauthenticated", "missing or invalid token", req.id));
    const body = MessageBody.safeParse(req.body);
    if (!body.success)
      return reply
        .code(400)
        .send(fail("invalid_request", body.error.issues[0]?.message ?? "invalid", req.id));
    const id = `msg_${randomUUID()}`;
    const r = await deps.runtime.handle({
      id,
      at: deps.now(),
      userId,
      text: body.data.text,
      via: body.data.agent
        ? { kind: "published", agentId: body.data.agent.id, publisherId: body.data.agent.publisher_id }
        : { kind: "direct" },
    });
    metrics.observe(r);
    return {
      message_id: id,
      kind: r.kind,
      text: r.text,
      facts: r.facts,
      actions: r.actions.map((a) => ({ tool: a.tool, outcome: a.outcome })),
      sources: r.records.slice(0, 50),
      usage: {
        input_tokens: r.usage.inputTokens,
        cached_tokens: r.usage.cachedTokens,
        output_tokens: r.usage.outputTokens,
        cost_usd: r.usage.costUsd,
      },
      latency_ms: r.latencyMs,
      trace: r.trace,
    };
  });

  app.post("/v1/feedback", async (req, reply) => {
    const body = FeedbackBody.safeParse(req.body);
    if (!body.success)
      return reply.code(400).send(fail("invalid_request", "message_id and flagged are required", req.id));
    deps.runtime.feedback(body.data.message_id, body.data.flagged);
    return reply.code(204).send();
  });

  app.get("/v1/approvals", async () => ({
    approvals: deps.runtime.approvals.map((a) => ({
      id: a.id,
      tool: a.call.tool,
      args: a.call.args,
      requested_by: a.requestedBy,
    })),
  }));

  app.post("/v1/events", async (req, reply) => {
    const raw = (req as unknown as { rawBody?: string }).rawBody ?? "";
    const got = String(req.headers["x-signature"] ?? "");
    const want = sign(deps.webhookSecret, raw);
    if (got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
      return reply.code(401).send(fail("bad_signature", "signature does not match", req.id));
    }
    const body = EventBody.safeParse(req.body);
    if (!body.success)
      return reply.code(400).send(fail("invalid_event", body.error.issues[0]?.message ?? "invalid", req.id));
    const ok = await deps.events.deliver(body.data as HrEventMessage, deps.now());
    metrics.events.set(ok ? "accepted" : "retry", (metrics.events.get(ok ? "accepted" : "retry") ?? 0) + 1);
    return ok
      ? reply.code(202).send({ accepted: true })
      : reply
          .code(503)
          .header("retry-after", "300")
          .send(fail("retry", "a connected system is unavailable", req.id));
  });

  return app;
}
