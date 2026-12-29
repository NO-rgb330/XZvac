import { describe, expect, it } from 'vitest';
import {
  decode,
  encode,
  encodeAll,
  planReplay,
  replay,
  maxSeq,
  type CommitDb,
} from './journal-imports';
import type { Inode, JournalRecord } from '../../src/vfs/types';

function file(id: string, name: string, blobId = `b-${id}`, parentId = 'root'): Inode {
  return {
    id,
    parentId,
    name,
    type: 'file',
    size: 3,
    mime: 'text/plain',
    createdAt: 1,
    modifiedAt: 1,
    blobId,
    compressed: false,
  };
}

const rec = (seq: number, ops: JournalRecord['ops']): JournalRecord => ({ seq, ts: 1000 + seq, ops });

describe('journal encoding', () => {
  it('round-trips records and is tolerant of an empty log', () => {
    const records = [
      rec(1, [{ op: 'put', node: file('a', 'a.txt') }]),
      rec(2, [{ op: 'del', id: 'a' }]),
    ];
    const bytes = encodeAll(records.map((r) => encode(r)));
    expect(decode(bytes)).toEqual(records);
    expect(decode(new Uint8Array(0))).toEqual([]);
  });

  it('writes one CRC32-prefixed JSON line per record', () => {
    const bytes = encode(rec(7, [{ op: 'put', node: file('x', 'x.txt') }]));
    const text = new TextDecoder().decode(bytes);
    expect(text).toMatch(/^[0-9a-f]{8} \{.*\}\n$/);
    expect(text.slice(9).includes('"seq":7')).toBe(true);
    expect(decode(bytes)).toHaveLength(1);
  });

  it('stops at the first corrupt or torn record and keeps valid records before it', () => {
    const good = encode(rec(1, [{ op: 'put', node: file('a', 'a.txt') }]));
    const good2 = encode(rec(2, [{ op: 'put', node: file('b', 'b.txt') }]));
    const torn = encode(rec(3, [{ op: 'del', id: 'a' }])).subarray(0, 20);

    expect(decode(encodeAll([good, good2, torn]))).toHaveLength(2);

    const corrupt = new Uint8Array(good2);
    corrupt[12] = (corrupt[12]! + 1) % 256;
    expect(decode(encodeAll([good, corrupt, encode(rec(3, []))])).map((r) => r.seq)).toEqual([1]);
  });

  it('maxSeq returns the largest sequence number', () => {
    expect(maxSeq([])).toBe(0);
    expect(maxSeq([rec(3, []), rec(9, []), rec(4, [])])).toBe(9);
  });
});

describe('planReplay', () => {
  it('only replays records newer than the last applied sequence', () => {
    const log = encodeAll([
      encode(rec(1, [{ op: 'put', node: file('a', 'old.txt') }])),
      encode(rec(2, [{ op: 'put', node: file('b', 'b.txt') }])),
      encode(rec(3, [{ op: 'put', node: file('b', 'b.txt', 'b-v2') }])),
    ]);
    const plan = planReplay(log, 1);
    expect(plan.records).toBe(2);
    expect(plan.lastSeq).toBe(3);
    expect(plan.dels).toEqual([]);
    // The later put of the same inode wins.
    expect(plan.puts).toHaveLength(1);
    expect(plan.puts[0]!.blobId).toBe('b-v2');
    expect(plan.files).toBe(1);
  });

  it('collapses put then delete to a delete, and delete then put to a put', () => {
    const log = encodeAll([
      encode(rec(1, [{ op: 'put', node: file('a', 'a.txt') }, { op: 'put', node: file('b', 'b.txt') }])),
      encode(rec(2, [{ op: 'del', id: 'a' }])),
      encode(rec(3, [{ op: 'del', id: 'c' }])),
      encode(rec(4, [{ op: 'put', node: file('c', 'c-again.txt') }])),
    ]);
    const plan = planReplay(log, 0);
    expect(plan.puts.map((p) => p.id).sort()).toEqual(['b', 'c']);
    expect(plan.dels).toEqual(['a']);
  });

  it('is idempotent: after committing up to lastSeq, nothing is left to replay', () => {
    const log = encodeAll([
      encode(rec(1, [{ op: 'put', node: file('a', 'a.txt') }])),
      encode(rec(2, [{ op: 'put', node: file('b', 'b.txt') }])),
    ]);
    const first = planReplay(log, 0);
    const second = planReplay(log, first.lastSeq);
    expect(second.records).toBe(0);
    expect(second.puts).toEqual([]);
    expect(second.dels).toEqual([]);
    expect(second.lastSeq).toBe(first.lastSeq);
  });

  it('ignores a torn tail', () => {
    const good = encode(rec(1, [{ op: 'put', node: file('a', 'a.txt') }]));
    const torn = encode(rec(2, [{ op: 'del', id: 'a' }])).subarray(0, 15);
    const plan = planReplay(encodeAll([good, torn]), 0);
    expect(plan.records).toBe(1);
    expect(plan.puts.map((p) => p.id)).toEqual(['a']);
    expect(plan.dels).toEqual([]);
  });
});

describe('replay', () => {
  it('commits the pending plan and reports touched files, or does nothing when empty', async () => {
    const calls: Array<{ puts: Inode[]; dels: string[]; lastSeq: number }> = [];
    const db: CommitDb = {
      async commit(puts, dels, lastSeq) {
        calls.push({ puts, dels, lastSeq });
      },
    };
    const log = encodeAll([
      encode(rec(1, [{ op: 'put', node: file('a', 'a.txt') }])),
      encode(rec(2, [{ op: 'put', node: file('a', 'a.txt', 'b2') }, { op: 'del', id: 'x' }])),
    ]);
    const files = await replay(db, log, 0);
    expect(files).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.lastSeq).toBe(2);
    expect(calls[0]!.puts[0]!.blobId).toBe('b2');
    expect(calls[0]!.dels).toEqual(['x']);

    const none = await replay(db, log, 2);
    expect(none).toBe(0);
    expect(calls).toHaveLength(1);
  });
});
