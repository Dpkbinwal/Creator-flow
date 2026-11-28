/** docs/25: the MJML email renderer and template validation (no database). */
import {
  buildEmail, DEFAULT_EMAIL_LAYOUT, EMAIL_TEMPLATES, emailTemplateDef, renderEmail as render, sampleVars, validateEmailContent,
  type EmailContent, type EmailVars,
} from '@cf/shared';
import { compileMjml } from '../src/modules/notifications/public';

const renderEmail = (c: EmailContent, v: EmailVars) => render(c, v, DEFAULT_EMAIL_LAYOUT, compileMjml);

describe('email templates (docs/25)', () => {
  it('every built-in default is valid and compiles to HTML + text with its sample data', async () => {
    for (const d of EMAIL_TEMPLATES) {
      expect(validateEmailContent(d, d.defaults)).toEqual([]);
      const r = await renderEmail(d.defaults, sampleVars(d));
      expect(r.html).toMatch(/^<!doctype html>/i);
      expect(r.html).not.toContain('<mj-'); // every MJML tag compiled
      expect(r.text.length).toBeGreaterThan(0);
      expect(r.subject).not.toMatch(/\{\{/);
      expect(Buffer.byteLength(r.html)).toBeLessThan(100_000); // Gmail clips at ~102 KB
    }
  });

  it('escapes values, so a name cannot inject markup', async () => {
    const c: EmailContent = { subject: 'Hi {{n}}', preheader: '', blocks: [{ type: 'paragraph', text: 'Hi **{{n}}**' }] };
    const b = buildEmail(c, { n: '<img src=x onerror=alert(1)>' });
    expect(b.mjml).not.toContain('<img src=x');
    expect((await renderEmail(c, { n: '<img src=x onerror=alert(1)>' })).html).not.toContain('<img src=x');
  });

  it('plural, sections and conditional blocks', async () => {
    const c: EmailContent = { subject: '{{n|plural:video}}{{#late}}, {{late}} late{{/late}}', preheader: '', blocks: [{ type: 'paragraph', text: 'x' }, { type: 'callout', tone: 'info', text: 'NOTE {{m}}', if: 'm' }] };
    expect(buildEmail(c, { n: 1, late: 2 }).subject).toBe('1 video, 2 late');
    expect(buildEmail(c, { n: 3, late: '' }).subject).toBe('3 videos');
    expect(buildEmail(c, { n: 3 }).text).not.toContain('NOTE');
    expect(buildEmail(c, { n: 3, m: 'hey' }).text).toContain('NOTE hey');
  });

  it('only http(s) links become buttons', () => {
    const c: EmailContent = { subject: 's', preheader: '', blocks: [{ type: 'button', label: 'Go', url: '{{u}}' }] };
    expect(buildEmail(c, { u: 'javascript:alert(1)' }).mjml).toContain('href="#"');
  });

  it('blocks publishing without the sign-in link, or with an unknown variable', () => {
    const d = emailTemplateDef('auth.reset_password')!;
    const noLink: EmailContent = { ...d.defaults, blocks: d.defaults.blocks.filter((b) => b.type !== 'button') };
    expect(validateEmailContent(d, noLink).join(' ')).toMatch(/\{\{link\}\} must be used/);
    expect(validateEmailContent(d, { ...d.defaults, subject: 'Hi {{nope}}' })).toContain('Unknown variable {{nope}}.');
  });
});
