import React from "react";

/** Bottom keybinding hint strip, shortened to fit the current terminal. */
export function HelpBar({
  width,
  notice,
}: {
  readonly width: number;
  readonly notice: string | null;
}): React.ReactNode {
  const help =
    width < 48
      ? "↑↓ move · enter copy · tab · q quit"
      : width < 108
        ? "↑↓ move · space select · enter copy · f/p/b details · tab pane · q quit"
        : "↑↓ move · space select · enter wallet · f files · p programs · b buffers · esc clear · tab focus · 1-6 sort · q quit";
  return (
    <box paddingLeft={1} paddingRight={1} height={1}>
      <text>{notice ?? help}</text>
    </box>
  );
}
