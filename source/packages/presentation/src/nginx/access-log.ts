// Match the suffix only after the combined_host prefix's eighth quote.
// The last value is opaque: a Unix-socket path may contain spaces and '='.
const SUFFIX =
  /^ nv=1 rt=(\d+\.\d{3}) rid=([a-f0-9]{32}) sn=([^\s="]*) sp=(\d+) peer=([^\s="]+) us=([^="\r\n]+) uct=([^="\r\n]+) urt=([^="\r\n]+) ua=([^"\r\n]+)$/;

export function parseAccessSuffix(line: string) {
  const prefix = /^(?:[^"]*"[^"]*"){4}/.exec(line);
  const fields = prefix && SUFFIX.exec(line.slice(prefix[0].length));
  if (!fields) return null;
  const [, rt, rid, sn, sp, peer, us, uct, urt, ua] = fields as unknown as [
    string, string, string, string, string, string, string, string, string, string,
  ];
  const port = Number(sp);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const optional = (value: string) => value === "-" ? null : value;
  return { rt, rid, sn, sp: port, peer: optional(peer), us: optional(us),
    uct: optional(uct), urt: optional(urt), ua: optional(ua) };
}
