// The opencode host adapter (spec section 11). ALL opencode API use lives here. `ctx` is typed loosely on purpose:
// the plugin is a plain object with no runtime imports, so one bundle loads on every v2 release.
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig, projectAllowed } from "../config";
import { Controller } from "../core/controller";
import { defaultExec } from "../git";
import { JsonStore, RotatingLog, stateDir } from "../state";
import { TokenStore } from "../auth/credentials";
import { makeLock, makePersist, makeResolver, projectPathFor } from "../wiring";
import { redact } from "../core/redact";
import { VERSION } from "../version";
import { authStatus, loginOAuth, logout, workingMethods } from "../auth/service";
import { gitContext } from "../git";
import { parseRemote } from "../core/remote";
import { AutofixRpc } from "../rpc";

const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(textOf).join(" ");
  if (v && typeof v === "object") { const o = v as any; if (typeof o.text === "string") return o.text; if (o.parts) return textOf(o.parts); if (o.content) return textOf(o.content); }
  return "";
};

/** RPC payloads must be plain JSON: drop `undefined` fields. */
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const J = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

export function createPlugin() {
  return {
    id: "opencode-autofix",
    async setup(ctx: any) {
      const dir = stateDir();
      const store = new JsonStore(dir);
      const log = new RotatingLog(join(dir, "autofix.log"));
      const write = (l: "debug" | "info" | "warn" | "error", m: string) => log.write(l, redact(m));
      const configDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");
      const cfg = () => loadConfig(configDir, ctx.location?.directory, ctx.options);
      const caps = { synthetic: typeof ctx.session?.synthetic === "function", idleHook: !!ctx.session?.hook, events: typeof ctx.event?.subscribe === "function", tools: typeof ctx.tool?.transform === "function" };
      write("info", `opencode-autofix ${VERSION} starting; capabilities ${JSON.stringify(caps)}`);

      const say = async (sessionID: string, text: string, description: string) => {
        // Visible, non-agent notice: added to the transcript without waking the agent.
        try { await ctx.session.synthetic({ sessionID, text, description, resume: false, metadata: { autofix: true } }); } catch (e) { write("warn", `notice failed: ${e}`); }
      };
      let rpcReg: { events: { emit: (n: string, d: unknown) => Promise<void> } } | undefined;
      const tokens = new TokenStore(join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode-autofix"));
      // The user's own settings (settings panel, `/autofix default`): they win over the config file, so nobody has to edit JSON to change them.
      const settings = () => store.read<{ defaultEnabled?: boolean }>("settings.json", {});
      const defaultEnabled = () => settings().defaultEnabled ?? cfg().config.autofix.defaultEnabled;
      const setDefault = (on: boolean) => store.write("settings.json", { ...settings(), defaultEnabled: on });
      const controller = new Controller({
        host: {
          deliver: async (sessionID, messageID, text, description) => { await ctx.session.synthetic({ sessionID, id: undefined, text, description, delivery: "queue", metadata: { autofix: true, messageID } }); },
          notify: (sessionID, level, message) => { write("info", `[${level}] ${message}`); void say(sessionID, `[autofix] ${message}`, `autofix: ${message.slice(0, 40)}`); },
          log: write,
        },
        resolve: makeResolver({ getConfig: () => cfg().config, exec: defaultExec, env: process.env, store, tokens, log: write }),
        persist: makePersist(store), lock: makeLock(dir),
        defaultEnabled, allowProject: (path) => projectAllowed(cfg().config.watch.allowedProjects, path), agentAddressAnyProject: () => cfg().config.watch.agentAddressAnyProject,
        onChange: (sessionID, summary) => { void rpcReg?.events.emit("changed", json({ sessionID, summary })).catch(() => {}); },
        poll: cfg().config.polling, maxAttempts: cfg().config.autofix.maxAttempts, logTailLines: cfg().config.autofix.logTailLines,
      });

      const known = new Set<string>();
      const ensure = async (sessionID: string) => {
        if (known.has(sessionID)) return;
        known.add(sessionID);
        let directory = ctx.location?.directory;
        try { const s = await ctx.session.get({ sessionID }); directory = s?.location?.directory ?? s?.directory ?? directory; } catch { /* use the plugin's location */ }
        controller.attach(sessionID, directory);
        void controller.restore(sessionID).catch((e) => write("warn", `restore failed: ${e}`));
      };

      // Never degrade silently (spec sections 8 and 11): say in /autofix status what this opencode cannot do and what that costs.
      const degraded = [
        !caps.synthetic && "this opencode has no session.synthetic: events cannot be delivered to the agent",
        !caps.events && "no event stream: busy/idle tracking is unavailable, events may arrive while the agent is working",
        !caps.tools && "no tool transform hook: the plugin tools are registered without pinning",
      ].filter((x): x is string => !!x);
      const fmt = (id: string) => {
        const r = controller.report(id);
        const ago = r.lastPollOk ? `${Math.round((Date.now() - r.lastPollOk) / 1000)}s ago` : "never";
        return [`autofix: ${r.status}${r.enabled ? "" : " (off)"}`, r.host ? `host: ${r.host}` : "", r.mr ? `MR !${r.mr.number} ${r.mr.title} ${r.mr.url}` : "MR: none", ...r.added.map((m) => `also watching MR ${m.ref.includes("!") ? m.ref : `!${m.ref}`}${m.enabled ? "" : " (off)"} ${m.title} ${m.url}`), `pipeline: ${r.pipeline ?? "none"}`, `on by default: ${defaultEnabled() ? "yes" : "no"}`, `last poll ok: ${ago}`, `attempts: ${r.attempts}/${r.maxAttempts}`, r.detail ? `detail: ${r.detail}` : "", `mode: ${caps.idleHook ? "idle hook" : "events"}, plugin ${VERSION}`, ...degraded.map((d) => `degraded: ${d}`), ...cfg().errors.map((e) => `config error: ${e}`)].filter(Boolean).join("\n");
      };

      const run = async (sessionID: string, args: string) => {
        await ensure(sessionID);
        const [cmd = "", ...rest] = args.trim().split(/\s+/);
        switch (cmd) {
          case "": { const r = controller.report(sessionID); if (r.enabled) controller.disable(sessionID); else { const st = await controller.enable(sessionID); if (st === "not-authenticated" || st === "auth-expired") { await run(sessionID, "login"); return; } } break; }
          case "on": { const st = await controller.enable(sessionID, rest[0] ? { ref: rest[0] } : {}); if (st === "not-authenticated" || st === "auth-expired") { await run(sessionID, "login"); return; } break; } // with a merge request (iid or group/project!iid): only that one
          case "off": if (rest[0]) controller.disable(sessionID, undefined, { ref: rest[0] }); else controller.disable(sessionID); break;
          case "status": break;
          case "default": {
            if (rest[0] !== "on" && rest[0] !== "off") { await say(sessionID, `Autofix on by default for branches you have not chosen for: ${defaultEnabled() ? "on" : "off"}. Change it with /autofix default on|off (or in the desktop settings).`, "autofix default"); return; }
            setDefault(rest[0] === "on");
            await say(sessionID, rest[0] === "on" ? "Autofix now starts on by itself for every branch you have not chosen for yet. A branch where you ran /autofix off stays off." : "Autofix no longer starts by itself. Branches where you turned it on stay on.", "autofix default");
            return;
          }
          case "poll": await controller.pollNow(sessionID); break;
          case "resume": controller.resume(sessionID); break;
          case "mr": { const n = Number(rest[0]); if (Number.isInteger(n) && n > 0) await controller.pin(sessionID, n); else await say(sessionID, "usage: /autofix mr <iid>", "autofix usage"); break; }
          case "add": {
            if (!rest[0]) { await say(sessionID, "usage: /autofix add <iid|merge request address>", "autofix usage"); return; }
            const r = await controller.track(sessionID, rest[0], "user"); // like the autofix_add_mr tool, but the user may add a merge request of any project on the host
            await say(sessionID, `Now also watching MR ${r.ref.includes("!") ? r.ref : `!${r.ref}`} (${r.state}): ${r.title}\n${r.url}`, "autofix add");
            break;
          }
          case "remove": {
            const ref = (rest[0] ?? "").trim();
            if (!/^!?\d+$/.test(ref) && !/^[^\s!]+!\d+$/.test(ref)) { await say(sessionID, "usage: /autofix remove <iid|group/project!iid>", "autofix usage"); return; }
            controller.untrack(sessionID, ref);
            await say(sessionID, `No longer watching MR ${ref.includes("!") && !ref.startsWith("!") ? ref : `!${ref.replace("!", "")}`}.`, "autofix remove");
            break;
          }
          case "login": case "logout": case "auth": {
            const sub = cmd === "auth" ? "status" : cmd;
            let host = rest.find((a) => !a.startsWith("--") && a !== "status");
            const git = await gitContext(controller.dirOf(sessionID), defaultExec);
            if (!host && git?.remoteUrl) host = parseRemote(git.remoteUrl)?.host;
            if (!host) { await say(sessionID, "No GitLab host found. Pass one: /autofix " + sub + " <host>", "autofix auth"); return; }
            const deps = { env: process.env, exec: defaultExec, store: tokens, getConfig: () => cfg().config };
            if (sub === "logout") { logout(host, deps); await say(sessionID, `Removed stored credentials for ${host}.`, "autofix auth"); return; }
            const projectPath = await projectPathFor(controller.dirOf(sessionID), cfg().config, defaultExec);
            if (sub === "status") { await say(sessionID, await authStatus(host, deps, projectPath), "autofix auth"); return; }
            await say(sessionID, await workingMethods(host, deps), "autofix login"); // show what already works before offering anything
            // login: tokens are never typed into the chat. OAuth runs here when a client ID is configured; otherwise print the terminal command.
            const clientId = cfg().config.hosts[host.toLowerCase()]?.oauthClientId;
            if (clientId) {
              void loginOAuth(host, deps, (m) => void say(sessionID, `[autofix] ${m}`, "autofix login"), { device: rest.includes("--device"), projectPath })
                .then((v) => say(sessionID, v.user ? `Logged in to ${host} as ${v.user}.` : `Login failed: ${v.problems.join("; ")}`, "autofix login"))
                .catch((e) => say(sessionID, `Login failed: ${redact(String(e?.message ?? e))}`, "autofix login"));
              return;
            }
            await say(sessionID, [`To authenticate with ${host} (a token is never typed into the chat):`, `1. Easiest: run \`opencode-autofix login ${host}\` in a terminal (or \`bun <path>/opencode-autofix.js login ${host}\`) and paste a personal access token with scope api.`, "2. Or set OPENCODE_AUTOFIX_GITLAB_TOKEN (or GITLAB_TOKEN) before starting opencode.", "3. Or run `glab auth login --hostname " + host + "`.", `OAuth: register a public application on ${host} (scope api) and set hosts.${host}.oauthClientId, then run /autofix login again. See docs/AUTH.md.`].join("\n"), "autofix login");
            return;
          }
          default: await say(sessionID, "usage: /autofix [on [iid]|off [iid]|status|default on|off|poll|resume|mr <iid>|add <iid|group/project!iid|address>|remove <iid|group/project!iid>|login|logout|auth status]", "autofix usage"); return;
        }
        await say(sessionID, fmt(sessionID), "autofix status");
      };

      ctx.command.transform((editor: any) => editor.add({
        name: "autofix", description: "Watch this branch's GitLab MR and fix CI failures and review comments (/autofix on|off [iid|group/project!iid]|status|default on|off|poll|resume|mr <iid>|add <iid|group/project!iid|address>|remove <iid>)",
        execute: async (input: any) => { try { await run(String(input.sessionID), textOf(input.prompt).replace(/^\/?autofix\s*/, "")); } catch (e: any) { write("error", `command failed: ${e?.stack ?? e}`); await say(String(input.sessionID), `autofix error: ${redact(String(e?.message ?? e))}`, "autofix error"); } },
      }));

      // Tool options changed shape between 2.0.0 (`{ pinned }`) and 2.4.x (`{ codemode: { pinned } }`). `ctx.credential` first appears with
      // the newer shape, so it is the probe. Undocumented coupling, isolated here; covered by the e2e run on both versions.
      const pinnedOptions = ctx.credential ? { codemode: { pinned: true } } : { pinned: true };
      const tool = (name: string, description: string, input: unknown, fn: (sessionID: string, a: any) => Promise<unknown>) => ({
        name, description, input, options: pinnedOptions,
        execute: async (a: any, c: any) => { await ensure(String(c.sessionID)); try { const r = await fn(String(c.sessionID), a); return { content: redact(typeof r === "string" ? r : JSON.stringify(r, null, 2)) }; } catch (e: any) { return { content: `error: ${redact(String(e?.message ?? e))}` }; } },
      });
      ctx.tool.transform((editor: any) => {
        const MR = { mr: { type: ["number", "string"], description: "A merge request added with autofix_add_mr: its number, or group/project!number when it is in another project. Omit for the branch's own (for autofix_enable and autofix_disable: omit for all of them)." } };
        editor.add(tool("autofix_mr_status", "Current merge request, pipeline summary and unresolved threads.", J({ ...MR }), (s, a) => controller.mrStatus(s, a.mr)));
        editor.add(tool("autofix_job_log", "More lines of a CI job log than the autofix message contained.", J({ jobId: { type: "number" }, lines: { type: "number" }, ...MR }, ["jobId"]), (s, a) => controller.jobLog(s, a.jobId, a.lines ?? 500, a.mr)));
        editor.add(tool("autofix_reply", "Reply in a merge request thread.", J({ threadId: { type: "string" }, body: { type: "string" }, ...MR }, ["threadId", "body"]), async (s, a) => { await controller.reply(s, a.threadId, a.body, a.mr); return "replied"; }));
        editor.add(tool("autofix_resolve_thread", "Resolve a merge request thread. Only when your change fixes the point.", J({ threadId: { type: "string" }, ...MR }, ["threadId"]), async (s, a) => { await controller.resolveThread(s, a.threadId, a.mr); return "resolved"; }));
        editor.add(tool("autofix_comment", "Post a top-level merge request comment (short fix summary).", J({ body: { type: "string" }, ...MR }, ["body"]), async (s, a) => { await controller.comment(s, a.body, a.mr); return "posted"; }));
        editor.add(tool("autofix_enable", "Turn autofix on when the user asks: CI failures and review comments are then delivered to you. Without `mr` it is for all the merge requests of this conversation (the branch's own and those added with autofix_add_mr); with `mr` only for that one. Does nothing for what is already on.", J({ ...MR }), async (s, a) => {
          const what = a.mr === undefined ? "autofix" : `autofix for MR ${a.mr}`;
          if (controller.isEnabled(s, a.mr)) return `${what} is already on`;
          const st = await controller.enable(s, a.mr === undefined ? {} : { ref: a.mr });
          if (st === "not-authenticated" || st === "auth-expired") return `${what} is on, but GitLab is not signed in, so nothing is watched yet. Ask the user to run /autofix login.`;
          if (a.mr === undefined ? !controller.anyEnabled(s) : !controller.isEnabled(s, a.mr)) return `${what} could not be switched on: the merge request is merged or closed (autofix only works on an open one), or it could not be found.`;
          const r = controller.report(s);
          return `${what} is on${a.mr === undefined && r.mr ? ` for MR !${r.mr.number} (${r.mr.title})` : ""}${a.mr === undefined && !r.mr ? ", waiting for a merge request" : ""}${st === "other-instance" ? " (another instance of autofix already watches it, so it is not watched here)" : ""}.`;
        }));
        editor.add(tool("autofix_disable", "Turn autofix off when the user asks: nothing more of it is delivered to you. Without `mr` it is for all the merge requests of this conversation; with `mr` only for that one (the others keep going). Does nothing for what is already off. The user can turn it back on in the merge request panel or with /autofix on.", J({ ...MR }), async (s, a) => {
          const what = a.mr === undefined ? "autofix" : `autofix for MR ${a.mr}`;
          if (a.mr === undefined ? !controller.anyEnabled(s) : !controller.isEnabled(s, a.mr)) return `${what} is already off`;
          controller.disable(s, undefined, a.mr === undefined ? {} : { ref: a.mr });
          return `${what} is off.`;
        }));
        editor.add(tool("autofix_add_mr", "Also watch another merge request in this conversation (CI failures and review comments of it reach you like those of the branch's merge request). It shows in the user's merge request panel. Pass its web address (any project of this GitLab host), or its number or group/project!number (this project, and projects the user allowed).", J({ mr: { type: "string", description: "Number (12 or !12), group/project!12 or the web address of the merge request." } }, ["mr"]), async (s, a) => { const r = await controller.track(s, a.mr); return `now watching MR ${r.project ? `${r.project}!` : "!"}${r.number} (${r.state}): ${r.title}\n${r.url}\nPass mr: ${/^\d+$/.test(r.ref) ? r.ref : JSON.stringify(r.ref)} to the other autofix_* tools to act on it.`; }));
        editor.add(tool("autofix_remove_mr", "Stop watching a merge request you added with autofix_add_mr (one the user added is theirs to remove).", J({ mr: { type: ["number", "string"], description: "Number, or group/project!number for another project." } }, ["mr"]), async (s, a) => { controller.untrack(s, a.mr, "agent"); const ref = String(a.mr).trim(); return `no longer watching MR ${ref.includes("!") && !ref.startsWith("!") ? ref : `!${ref.replace("!", "")}`}`; }));
      });

      // Sidebar channel (TUI and desktop UI plugins call these). Optional: a host without `ctx.rpc` just has no sidebar.
      if (typeof ctx.rpc?.register === "function") {
        try {
          rpcReg = await ctx.rpc.register(AutofixRpc, {
            summary: async (input: any) => { const id = String(input.sessionID); await ensure(id); return json(controller.view(id)); },
            settings: async () => json({ defaultEnabled: defaultEnabled(), configDefault: cfg().config.autofix.defaultEnabled }),
            setSettings: async (input: any) => { if (typeof input.defaultEnabled === "boolean") setDefault(input.defaultEnabled); return json({ defaultEnabled: defaultEnabled(), configDefault: cfg().config.autofix.defaultEnabled }); },
            addMr: async (input: any) => { const id = String(input.sessionID); await ensure(id); try { await controller.track(id, String(input.ref), "user"); } catch (e: any) { throw new Error(redact(String(e?.message ?? e))); } return json(controller.view(id)); },
            removeMr: async (input: any) => { const id = String(input.sessionID); await ensure(id); try { controller.untrack(id, String(input.ref)); } catch (e: any) { throw new Error(redact(String(e?.message ?? e))); } return json(controller.view(id)); },
            threads: async (input: any) => { const id = String(input.sessionID); await ensure(id); try { return json({ threads: await controller.threads(id, input.ref === undefined ? undefined : String(input.ref)) }); } catch (e: any) { throw new Error(redact(String(e?.message ?? e))); } },
            setEnabled: async (input: any) => { const id = String(input.sessionID); await ensure(id); const ref = input.ref === undefined ? undefined : String(input.ref); try { if (input.enabled) await controller.enable(id, ref === undefined ? {} : { ref }); else controller.disable(id, undefined, ref === undefined ? {} : { ref }); } catch (e: any) { throw new Error(redact(String(e?.message ?? e))); } return json(controller.view(id)); },
          });
        } catch (e) { write("warn", `rpc registration failed: ${e}`); }
      }

      // Idle/busy and lifecycle from host events; falls back gracefully when the event API is missing.
      const ac = new AbortController();
      if (caps.events) void (async () => {
        try {
          for await (const ev of ctx.event.subscribe({ signal: ac.signal })) {
            write("debug", `event ${ev?.type} ${JSON.stringify(ev?.data ?? {}).slice(0, ev.type === "session.execution.failed" ? 1500 : 200)}`);
            const sid = ev?.data?.sessionID; if (!sid) continue;
            // Any activity of a session re-arms it after a restart (its remembered toggle and counters are restored), not only a slash command.
            if (ev.type !== "session.deleted" && ev.type !== "session.archived") void ensure(String(sid)).catch(() => {});
            // v2 emits execution lifecycle events (same names on 2.0.0 and 2.4.3); `session.idle` and `session.status` are kept as fallbacks.
            if (ev.type === "session.execution.started") controller.setIdle(String(sid), false);
            else if (ev.type === "session.execution.succeeded" || ev.type === "session.execution.failed" || ev.type === "session.execution.interrupted" || ev.type === "session.idle") controller.setIdle(String(sid), true);
            else if (ev.type === "session.status") controller.setIdle(String(sid), ev.data?.status?.type === "idle");
            else if (ev.type === "session.deleted" || ev.type === "session.archived") { try { controller.disable(String(sid), "session ended"); } catch {} controller.detach(String(sid)); known.delete(String(sid)); }
          }
        } catch (e) { if (!ac.signal.aborted) write("warn", `event stream ended: ${e}`); }
      })();
      return () => { ac.abort(); controller.dispose(); };
    },
  };
}
