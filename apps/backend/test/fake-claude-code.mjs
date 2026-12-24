// A stand-in for the `claude` CLI (tests never run the real one: it would spend the developer's subscription).
// Behaves like `claude --print --output-format json`: reads the prompt from stdin, prints one JSON envelope.
// Every call is appended to FAKE_CLAUDE_LOG (args, prompt, whether an Anthropic key leaked into its environment).
// FAKE_CLAUDE_MODE: limit | login | nosvg | (unset = answer).
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('9.9.9 (Claude Code fake)\n');
  process.exit(0);
}

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  const system = args[args.indexOf('--system-prompt') + 1] ?? '';
  if (process.env.FAKE_CLAUDE_LOG) {
    appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({
      args, stdin, cwd: process.cwd(),
      anthropicEnv: Object.keys(process.env).filter((k) => k.startsWith('ANTHROPIC_')),
      maxOut: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS ?? null,
    }) + '\n');
  }
  const usage = { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0 };
  const mode = process.env.FAKE_CLAUDE_MODE;
  if (mode === 'limit') {
    process.stdout.write(JSON.stringify({ is_error: true, result: 'Claude AI usage limit reached|1767225600', usage }));
    process.exit(1);
  }
  if (mode === 'login') {
    process.stderr.write('Invalid API key · Please run /login\n');
    process.exit(1);
  }
  let result;
  if (/SVG/.test(system)) {
    result = mode === 'nosvg'
      ? 'Sorry, I would rather describe it in words.'
      : 'Here is the drawing:\n<svg viewBox="0 0 108 192" width="999" onload="alert(1)"><script>alert(2)</script>'
        + '<defs><linearGradient id="g"><stop offset="0" stop-color="#123"/><stop offset="1" stop-color="#f80"/></linearGradient></defs>'
        + '<rect width="108" height="192" fill="url(#g)"/><circle cx="54" cy="90" r="20" fill="#fc6" style="fill:url(http://evil.test/x)"/>'
        + '<foreignObject><div>hi</div></foreignObject><image href="http://evil.test/p.png"/><use href="#g"/></svg>';
  } else {
    result = '```json\n' + JSON.stringify({ ok: true, echo: stdin.slice(0, 20) }) + '\n```';
  }
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result, total_cost_usd: 0.001, usage }));
});
