export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  at: number;
  level: LogLevel;
  msg: string;
}

const RING_MAX = 500;
const ring: LogEntry[] = [];

export function addLog(level: LogLevel, msg: string): void {
  ring.push({ at: Date.now(), level, msg: msg.replace(/[\r\n]+/g, ' ').slice(0, 500) });
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
}

export function logError(e: unknown, context = ''): void {
  const err = e as Error;
  const text = `${context ? context + ': ' : ''}${err?.name ?? 'Error'}: ${err?.message ?? String(e)}`;
  addLog('error', text);
  // Never include file contents. Stack stays in the developer console only.
  console.error('[xzvac]', context, e);
}

export function logEntries(min: LogLevel = 'info'): LogEntry[] {
  const order: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
  const minN = order[min];
  return ring.filter((e) => order[e.level] >= minN);
}

export function clearLog(): void {
  ring.length = 0;
}

export function allLogText(): string {
  return ring.map((e) => `${new Date(e.at).toISOString()} [${e.level}] ${e.msg}`).join('\n');
}
