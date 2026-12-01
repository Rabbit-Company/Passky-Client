const allowed = "input, textarea, [contenteditable='true'], .select-text";

export function allowsContextMenu(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(allowed) !== null;
}

export function blockContextMenu(event: Event): void {
  if (!allowsContextMenu(event.target)) event.preventDefault();
}
