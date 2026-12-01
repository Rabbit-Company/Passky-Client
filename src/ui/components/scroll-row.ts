export function scrollRow(element: HTMLElement): () => void {
  const update = () => {
    const hidden = element.scrollWidth - element.clientWidth;
    element.toggleAttribute(
      "data-fade-start",
      hidden > 1 && element.scrollLeft > 1,
    );
    element.toggleAttribute(
      "data-fade-end",
      hidden > 1 && hidden - element.scrollLeft > 1,
    );
  };

  element.addEventListener("scroll", update, { passive: true });
  element.addEventListener(
    "wheel",
    (event) => {
      if (
        Math.abs(event.deltaY) <= Math.abs(event.deltaX) ||
        element.scrollWidth <= element.clientWidth
      )
        return;
      element.scrollLeft += event.deltaY;
      event.preventDefault();
    },
    { passive: false },
  );
  if (typeof ResizeObserver !== "undefined")
    new ResizeObserver(update).observe(element);

  return update;
}
