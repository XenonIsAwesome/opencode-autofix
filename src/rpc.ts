// The channel between the server plugin and the TUI/desktop UI plugins. Plain JSON-schema definition (what `Rpc.define` returns
// unchanged), so no runtime import of the opencode plugin package is needed and one definition serves all three halves.
const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: true });

export const AutofixRpc = {
  id: "opencode-autofix",
  methods: {
    /** Current sidebar summary of a session. Also keeps display-only polling alive while autofix is off. */
    summary: { input: obj({ sessionID: { type: "string" } }, ["sessionID"]), output: obj() },
    /** Turn autofix on or off for the MR of the session's branch. */
    setEnabled: { input: obj({ sessionID: { type: "string" }, enabled: { type: "boolean" } }, ["sessionID", "enabled"]), output: obj() },
  },
  events: {
    changed: { schema: obj({ sessionID: { type: "string" }, summary: { type: "object" } }, ["sessionID", "summary"]) },
  },
} as const;
export const RPC_EVENT = `rpc.${AutofixRpc.id}.changed`;
