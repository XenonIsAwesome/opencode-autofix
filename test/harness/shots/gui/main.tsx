/** @jsxImportSource solid-js */
import { render } from "solid-js/web";
import { MrCard, CSS } from "../../../../src/gui";
const B = "http://127.0.0.1:4800";
const call = async (m: string, i: any) => { const r = await fetch(`${B}/rpc/${m}`, { method: "POST", body: JSON.stringify(i) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const ctx: any = {
  client: { rpc: () => ({ ...Object.fromEntries(["summary", "setEnabled", "addMr", "removeMr", "threads", "settings", "setSettings"].map((m) => [m, (i: any) => call(m, i)])), events: { on: () => () => {} } }) },
  system: { openExternal: (u: string) => { (window as any).__opened = u; document.getElementById("opened")!.textContent = `↗ opened in browser: ${u}`; }, copy: async () => {} },
};
const st = document.createElement("style"); st.textContent = CSS; document.head.append(st);
(window as any).refreshPanel = () => {}; 
render(() => <MrCard ctx={ctx} sessionID="s1" directory="/x" />, document.getElementById("root")!);
