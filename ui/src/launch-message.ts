// Shown when a desktop app window's one-time launch code has been used or has expired (D-029).
// Kept in its own file so the end-to-end test can check the exact wording.
export const LAUNCH_FAILED_MESSAGE = 'This Studio window has already been used, or it took too long to open. Close it and start Studio again from the desktop shortcut.';
/** Shown when a window's session key stops working because Studio was restarted. */
export const SESSION_LOST_MESSAGE = "Studio was restarted, so this window's session key no longer works. Close this window and open Studio again from the desktop shortcut or the new address it printed.";
