/**
 * docs/35 G43: a source that cannot be read shows a sentence a person can act on, never a raw socket, TLS or parser
 * error ("connect ECONNREFUSED 203.0.113.9:443"). The raw text still goes to the logs. Messages we wrote ourselves
 * (robots.txt, "The site answered 404.", "does not resolve") are already plain and pass through.
 */
const RULES: { test: RegExp; text: string }[] = [
  { test: /ECONNREFUSED/i, text: 'The site refused the connection. It may be down; we try again later.' },
  { test: /ECONNRESET|socket hang up|EPIPE/i, text: 'The site closed the connection before answering. We try again later.' },
  { test: /EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL/i, text: 'The site cannot be reached from here right now. We try again later.' },
  { test: /EAI_AGAIN/i, text: 'The site’s address could not be looked up right now. We try again later.' },
  { test: /ENOTFOUND/i, text: 'The site’s address does not exist. Check the URL.' },
  {
    test: /CERT_|certificate|self[- ]signed|altnames|SSL|TLS|EPROTO/i,
    text: 'The site’s security certificate is not valid (expired, self-signed or issued for another address), so it was not read.',
  },
  { test: /HPE_|Parse Error|Invalid character|Unexpected (end|close|token)|Non-whitespace|Unclosed|Attribute without value|malformed/i, text: 'The site answered with something that could not be read as a page or a feed.' },
  { test: /Z_DATA_ERROR|incorrect header check|unexpected end of file/i, text: 'The site sent a damaged or unreadable response. We try again later.' },
  { test: /ETIMEDOUT|ESOCKETTIMEDOUT|no answer within|timed? ?out/i, text: 'The site took too long to answer. We try again later.' },
];

/** Our own sentences start with a capital letter and read as prose; raw errors are codes or lower-case library text. */
const PLAIN = /^(The |This |Could not |Enter a |Put credentials|Too many redirects)|does not resolve\.$|private or internal address/;

export function plainFetchError(e: unknown): string {
  const msg = (e as { message?: string })?.message ?? String(e);
  const code = (e as { code?: string })?.code ?? '';
  if (PLAIN.test(msg) && !RULES.some((r) => r.test.test(code))) return msg;
  for (const r of RULES) if (r.test.test(code) || r.test.test(msg)) return r.text;
  return 'The source could not be read. We try again later.';
}
