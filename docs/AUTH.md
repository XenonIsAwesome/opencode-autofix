# Authentication

The plugin needs an API credential for your GitLab. It picks the first that works, in this order (override with `hosts.<host>.auth`):

1. **Token from config or environment**: `OPENCODE_AUTOFIX_GITLAB_TOKEN`, then `GITLAB_TOKEN`.
2. **`glab`**: the token that `glab auth login --hostname <host>` already stored (the plugin reads it; it never writes to `glab`'s files).
3. **Stored login**: a personal access token or OAuth tokens saved by `opencode-autofix login` (file mode 0600 in the state directory, never logged).

A token is never typed into the chat. In the agent UI, `/autofix login` explains the options and starts an OAuth login when the host has an OAuth app configured.

## Personal access token (works everywhere, including self-hosted 16.0+)

1. In GitLab: **Preferences → Access tokens → Add new token**. Scope `api`. Set a sensible expiry.
2. The account needs at least **Developer** role on the project (the plugin checks this at login and says so if it does not hold).
3. Run in a terminal: `opencode-autofix login <host>` (or `bun opencode-autofix.js login <host>` for the offline bundle) and paste the token (input is hidden). Or export `OPENCODE_AUTOFIX_GITLAB_TOKEN`.
4. `/autofix auth status` shows the user, the scopes and the expiry date.

## `glab`

`glab auth login --hostname <host>`, then nothing else: the plugin finds the token. If the token expires, run `glab auth login` again.

## OAuth (PKCE) on self-hosted GitLab

GitLab.com has no application shipped with this plugin, so each instance needs one application:

1. As an admin: **Admin area → Applications → New application** (or, per user, **Preferences → Applications**).
2. Name: `opencode-autofix`. **Redirect URI**: `http://127.0.0.1:<port>/callback` (see "Loopback port" below). Scope: `api`. Untick **Confidential**.
3. Put the *Application ID* into the plugin config: `hosts.<host>.oauthClientId` (see CONFIG.md).
4. Run `opencode-autofix login <host> --oauth` (or `/autofix login` in the agent UI). A browser window opens; tokens are stored with mode 0600 and refreshed automatically (a refresh is single-flight, and a failed refresh turns the status to "auth expired").
5. On a machine without a browser, use `opencode-autofix login <host> --device` (device authorization grant; needs a GitLab version that supports it — see COMPATIBILITY.md).

### Loopback port

The login listens on `127.0.0.1` on a free port chosen at run time. Whether GitLab accepts a redirect URI registered without a port for any port depends on the version; the measured behavior for every tested version is in COMPATIBILITY.md. If your version requires an exact match, register a fixed port and set it so the listener uses it (see CONFIG.md).

## Revoking

`/autofix logout` (or `opencode-autofix logout <host>`) removes stored credentials for the host. Revoke the token itself in GitLab as well.
