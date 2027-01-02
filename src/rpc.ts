// The channel between the server plugin and the TUI/desktop UI plugins. Plain JSON-schema definition (what `Rpc.define` returns
// unchanged), so no runtime import of the opencode plugin package is needed and one definition serves all three halves.
const obj = (properties: Record<string, unknown> = {}, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: true });

export const AutofixRpc = {
  id: "opencode-autofix",
  methods: {
    /** Current sidebar summary of a session. Also keeps display-only polling alive while autofix is off. */
    summary: { input: obj({ sessionID: { type: "string" } }, ["sessionID"]), output: obj() },
    /** Turn autofix on or off for the MR of the session's branch. */
    /** The user's settings (what the settings panel shows): autofix on by default, and the effective value after the config file. */
    settings: { input: obj(), output: obj() },
    /** Change a setting. Stored in the plugin's state, so it applies to every project without editing a config file. */
    setSettings: { input: obj({ defaultEnabled: { type: "boolean" } }), output: obj() },
    /** The muting rules, resend switches, recent comment authors and recently muted events (what the filter panels show). */
    filters: { input: obj({ sessionID: { type: "string" } }), output: obj() },
    /** Add or remove a rule made in the app, bring a removed one back (`restore`, the undo of the settings), or set a resend switch. Config-file rules cannot be changed. */
    changeFilters: { input: obj({ sessionID: { type: "string" }, add: { type: "object" }, remove: { type: "string" }, restore: { type: "object" }, resend: { type: "object" } }), output: obj(), errors: { refused: obj() } },
    /** Add a merge request to a session's list: number, `group/project!number` or web address. The user may add any project of the host. */
    addMr: { input: obj({ sessionID: { type: "string" }, ref: { type: "string" } }, ["sessionID", "ref"]), output: obj() },
    /** Remove a merge request that was added to a session (by its `ref`). */
    removeMr: { input: obj({ sessionID: { type: "string" }, ref: { type: "string" } }, ["sessionID", "ref"]), output: obj() },
    /** The comment threads of one merge request of a session (by its `ref`; omitted: the branch's own), for the review view. */
    threads: { input: obj({ sessionID: { type: "string" }, ref: { type: "string" } }, ["sessionID"]), output: obj() },
    /** Turn autofix on or off: for one merge request when `ref` (its `ref` from the summary) is given, else for the whole session. */
    setEnabled: { input: obj({ sessionID: { type: "string" }, enabled: { type: "boolean" }, ref: { type: "string" } }, ["sessionID", "enabled"]), output: obj() },
  },
  events: {
    changed: { schema: obj({ sessionID: { type: "string" }, summary: { type: "object" } }, ["sessionID", "summary"]) },
  },
} as const;
export const RPC_EVENT = `rpc.${AutofixRpc.id}.changed`;
