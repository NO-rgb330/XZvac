import type { Ctx } from '../shell/context';
import { sanitize } from '../shell/format';

interface NetInfo {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
  type?: string;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const online = typeof navigator.onLine === 'boolean' ? navigator.onLine : undefined;
    const conn = (navigator as unknown as { connection?: NetInfo }).connection;
    const lines: string[] = [];
    lines.push(`Online        ${online === undefined ? 'unknown (this browser does not say)' : online ? 'yes' : 'no'}`);
    if (conn) {
      if (conn.effectiveType) lines.push(`Connection    ${sanitize(String(conn.effectiveType))}${conn.saveData ? ' (data saver on)' : ''}`);
      if (typeof conn.downlink === 'number') lines.push(`Downlink      about ${conn.downlink} Mb/s (browser estimate)`);
      if (typeof conn.rtt === 'number') lines.push(`Round trip    about ${conn.rtt} ms (browser estimate)`);
      if (conn.type) lines.push(`Network type  ${sanitize(String(conn.type))}`);
    } else {
      lines.push('Connection    the Network Information API is not available here');
    }
    lines.push('Note          XZvac itself works offline; nothing is uploaded.');
    ctx.out(lines.join('\n') + '\n');
    return 0;
  },
};
