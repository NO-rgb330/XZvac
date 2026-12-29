import type { Ctx } from '../shell/context';
import { formatMB, memoryMB } from '../boot/idle';

interface ChromeMemory {
  usedJSHeapSize?: number;
  totalJSHeapSize?: number;
  jsHeapSizeLimit?: number;
}

export default {
  async run(ctx: Ctx): Promise<number> {
    const lines: string[] = [];
    const client = await ctx.ui.getPerf();
    lines.push(
      `  Page and workers   ${client.memoryMB !== undefined ? formatMB(client.memoryMB) + ' (measureUserAgentSpecificMemory, last sample)' : 'not measured yet (it is sampled in the background)'}`,
    );
    const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
    if (isolated) {
      const here = await memoryMB();
      lines.push(`  Core worker        ${here !== undefined ? formatMB(here) + ' (this worker only)' : 'not available in this context'}`);
    } else {
      lines.push('  Core worker        unavailable: the page is not cross-origin isolated');
    }
    const chromeMem = (performance as Performance & { memory?: ChromeMemory }).memory;
    if (chromeMem && typeof chromeMem.usedJSHeapSize === 'number') {
      const used = chromeMem.usedJSHeapSize / 1024 ** 2;
      lines.push(`  Core JS heap       ${formatMB(used)} used (performance.memory, rounded by Chrome)`);
      if (typeof chromeMem.jsHeapSizeLimit === 'number') {
        lines.push(`  Core heap limit    ${formatMB(chromeMem.jsHeapSizeLimit / 1024 ** 2)}`);
      }
    }
    lines.push('');
    lines.push('  Idle target        under 70 MB for the page and its workers, 30 s after the last command.');
    lines.push('  Task Manager       Chrome shows a larger number there: it includes the browser\'s own process and GPU memory.');
    ctx.out(lines.join('\n') + '\n');
    return 0;
  },
};
