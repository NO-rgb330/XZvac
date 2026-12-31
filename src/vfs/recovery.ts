import { decode } from './journal';
import type { Inode, JournalRecord } from './types';

export interface ReplayPlan {
  puts: Inode[];
  dels: string[];
  lastSeq: number;
  records: number;
  files: number;
}

/** Pure part of recovery, so it can be unit-tested without IndexedDB. Idempotent. */
export function planReplay(journal: Uint8Array, lastApplied: number): ReplayPlan {
  return planReplayRecords(decode(journal), lastApplied);
}

/** Same as planReplay, for callers that already decoded the journal. */
export function planReplayRecords(all: JournalRecord[], lastApplied: number): ReplayPlan {
  const pending = all.filter((r) => r.seq > lastApplied).sort((a, b) => a.seq - b.seq);
  const puts = new Map<string, Inode>();
  const dels = new Set<string>();
  for (const rec of pending) {
    for (const op of rec.ops) {
      if (op.op === 'put') {
        puts.set(op.node.id, op.node);
        dels.delete(op.node.id);
      } else {
        puts.delete(op.id);
        dels.add(op.id);
      }
    }
  }
  const touchedFiles = new Set<string>();
  for (const rec of pending) {
    for (const op of rec.ops) {
      if (op.op === 'put' && op.node.type === 'file') touchedFiles.add(op.node.id);
      else if (op.op === 'del') touchedFiles.delete(op.id);
    }
  }
  return {
    puts: [...puts.values()],
    dels: [...dels],
    lastSeq: pending.at(-1)?.seq ?? lastApplied,
    records: pending.length,
    files: touchedFiles.size,
  };
}

export interface CommitDb {
  commit(puts: Inode[], deletes: string[], lastSeq: number): Promise<void>;
}

/** Apply the pending journal records to durable metadata. Running twice gives the same result. */
export async function replay(db: CommitDb, journal: Uint8Array, lastApplied: number): Promise<number> {
  const plan = planReplay(journal, lastApplied);
  if (!plan.records) return 0;
  await db.commit(plan.puts, plan.dels, plan.lastSeq);
  return plan.files;
}

export function maxSeq(records: JournalRecord[]): number {
  return records.reduce((m, r) => Math.max(m, r.seq), 0);
}
