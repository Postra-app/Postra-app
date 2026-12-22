/**
 * Background of a window's panel.
 *
 * A single window is slightly see-through over a blurred page. A window
 * opened on top of another one must be solid: Chrome on Android does not
 * blur what a window underneath shows, so the text of "Add Channel" showed
 * through the instructions of "Before you connect Facebook" and both were
 * hard to read.
 */
export const modalPanelBackground = (onTopOfAnother: boolean): string =>
  onTopOfAnother
    ? 'bg-[rgb(15,23,42)]'
    : 'bg-[rgba(15,23,42,0.92)] backdrop-blur-xl';
