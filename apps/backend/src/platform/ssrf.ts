// SSRF protection for webhook destinations (docs/29 §6.4). A URL must be https (http only when private addresses
// are allowed, i.e. tests / on-prem), and its host must resolve ONLY to public addresses. The check runs when the
// endpoint is saved and again at every send; the send connects to the exact address that was checked (pinned
// lookup), so a DNS answer that changes between check and connect (rebinding) cannot reach an internal service.
import { lookup } from 'dns/promises';
import { BlockList, isIP } from 'net';

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]] as const) blocked.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (!v) return false;
  if (v === 6) {
    // Canonical form (the URL parser writes ::ffff:127.0.0.1 as ::ffff:7f00:1), then unwrap IPv4-mapped and refuse
    // IPv4-compatible / unspecified (::/96) outright.
    const c = new URL(`http://[${ip}]/`).hostname.slice(1, -1).toLowerCase();
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(c);
    if (mapped) {
      const n = (parseInt(mapped[1]!, 16) << 16) | parseInt(mapped[2]!, 16);
      return isPublicAddress([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
    }
    if (/^::([0-9a-f]{1,4}(:[0-9a-f]{1,4})?)?$/.test(c)) return false;
  }
  return !blocked.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

export interface Target { url: URL; address: string; family: 4 | 6 }

/** Validates a destination and returns the address to connect to. Throws a readable Error when it is not allowed. */
export async function resolveTarget(raw: string, allowPrivate: boolean): Promise<Target> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Enter a full URL, e.g. https://example.com/hooks/creatorflow'); }
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) throw new Error('The URL must start with https://');
  if (url.username || url.password) throw new Error('Put credentials in your receiver, not in the URL.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host, family: isIP(host) as 4 | 6 }] : await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!addrs.length) throw new Error(`${host} does not resolve.`);
  if (!allowPrivate && addrs.some((a) => !isPublicAddress(a.address))) throw new Error(`${host} points to a private or internal address; webhooks only go to public internet addresses.`);
  const a = addrs[0]!;
  return { url, address: a.address, family: a.family === 6 ? 6 : 4 };
}
