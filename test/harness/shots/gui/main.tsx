/** @jsxImportSource solid-js */
import { render } from "solid-js/web";
import { MrCard, CSS, SettingsView } from "../../../../src/gui";
const B = "http://127.0.0.1:4800";
const call = async (m: string, i: any) => { const r = await fetch(`${B}/rpc/${m}`, { method: "POST", body: JSON.stringify(i) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const ctx: any = {
  client: { rpc: () => ({ ...Object.fromEntries(["summary", "setEnabled", "addMr", "removeMr", "threads", "settings", "setSettings", "filters", "changeFilters"].map((m) => [m, (i: any) => call(m, i)])), events: { on: () => () => {} } }) },
  system: { openExternal: (u: string) => { (window as any).__opened = u; document.getElementById("opened")!.textContent = `↗ opened in browser: ${u}`; }, copy: async () => {} },
};
const st = document.createElement("style"); st.textContent = CSS; document.head.append(st);
(window as any).refreshPanel = () => {}; 
// A stand-in for the host's settings components: the rows and switches of the plugin's settings section are the real ones.
ctx.ui = {
  SettingsLayout: (p: any) => <div><h1 style="font-size:20px;padding:0 16px">{p.title}</h1>{p.children}</div>,
  SettingsSection: (p: any) => <div style="padding:16px;max-width:640px"><h2 style="font-size:16px">{p.title}</h2>{p.children}</div>,
  SettingsRow: (p: any) => <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;padding:8px 0;border-top:1px solid #8883"><div><div style="font-weight:500">{p.title}</div><div style="font-size:12px;color:#8b949e">{p.description}</div></div>{p.children}</div>,
  Switch: (p: any) => <input type="checkbox" aria-label={p.label} checked={p.checked} disabled={p.disabled} onChange={(e) => p.onChange(e.currentTarget.checked)} />,
};
const settings = location.hash === "#settings";
render(() => (settings ? <SettingsView ctx={ctx} /> : <MrCard ctx={ctx} sessionID="s1" directory="/x" openSettings={() => { location.hash = "#settings"; location.reload(); }} />), document.getElementById("root")!);
