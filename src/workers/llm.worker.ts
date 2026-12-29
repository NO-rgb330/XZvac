/// <reference lib="webworker" />
/**
 * Local summary model worker (section 26.4). Loaded lazily only after the user
 * consents to the one-time download; terminated as soon as the command ends.
 * It never receives file contents, only the diff text passed in the prompt.
 */
import { CreateMLCEngine, type MLCEngine } from '@mlc-ai/web-llm';

export interface LlmRequest {
  op: 'generate';
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature: number;
  maxTokens: number;
}

export type LlmReply =
  | { type: 'progress'; progress: number; text: string }
  | { type: 'result'; text: string }
  | { type: 'error'; message: string };

let engine: MLCEngine | undefined;
let loadedModel: string | undefined;

const post = (msg: LlmReply): void => {
  (self as unknown as Worker).postMessage(msg);
};

self.onmessage = async (e: MessageEvent<LlmRequest>) => {
  const req = e.data;
  if (!req || req.op !== 'generate') return;
  try {
    if (!engine || loadedModel !== req.model) {
      engine = undefined;
      loadedModel = undefined;
      let lastPost = 0;
      engine = await CreateMLCEngine(req.model, {
        initProgressCallback: (report: { progress?: number; text?: string }) => {
          const now = Date.now();
          if (now - lastPost < 120) return;
          lastPost = now;
          post({ type: 'progress', progress: typeof report.progress === 'number' ? report.progress : 0, text: report.text ?? '' });
        },
      });
      loadedModel = req.model;
      post({ type: 'progress', progress: 1, text: 'Model ready' });
    }
    const reply = await engine.chat.completions.create({
      messages: req.messages,
      temperature: req.temperature,
      max_tokens: req.maxTokens,
      stream: false,
    });
    const text = reply.choices?.[0]?.message?.content ?? '';
    post({ type: 'result', text: typeof text === 'string' ? text : '' });
  } catch (err) {
    post({ type: 'error', message: (err as Error)?.message ?? String(err) });
  }
};
