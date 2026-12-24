// When the lower-right stack yields (#1683, mockup/podium-align-notices.html section 13): while a menu or dialog is open or a message box has focus. It is read from the page itself,
// so every menu, dialog and message box of the console is covered by one rule and no page has to say anything. A message box is a composer (`.ch-composer`, `.compose`), the box of a
// message being edited, or a text field of an answer to a session; a menu or dialog is anything with that role that is not hidden. Nothing here moves the focus.
import { useEffect, useState } from "react";
import { LIST_ID } from "./NoticeDock";

export interface Yield {
  /** Only a Critical card is shown. */
  yields: boolean;
  /** How far above the window's bottom the Critical card sits, to clear the message box; null for the resting corner, which is also used when there is no room above the box. */
  bottom: number | null;
  /** A menu is open, so the card is drawn under it. */
  under: boolean;
}

const RESTING: Yield = { yields: false, bottom: null, under: false };

/** The gap between a raised card and the top of the message box. */
const ABOVE_BOX = 8;

const POPUPS = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]';
const COMPOSERS = ".ch-composer, .compose";

const open = (el: Element): boolean => !el.closest(`[hidden], details:not([open]), #${LIST_ID}`);

function focusedBox(): Element | null {
  const at = document.activeElement;
  if (!at) return null;
  return at.closest(`${COMPOSERS}, .ed-box`) ?? (at.matches("textarea") ? at.closest(".ask") : null);
}

function read(): Yield {
  const popups = [...document.querySelectorAll(POPUPS)].filter(open);
  const focused = focusedBox();
  if (!popups.length && !focused) return RESTING;
  const under = popups.some((p) => p.matches('[role="menu"], [role="listbox"]'));
  // A modal dialog is drawn over the stack, so a Critical card stays where it rests, behind it.
  const box = document.querySelector(".scrim") ? null : (focused ?? document.querySelector(COMPOSERS));
  const r = box?.getBoundingClientRect();
  const above = r && r.height > 0 && r.top > 0 && r.top < window.innerHeight ? Math.round(window.innerHeight - r.top) + ABOVE_BOX : null;
  // A box near the top of the window (an edited message scrolled up) would push the card out of it: a Critical card is never hidden.
  const card = document.querySelector<HTMLElement>(".podium .corner")?.offsetHeight ?? 0;
  const bottom = above !== null && above + card <= window.innerHeight ? above : null;
  return { yields: true, bottom, under };
}

const same = (a: Yield, b: Yield): boolean => a.yields === b.yields && a.bottom === b.bottom && a.under === b.under;

/** Watches the page while `on` (there is a notice to show). */
export function useYield(on: boolean): Yield {
  const [state, setState] = useState(RESTING);
  useEffect(() => {
    if (!on) return;
    // While a pointer is down the stack does not come back: a card that returned between the press and the release would take the click.
    let down = false;
    let later: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const next = read();
      setState((cur) => (same(cur, next) || (down && cur.yields && !next.yields) ? cur : next));
    };
    // Focus and the pointer settle after their event.
    const soon = () => {
      clearTimeout(later);
      later = setTimeout(update, 0);
    };
    const press = () => {
      down = true;
    };
    const release = () => {
      down = false;
      soon();
    };
    const watch = new MutationObserver(update);
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "open", "role"] });
    const listened: [EventTarget, string, () => void][] = [
      [document, "focusin", update],
      [document, "focusout", soon],
      [document, "input", update],
      [document, "pointerdown", press],
      [document, "pointerup", release],
      [document, "pointercancel", release],
      [document, "scroll", update],
      [window, "resize", update],
    ];
    for (const [target, type, fn] of listened) target.addEventListener(type, fn, true);
    update();
    return () => {
      clearTimeout(later);
      watch.disconnect();
      for (const [target, type, fn] of listened) target.removeEventListener(type, fn, true);
    };
  }, [on]);
  return on ? state : RESTING;
}
