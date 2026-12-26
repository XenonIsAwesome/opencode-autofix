// Desktop UI for opencode 2.6.7+ (the native app, plugin.toml). Older desktops use src/gui.tsx instead; see docs/DECISIONS.md.
import { makeCall } from "./client";
import type { Kit } from "./kit";
import { makePanel } from "./panel";
import { makeSettings } from "./settings";

const plugin = require("@opencode/plugin");

module.exports = plugin.defineWindow((ctx) => {
  const changed = ctx.CreateSignal();
  const kit: Kit = { ctx, call: makeCall(ctx.GetService("Server")), redraw: () => changed.Fire() };
  const panel = makePanel(kit);
  const settings = makeSettings(kit);
  // A render that reads the signal's version is drawn again when it fires.
  ctx.AddPanel({
    id: "mr", title: "Merge request", icon: "branch", description: "The GitLab merge request of this branch", first: true,
    render: (view, props) => { changed.Version(); return panel(view, props); },
  });
  ctx.AddSettingsPage({
    id: "autofix", title: "Auto-Fix", icon: "branch",
    entries: [{ id: "autofix-default", title: "Auto-Fix on by default", keywords: "autofix merge request gitlab ci notifications" }, { id: "autofix-mute-bots", title: "Mute all bots", keywords: "filter mute user text comment pipeline bot" }],
    render: () => { changed.Version(); return settings(); },
  });
});
