// The one way to the server plugin (src/rpc.ts). All settings live there, so the desktop and the TUI show the same.
import { AutofixRpc } from "../rpc";

export type Method = keyof typeof AutofixRpc.methods;
export type Call = <T = any>(method: Method, input?: Record<string, unknown>, directory?: string) => Promise<T>;
export const errorText = (e: any) => String(e?.message ?? e?.type ?? e);

export function makeCall(server: ServerService): Call {
  return async <T = any>(method: Method, input: Record<string, unknown> = {}, directory?: string): Promise<T> => {
    const r = await server.RpcAsync(AutofixRpc.id, method, input, directory ? { directory } : undefined);
    if (!r.ok) throw new Error(r.json?.message ?? r.error ?? (r.text || `HTTP ${r.status}`));
    return r.json?.output as T;
  };
}
