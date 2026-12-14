/** Which focused controls keep keys for themselves instead of bandsaw's shortcuts. */

/** Fields that take typed text: every key belongs to them. */
export const isTextEntry = (t: EventTarget | null): boolean =>
  (t instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(t.type)) || t instanceof HTMLTextAreaElement;

/** Space activates a button or opens a select reached with the keyboard; after a mouse click it still plays and pauses. */
export const ownsSpace = (t: EventTarget | null): boolean =>
  isTextEntry(t) || ((t instanceof HTMLButtonElement || t instanceof HTMLSelectElement) && t.matches(':focus-visible'));

/** Arrow keys move a focused slider or change a focused select. */
export const ownsArrows = (t: EventTarget | null): boolean =>
  isTextEntry(t) || t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && t.type === 'range');

/**
 * Ctrl/Alt/Meta shortcuts belong to the browser, except AltGr (reported as Ctrl+Alt on Windows) and Option on a Mac,
 * which some layouts need to type `[` and `]`.
 */
export const hasModifier = (e: KeyboardEvent): boolean =>
  e.metaKey || ((e.ctrlKey || e.altKey) && !e.getModifierState('AltGraph') && !(e.altKey && !e.ctrlKey && (e.key === '[' || e.key === ']')));
