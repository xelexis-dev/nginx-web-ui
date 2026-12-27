/**
 * The value behind a dynamic route segment. Next hands `params` to a page still
 * percent-encoded, so encoding one again for a link or an API path would name another
 * resource. A value that is not valid encoding is returned as it is.
 */
export function routeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
