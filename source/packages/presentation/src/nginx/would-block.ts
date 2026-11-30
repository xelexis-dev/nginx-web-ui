type Address = { bits: number; value: bigint };

function addressOf(text: string): Address | null {
  if (/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/.test(text)) {
    const octets = text.split(".").map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    return { bits: 32, value: octets.reduce((value, octet) => (value << 8n) | BigInt(octet), 0n) };
  }
  if (!text.includes(":") || !/^[\da-f:.]+$/i.test(text)) return null;
  let canonical: string;
  try {
    canonical = new URL(`http://[${text}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const [head = "", tail] = canonical.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const words = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return { bits: 128, value: words.reduce((value, word) => (value << 16n) | BigInt(`0x${word}`), 0n) };
}

function networkOf(entry: string) {
  const [address = "", prefix, ...remaining] = entry.split("/");
  const parsed = addressOf(address);
  if (!parsed || remaining.length || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) return null;
  const bits = prefix === undefined ? parsed.bits : Number(prefix);
  if (bits > parsed.bits) return null;
  const shift = BigInt(parsed.bits - bits);
  return { bits: parsed.bits, masked: parsed.value >> shift, shift };
}

export function wouldBlock(
  addresses: readonly string[],
  { mode, entries }: { mode: "" | "whitelist" | "blacklist"; entries: readonly string[] },
): string[] {
  if (!mode || entries.length === 0) return [];
  const networks = entries.map(networkOf);
  if (networks.some((network) => network === null)) return [];
  const whitelist = mode === "whitelist";
  // Nginx uses IPv4 rules for an IPv4-mapped socket address when there are any.
  // The renderer's final "deny all" creates IPv4 rules even for IPv6-only allow lists.
  const hasIpv4Rules = whitelist || networks.some((network) => network?.bits === 32);
  return addresses.filter((address) => {
    let parsed = addressOf(address);
    if (!parsed) return false;
    if (parsed.bits === 128 && parsed.value >> 32n === 0xffffn && hasIpv4Rules) {
      parsed = { bits: 32, value: parsed.value & 0xffffffffn };
    }
    const { bits, value } = parsed;
    const matches = networks.some((network) => network?.bits === bits
      && value >> network.shift === network.masked);
    return whitelist ? !matches : matches;
  });
}
