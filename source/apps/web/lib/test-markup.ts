/** Children of a known opening div in React's static markup. */
export function divContents(html: string, contentStart: number): string {
  const rest = html.slice(contentStart);
  let depth = 1;
  for (const tag of rest.matchAll(/<div\b[^>]*>|<\/div>/g)) {
    depth += tag[0] === "</div>" ? -1 : 1;
    if (depth === 0) return rest.slice(0, tag.index);
  }
  throw new Error("Missing closing div");
}
