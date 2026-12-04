/** The areas that do something of their own with an Escape press. */
const CLAIMING_AREAS = ".composer-slot, .settings";

/**
 * Whether an Escape press belongs to the transcript.
 *
 * The composer and the settings panel use Escape for something of their own —
 * clearing a draft, closing a panel — so a press that starts inside either is
 * not the transcript's. A press from the transcript, or from the page itself
 * when nothing has the keyboard, is.
 *
 * @param target - The key event's target.
 * @returns True when the press is the transcript's to use.
 */
export function transcriptOwnsEscape(target: EventTarget | null): boolean {
  if (target === null) return false;
  if (target === document || target === document.body || target === document.documentElement) {
    return true;
  }
  if (!(target instanceof Element)) return false;
  if (target.closest(CLAIMING_AREAS)) return false;
  return target.closest(".pane") !== null;
}
