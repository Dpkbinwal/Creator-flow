// MJML -> HTML for outgoing email (docs/25). MJML 5 compiles asynchronously; "soft" validation never blocks a send.
import type { MjmlCompiler } from '@cf/shared';
import { logger } from '../../../platform/logger';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const mjmlMod = require('mjml') as { default?: Mjml2Html } & Mjml2Html;
type Mjml2Html = (mjml: string, opts?: Record<string, unknown>) => Promise<{ html: string; errors: { formattedMessage?: string; message?: string }[] }> | { html: string; errors: unknown[] };
const mjml2html: Mjml2Html = mjmlMod.default ?? mjmlMod;

export const compileMjml: MjmlCompiler = async (src) => {
  const r = await mjml2html(src, { validationLevel: 'soft', keepComments: false });
  if (r.errors?.length) logger.warn({ errors: (r.errors as { message?: string }[]).slice(0, 3).map((e) => e.message) }, 'mjml warnings');
  return r.html;
};
