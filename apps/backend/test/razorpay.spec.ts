/**
 * F3: real payments with Razorpay Payment Links. A local fake of the Razorpay API stands in for api.razorpay.com
 * (RAZORPAY_API_URL). Covers: the docs' signature test vector; checkout creates a link for the right amount/currency;
 * a tampered browser return is refused; a valid return applies the plan once; the webhook (raw-body HMAC) applies a
 * payment the browser never returned from, idempotently, refusing bad signatures and wrong amounts; renewals issue an
 * open invoice that "Pay now" settles by link.
 */
import { createHmac, randomUUID } from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';

jest.setTimeout(120_000);
const KEY_SECRET = 'secret_test_abc123';
const WEBHOOK_SECRET = 'whsec_test_xyz789';
const FX = 84;
const sign = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');

describe('signatures (Razorpay docs test vector)', () => {
  it('the browser-return signature is HMAC-SHA256(key_secret, "link|reference|status|payment")', async () => {
    const { RazorpayPayments } = await import('../src/modules/billing/internal/razorpay');
    const rp = new RazorpayPayments({ keyId: 'k', keySecret: 'EnLs21M47BllR3X8PSFtjtbd', currency: 'USD', apiUrl: 'http://x', webhookSecret: WEBHOOK_SECRET });
    const q = { razorpay_payment_link_id: 'plink_IH3cNucfVEgV68', razorpay_payment_link_reference_id: 'TSsd1989', razorpay_payment_link_status: 'paid', razorpay_payment_id: 'pay_IH3d0ara9bSsjQ', razorpay_signature: '07ae18789e35093e51d0a491eb9922646f3f82773547e5b0f67ee3f2d3bf7d5b' };
    expect(rp.verifyReturn(q)).toMatchObject({ valid: true, paid: true, paymentId: 'pay_IH3d0ara9bSsjQ', reference: 'TSsd1989' });
    expect(rp.verifyReturn({ ...q, razorpay_payment_link_status: 'partially_paid' }).valid).toBe(false);
    const body = Buffer.from('{"event":"payment_link.paid"}');
    expect(rp.verifyWebhook(body, sign(WEBHOOK_SECRET, body))).toBe(true);
    expect(rp.verifyWebhook(body, sign('other', body))).toBe(false);
    expect(rp.verifyWebhook(body, undefined)).toBe(false);
  });
});

describe('Razorpay checkout through the app', () => {
  const links: { auth: string | undefined; body: Record<string, unknown>; id: string }[] = [];
  let server: http.Server;
  let app: import('@nestjs/common').INestApplication;
  let prisma: import('@prisma/client').PrismaClient;
  let billing: { renew: (now?: Date, ws?: string) => Promise<number> };
  let agent: import('supertest').Agent;
  let request: typeof import('supertest');
  let csrf = '';
  let ws = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (req.method === 'POST' && req.url?.startsWith('/v1/payment_links')) {
          const body = JSON.parse(raw) as Record<string, unknown>;
          const id = `plink_${links.length + 1}`;
          links.push({ auth: req.headers.authorization, body, id });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id, short_url: `https://rzp.io/i/${id}`, status: 'created', reference_id: body.reference_id, amount: body.amount, currency: body.currency }));
          return;
        }
        res.writeHead(404); res.end('{}');
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    Object.assign(process.env, {
      RAZORPAY_KEY_ID: 'rzp_test_key', RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
      RAZORPAY_CURRENCY: 'INR', RAZORPAY_FX_INR_PER_USD: String(FX), RAZORPAY_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
    jest.resetModules();
    const { Test } = await import('@nestjs/testing');
    const { AppModule } = await import('../src/app.module');
    const { configureHttp } = await import('../src/bootstrap');
    const { hashPassword } = await import('../src/modules/auth/public');
    const { BillingService } = await import('../src/modules/billing/public');
    const { PrismaClient } = await import('@prisma/client');
    request = (await import('supertest')).default as unknown as typeof import('supertest');
    prisma = new PrismaClient();
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication({ logger: false, rawBody: true });
    configureHttp(app);
    await app.init();
    billing = app.get(BillingService) as unknown as typeof billing;
    ws = (await prisma.workspace.create({ data: { name: 'Rupee Studio' } })).id;
    const email = `rzp-${Date.now()}@test.local`;
    const u = await prisma.user.create({ data: { email, name: 'Ravi', passwordHash: await hashPassword('correct horse battery staple'), emailVerifiedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws, userId: u.id, role: 'owner' } });
    agent = (request as unknown as (a: unknown) => unknown) as never;
    agent = (await import('supertest')).default.agent(app.getHttpServer());
    const r = await agent.post('/api/v1/auth/login').set('X-Forwarded-For', '10.88.1.1').send({ email, password: 'correct horse battery staple' });
    csrf = r.body.csrfToken;
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    await new Promise<void>((ok) => server.close(() => ok()));
    for (const k of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RAZORPAY_CURRENCY', 'RAZORPAY_FX_INR_PER_USD', 'RAZORPAY_API_URL']) delete process.env[k];
  });

  const ret = (token: string, linkId: string, status: string, paymentId: string, secret = KEY_SECRET) =>
    `/api/v1/billing/checkout/return?session=${token}&razorpay_payment_id=${paymentId}&razorpay_payment_link_id=${linkId}&razorpay_payment_link_reference_id=${token}&razorpay_payment_link_status=${status}&razorpay_signature=${sign(secret, `${linkId}|${token}|${status}|${paymentId}`)}`;
  const webhook = (payload: object, secret = WEBHOOK_SECRET) => {
    const raw = Buffer.from(JSON.stringify(payload));
    return request(app.getHttpServer()).post('/api/v1/billing/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sign(secret, raw)).send(raw.toString('utf8')); // the exact bytes that were signed
  };
  const paidEvent = (token: string, linkId: string, paymentId: string, amount: number) => ({
    entity: 'event', event: 'payment_link.paid', contains: ['payment_link', 'order', 'payment'],
    payload: { payment_link: { entity: { id: linkId, reference_id: token, status: 'paid', amount, currency: 'INR' } }, payment: { entity: { id: paymentId, amount, currency: 'INR', status: 'captured' } } },
  });

  it('Billing reports Razorpay; checkout creates a payment link for the plan in INR and redirects to it', async () => {
    const s = await agent.get('/api/v1/billing');
    expect(s.body).toMatchObject({ payments: 'live', provider: 'razorpay', subscription: { status: 'trialing' } });
    const c = await agent.post('/api/v1/billing/checkout').set('X-CSRF-Token', csrf).send({ mode: 'plan', planId: 'starter' });
    expect(c.status).toBe(200);
    const link = links.at(-1)!;
    expect(c.body.url).toBe(`https://rzp.io/i/${link.id}`);
    expect(link.auth).toBe(`Basic ${Buffer.from(`rzp_test_key:${KEY_SECRET}`).toString('base64')}`);
    expect(link.body).toMatchObject({
      amount: 29 * FX * 100, currency: 'INR', accept_partial: false, callback_method: 'get',
      customer: { name: 'Ravi' }, notify: { sms: false, email: false },
      description: expect.stringMatching(/^CreatorFlow: Starter plan, /),
    });
    expect(String(link.body.callback_url)).toMatch(new RegExp(`/api/v1/billing/checkout/return\\?session=${link.body.reference_id}$`));
    expect(Number(link.body.expire_by)).toBeGreaterThan(Date.now() / 1000 + 23 * 3600);
  });

  it('a tampered return is refused; a valid one applies the plan once (and again is harmless)', async () => {
    const link = links.at(-1)!;
    const token = String(link.body.reference_id);
    const bad = await agent.get(ret(token, link.id, 'paid', 'pay_A', 'wrong-secret'));
    expect(bad.headers.location).toBe('/billing?checkout=declined');
    expect(await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } })).toMatchObject({ status: 'trialing' });
    const ok = await agent.get(ret(token, link.id, 'paid', 'pay_A'));
    expect(ok.headers.location).toMatch(/^\/billing\?checkout=paid&invoice=[0-9a-f-]{36}$/);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } })).toMatchObject({ planId: 'starter', status: 'active' });
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { idempotencyKey: `checkout:${token}` } });
    expect(inv).toMatchObject({ status: 'paid', paymentRef: 'pay_A', pmBrand: 'Razorpay', simulated: false });
    expect(Number(inv.total)).toBe(29);
    const again = await agent.get(ret(token, link.id, 'paid', 'pay_A'));
    expect(again.headers.location).toBe(`/billing?checkout=paid&invoice=${inv.id}`);
    expect(await prisma.invoice.count({ where: { workspaceId: ws } })).toBe(1);
  });

  it('webhook: applies a payment the browser never returned from, once; bad signatures and wrong amounts are refused', async () => {
    await agent.post('/api/v1/billing/checkout').set('X-CSRF-Token', csrf).send({ mode: 'plan', planId: 'agency' });
    const link = links.at(-1)!;
    const token = String(link.body.reference_id);
    const amount = Number(link.body.amount);
    expect(amount).toBeGreaterThan(0); // prorated upgrade Starter → Agency, in paise
    const badSig = await webhook(paidEvent(token, link.id, 'pay_B', amount), 'wrong');
    expect(badSig.status).toBe(400);
    const wrong = await webhook(paidEvent(token, link.id, 'pay_B', amount - 100));
    expect(wrong.body).toMatchObject({ ok: true, applied: 'declined' });
    // The mismatch consumed nothing it should not: a fresh checkout is needed. Start again and pay correctly.
    await agent.post('/api/v1/billing/checkout').set('X-CSRF-Token', csrf).send({ mode: 'plan', planId: 'agency' });
    const l2 = links.at(-1)!;
    const t2 = String(l2.body.reference_id);
    const okHook = await webhook(paidEvent(t2, l2.id, 'pay_C', Number(l2.body.amount)));
    expect(okHook.body).toMatchObject({ ok: true, applied: 'paid' });
    expect((await webhook(paidEvent(t2, l2.id, 'pay_C', Number(l2.body.amount)))).body).toMatchObject({ applied: 'paid' }); // duplicate delivery
    expect(await prisma.invoice.count({ where: { idempotencyKey: `checkout:${t2}` } })).toBe(1);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } })).toMatchObject({ planId: 'agency', status: 'active' });
    expect(await prisma.auditLog.findFirst({ where: { workspaceId: ws, action: 'billing.amount_mismatch' } })).toBeTruthy();
    // An unrelated event is acknowledged and ignored.
    expect((await webhook({ event: 'payment_link.expired', payload: {} })).body).toMatchObject({ applied: 'ignored' });
  });

  it('renewal issues an open invoice to pay by link; "Pay now" settles it and the workspace is active again', async () => {
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } });
    await billing.renew(new Date(sub.periodEnd.getTime() + 1000), ws);
    const s1 = await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } });
    expect(s1.status).toBe('past_due');
    const open = await prisma.invoice.findFirstOrThrow({ where: { workspaceId: ws, kind: 'renewal' } });
    expect(open).toMatchObject({ status: 'open', failureReason: 'Awaiting payment by link.' });
    const alert = await prisma.alert.findUnique({ where: { dedupeKey: `billing:payment:${ws}` } });
    expect(alert).toMatchObject({ title: 'Invoice due' });
    const pay = await agent.post('/api/v1/billing/checkout').set('X-CSRF-Token', csrf).send({ mode: 'card' });
    expect(pay.status).toBe(200);
    const link = links.at(-1)!;
    expect(link.body).toMatchObject({ amount: Number(open.total) * FX * 100, description: `CreatorFlow invoice ${open.number}` });
    const done = await agent.get(ret(String(link.body.reference_id), link.id, 'paid', 'pay_D'));
    expect(done.headers.location).toMatch(/checkout=paid/);
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: open.id } })).toMatchObject({ status: 'paid', paymentRef: 'pay_D' });
    expect((await prisma.subscription.findUniqueOrThrow({ where: { workspaceId: ws } })).status).toBe('active');
    expect((await prisma.alert.findUnique({ where: { dedupeKey: `billing:payment:${ws}` } }))!.resolvedAt).not.toBeNull();
    // Nothing left to pay.
    expect((await agent.post('/api/v1/billing/checkout').set('X-CSRF-Token', csrf).send({ mode: 'card' })).status).toBe(409);
    void randomUUID;
  });
});
