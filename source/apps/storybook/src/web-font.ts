/**
 * Waits until the letters of a story are there in the web font. A play that compares a width or a place before and
 * after an action calls it first: the font swaps in late, and the first reading could be that of the fallback.
 *
 * The font comes in parts by letter (`unicode-range`), so the text is named: without it the browser loads only the part
 * with the space. Size and family are read one by one, because `font` as one value is empty where a style does not fit
 * into it (the tabular numbers of a table), and loading an empty font throws. `document.fonts.check` is no sign: it is
 * also true for a font nobody knows.
 */
export async function webFont(story: HTMLElement) {
  const { fontWeight, fontSize, fontFamily } = getComputedStyle(story);
  const faces = await document.fonts.load(`${fontWeight} ${fontSize} ${fontFamily}`, story.textContent!);
  if (faces.length === 0) throw new Error(`No web font for ${fontFamily}`);
}
