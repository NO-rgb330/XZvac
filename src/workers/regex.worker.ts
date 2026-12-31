/// <reference lib="webworker" />
/** Disposable regex search worker. The core terminates it after a deadline. */

export interface RegexRequest {
  pattern: string;
  flags: string;
  file: Blob;
  maxMatches: number;
  invert?: boolean;
}

export interface RegexMatch {
  line: number;
  text: string;
}

export interface RegexTextsRequest {
  kind: 'texts';
  pattern: string;
  flags: string;
  texts: string[];
  maxMatches: number;
}

export interface RegexResponse {
  ok: boolean;
  matches?: RegexMatch[];
  indices?: number[];
  error?: string;
  truncated?: boolean;
}

export type RegexWorkerRequest = RegexRequest | RegexTextsRequest;

self.onmessage = async (e: MessageEvent<RegexWorkerRequest>) => {
  const req = e.data;
  let re: RegExp;
  try {
    re = new RegExp(req.pattern, req.flags);
  } catch (err) {
    const msg = (err as Error).message;
    (self as unknown as Worker).postMessage({ ok: false, error: msg } satisfies RegexResponse);
    return;
  }
  if ('texts' in req) {
    const indices: number[] = [];
    let truncated = false;
    try {
      for (let i = 0; i < req.texts.length; i++) {
        re.lastIndex = 0;
        if (!re.test(req.texts[i]!)) continue;
        if (indices.length >= req.maxMatches) {
          truncated = true;
          break;
        }
        indices.push(i);
      }
      (self as unknown as Worker).postMessage({ ok: true, indices, truncated } satisfies RegexResponse);
    } catch (err) {
      (self as unknown as Worker).postMessage({ ok: false, error: (err as Error).message ?? String(err) } satisfies RegexResponse);
    }
    return;
  }
  const matches: RegexMatch[] = [];
  let truncated = false;
  try {
    const reader = req.file.stream().pipeThrough(new TextDecoderStream()).getReader();
    let carry = '';
    let lineNo = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      carry += value;
      let nl = carry.indexOf('\n');
      while (nl >= 0) {
        lineNo++;
        const line = carry.slice(0, nl).replace(/\r$/, '');
        carry = carry.slice(nl + 1);
        const hit = re.test(line);
        if (req.invert ? !hit : hit) {
          if (matches.length >= req.maxMatches) {
            truncated = true;
            await reader.cancel();
            (self as unknown as Worker).postMessage({ ok: true, matches, truncated } satisfies RegexResponse);
            return;
          }
          matches.push({ line: lineNo, text: line });
        }
        nl = carry.indexOf('\n');
      }
    }
    if (carry.length) {
      lineNo++;
      const line = carry.replace(/\r$/, '');
      const hit = re.test(line);
      if (req.invert ? !hit : hit) {
        if (matches.length >= req.maxMatches) truncated = true;
        else matches.push({ line: lineNo, text: line });
      }
    }
    (self as unknown as Worker).postMessage({ ok: true, matches, truncated } satisfies RegexResponse);
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: (err as Error).message ?? String(err) } satisfies RegexResponse);
  }
};
