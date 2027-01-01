import type { Ctx } from '../../shell/context';
import { CliError } from '../../shell/errors';
import { sanitize } from '../../shell/format';
import { requireFile } from '../helpers';
import { BlobSource } from '../../hex/source';
import { scanSignatures } from '../../hex/signatures/scan';
import { parseCustomSignatureText } from '../../hex/signatures/custom';
import type { Signature } from '../../hex/signatures/types';
import { formatFindingLine } from '../../hex/terminal';

const DISPLAY_LIMIT = 2000;

export default {
  async run(ctx: Ctx): Promise<number> {
    const rest = ctx.args.rest;
    if (rest.length < 1) throw new CliError('Say which file: scan [--all] firmware.bin');
    if (rest.length > 1) throw new CliError('Use: scan [--all] <file>');
    const { node } = requireFile(ctx, rest[0]!);
    const file = await ctx.vfs.openBlob(node);
    const all = ctx.args.flags.all === true;
    const json = ctx.args.flags.json === true;
    let lastProgress = 0;
    let res;
    let extraSignatures: Signature[] = [];
    const sigNode = ctx.vfs.tree.lookup('/home/user/hex-signatures.json');
    if (sigNode?.type === 'file') {
      try {
        const text = await (await ctx.vfs.openBlob(sigNode)).text();
        const parsed = parseCustomSignatureText(text);
        if (parsed.ok) extraSignatures = parsed.signatures;
        else if (!json) ctx.err(`Note: hex-signatures.json is invalid (${parsed.error}). Using built-in signatures only.\n`);
      } catch {
        /* unreadable signature file: ignore custom signatures */
      }
    }
    try {
      res = await scanSignatures(new BlobSource(file), {
        ...(extraSignatures.length ? { extraSignatures } : {}),
        cancelled: () => ctx.signal.aborted,
        onProgress: (done, total) => {
          if (total < 1024 * 1024) return;
          const now = Date.now();
          if (done >= total || now - lastProgress >= 100) {
            lastProgress = now;
            ctx.ui.progress(0, done, total, 'Scanning');
          }
        },
      });
    } finally {
      ctx.ui.progress(0, -1, 0, '');
    }
    if (ctx.signal.aborted) throw new DOMException('Cancelled.', 'AbortError');
    const shown = all ? res.findings : res.findings.filter((f) => f.confidence !== 'low');
    const hiddenLow = res.findings.length - shown.length;
    if (json) {
      const payload = {
        file: node.name,
        size: file.size,
        scanned: res.scanned,
        truncated: res.truncated,
        hiddenLow,
        findings: shown.map((f) => ({
          offset: f.offset,
          ...(f.length !== undefined ? { length: f.length } : {}),
          type: f.type,
          confidence: f.confidence,
          reasons: f.reasons,
          meta: f.meta,
        })),
      };
      ctx.out(JSON.stringify(payload, null, 2) + '\n');
      return 0;
    }
    if (!shown.length) {
      ctx.out(
        `No findings in ${node.name}.` +
          (hiddenLow ? ` (${hiddenLow} low-confidence match${hiddenLow === 1 ? '' : 'es'} hidden; use scan --all to show them.)` : '') +
          '\n',
      );
      return 0;
    }
    const lines = shown.slice(0, DISPLAY_LIMIT).map((f) => sanitize(formatFindingLine(f)));
    ctx.out(`Found ${shown.length} finding${shown.length === 1 ? '' : 's'} in ${node.name}:\n`);
    ctx.out(lines.join('\n') + '\n');
    if (shown.length > DISPLAY_LIMIT) {
      ctx.out(`... ${shown.length - DISPLAY_LIMIT} more finding(s); open the Findings drawer in the Hex Analyser for the full list.\n`);
    }
    if (hiddenLow) ctx.out(`(${hiddenLow} low-confidence match${hiddenLow === 1 ? '' : 'es'} hidden; use scan --all to show them.)\n`);
    if (res.truncated) ctx.out('(scan reached the 10,000 finding limit; results may be incomplete.)\n');
    return 0;
  },
};
