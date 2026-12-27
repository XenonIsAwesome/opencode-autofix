// What the panel and the settings page share.
import type { Call } from "./client";

export const ui = require("@opencode/ui");
export interface Kit {
  ctx: WindowContext;
  call: Call;
  /** Ask the window to draw again (after state changed). */
  redraw: () => void;
}
/** A line of text that is secondary information. */
export const weak = (text: string, props: UiTextProps = {}) => ui.text(text, { color: "text-weak", size: 12, ...props });
export const errorLine = (text: string | undefined) => (text ? ui.text(text, { color: "status-danger", size: 12 }) : null);
