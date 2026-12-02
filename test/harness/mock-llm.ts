// Deterministic OpenAI-compatible mock. Rules are matched against the latest messages; the first match answers.
// A rule's `reply` is text, or tool calls. Every request is recorded so tests can assert what the agent was told.
export interface ToolCall { name: string; args: Record<string, unknown> }
export interface Rule { when: (ctx: { lastUser: string; lastTool?: string; all: string }) => boolean; reply: { text?: string; tools?: ToolCall[] } | ((ctx: { lastUser: string; lastTool?: string; all: string }) => { text?: string; tools?: ToolCall[] }); once?: boolean }
export interface Recorded { lastUser: string; toolNames: string[]; body: any }

export function startMock(rules: Rule[], port = 0) {
  const seen: Recorded[] = [];
  const used = new Set<Rule>();
  let n = 0;
  const server = Bun.serve({
    port, idleTimeout: 120,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.endsWith("/models")) return Response.json({ object: "list", data: [{ id: "mock-1", object: "model" }] });
      if (!u.pathname.endsWith("/chat/completions")) return new Response("nf", { status: 404 });
      const body: any = await req.json();
      const msgs: any[] = body.messages ?? [];
      const flat = (m: any) => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((c: any) => c.text ?? "").join("") : "");
      const lastUserMsg = [...msgs].reverse().find((m) => m.role === "user");
      const last = msgs[msgs.length - 1];
      const ctx = { lastUser: flat(lastUserMsg), lastTool: last?.role === "tool" ? flat(last) : undefined, all: msgs.map(flat).join("\n") };
      seen.push({ lastUser: ctx.lastUser, toolNames: (body.tools ?? []).map((t: any) => t.function?.name), body });
      const rule = rules.find((r) => !(r.once && used.has(r)) && r.when(ctx));
      if (rule) used.add(rule);
      const rr = rule?.reply ?? { text: "ok" }; const reply = typeof rr === "function" ? rr(ctx) : rr;
      const id = `chatcmpl-${++n}`;
      const chunk = (delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: "mock-1", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      if (!body.stream) {
        return Response.json({ id, object: "chat.completion", created: 0, model: "mock-1", usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          choices: [{ index: 0, finish_reason: reply.tools ? "tool_calls" : "stop", message: { role: "assistant", content: reply.text ?? null, tool_calls: reply.tools?.map((t, i) => ({ id: `call_${n}_${i}`, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } })) } }] });
      }
      let out = chunk({ role: "assistant", content: "" });
      if (reply.text) out += chunk({ content: reply.text });
      reply.tools?.forEach((t, i) => { out += chunk({ tool_calls: [{ index: i, id: `call_${n}_${i}`, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } }] }); });
      out += chunk({}, reply.tools ? "tool_calls" : "stop");
      out += `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: "mock-1", choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`;
      return new Response(out, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, port: server.port, seen, stop: () => server.stop(true) };
}
