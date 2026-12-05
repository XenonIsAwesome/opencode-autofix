# Configuration

One JSON file, `opencode-autofix.json`, read from the opencode config directory (`$XDG_CONFIG_HOME/opencode/`), with an optional project override at
`<repo>/.opencode/opencode-autofix.json`. Plugin options passed through opencode's own config are merged last. Invalid values are reported in `/autofix status`
and the default is used; the plugin never crashes on bad config.

| Key | Default | Meaning |
| --- | --- | --- |
| `hosts.<host>.baseUrl` | inferred from an https remote | Web base URL of the GitLab instance. Optional: an https remote implies it, and an ssh remote is assumed to be served at `https://<ssh host>` (shown by `/autofix status` as `host:`). Set it when the web address differs from the ssh host or the instance lives under a sub-path, and include that sub-path for instances such as `https://host/gitlab`. |
| `hosts.<host>.sshAliases` | none | `host` or `host:port` values that the git remote uses for SSH and that map to this web host (with no `baseUrl`, the web host is `https://<this key>`). |
| `hosts.<host>.auth` | auto-detect | `token`, `glab` or `oauth`. Forces a method for the host. |
| `hosts.<host>.oauthClientId` | none | Application ID of the OAuth application registered on the instance. |
| `hosts.<host>.caFile` | `NODE_EXTRA_CA_CERTS` | PEM bundle for a private CA. |
| `hosts.<host>.insecureSkipTlsVerify` | `false` | Disables TLS verification for this host only. Logs a warning on every request. |
| `polling.fastSeconds` | 10 | Interval while a pipeline runs and for two minutes after an event. Never below 5. |
| `polling.idleSeconds` | 60 | Interval otherwise, and while no MR exists. |
| `polling.maxBackoffSeconds` | 300 | Cap for exponential backoff after errors or 429. |
| `autofix.maxAttempts` | 3 | Fix rounds for the same failure before the status becomes "needs you". |
| `autofix.logTailLines` | 200 | Lines of each failed job's log sent to the agent. |
| `autofix.defaultEnabled` | `false` | Autofix starts on by itself for a branch you have not chosen for yet. A branch where you ran `/autofix off` (or turned it on) keeps that choice. The same switch is in the desktop settings (General, "Auto-Fix"), in the TUI sidebar menu and in `/autofix default on|off`; a value set there is stored in the plugin's state (`settings.json`) and wins over this file. |
| `watch.agentAddressAnyProject` | `true` | The agent may add a merge request of **any project of the GitLab host** by passing its web address to `autofix_add_mr` (a `group/project!N` reference and a bare number stay limited to the session's project, a fork's upstream and `watch.allowedProjects`). Its CI logs and comments then reach the agent, and its tools act on that merge request with your token, so a project you can read is reachable by an address the agent finds, e.g. in a review comment someone wrote. Each such addition from outside the session's own project, a fork's upstream and `allowedProjects` is announced to you with a warning in the session. Set `false` to limit addresses like references. |
| `watch.allowedProjects` | none | Projects, besides the session's own (and a fork's upstream), whose merge requests the **agent** may add with `autofix_add_mr`: exact paths or `group/*` (the group and its subgroups). It never limits what the user adds with `/autofix add`, which takes any project of the same GitLab host. Merge requests of other projects are named `group/project!12`. |

Environment variables: `OPENCODE_AUTOFIX_GITLAB_TOKEN` then `GITLAB_TOKEN` (token), `OPENCODE_AUTOFIX_DEBUG=1` (debug log, still redacted), `NODE_EXTRA_CA_CERTS`, `HTTPS_PROXY`.
State lives in `$XDG_STATE_HOME/opencode-autofix/` (per-MR files, lock files, toggles, rotating `autofix.log`) and never contains tokens.
