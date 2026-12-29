import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';

/**
 * `ping` times same-origin HTTPS requests. A browser cannot send ICMP, so this is
 * labelled honestly and never shows a TTL. The service worker skips its cache for
 * requests carrying the `xz-ping` query parameter, so the number is not cache time.
 */
export default {
  async run(ctx: Ctx): Promise<number> {
    const c = typeof ctx.args.flags.c === 'number' ? Math.max(1, Math.min(20, Math.floor(ctx.args.flags.c))) : 4;
    const w = typeof ctx.args.flags.w === 'number' ? Math.max(100, Math.floor(ctx.args.flags.w)) : 2000;
    const origin = typeof location !== 'undefined' ? location.origin : '';
    if (!origin || origin === 'null') {
      throw new CliError("There's no web address to time here (XZvac was opened from a local file).");
    }
    ctx.out(`\nTiming HTTPS requests to ${origin} (not an ICMP ping):\n`);
    const times: number[] = [];
    let received = 0;
    for (let i = 0; i < c; i++) {
      if (ctx.signal.aborted) break;
      const url = `${origin}/?xz-ping=${Date.now()}-${i}-${Math.random().toString(36).slice(2)}`;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), w);
      const t0 = performance.now();
      try {
        const res = await fetch(url, { cache: 'no-store', signal: ctl.signal, credentials: 'same-origin' });
        const ms = performance.now() - t0;
        // Drain a byte so the timing includes the response, not just the headers.
        await res.arrayBuffer().catch(() => undefined);
        clearTimeout(timer);
        if (res.ok) {
          times.push(ms);
          received++;
          ctx.out(`Reply: status=${res.status} time=${Math.max(0, Math.round(ms))}ms\n`);
        } else {
          ctx.out(`Failed: status=${res.status} time=${Math.max(0, Math.round(ms))}ms\n`);
        }
      } catch {
        clearTimeout(timer);
        const msg = ctx.signal.aborted ? 'Cancelled.' : 'Request timed out.';
        ctx.out(`Failed: ${msg}\n`);
        if (ctx.signal.aborted) break;
      }
    }
    const sent = c;
    const lost = sent - received;
    const pct = sent > 0 ? Math.round((lost / sent) * 100) : 0;
    ctx.out(`\nSent = ${sent}, Received = ${received}, Lost = ${lost} (${pct}% loss)\n`);
    if (times.length) {
      const min = Math.min(...times);
      const max = Math.max(...times);
      const avg = times.reduce((a, b) => a + b, 0) / times.length;
      ctx.out(`Minimum = ${Math.round(min)}ms, Maximum = ${Math.round(max)}ms, Average = ${Math.round(avg)}ms\n`);
    }
    return received > 0 ? 0 : 1;
  },
};
