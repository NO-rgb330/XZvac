/** Split a large generated prompt into numbered parts at line boundaries. */
export function splitPromptParts(markdown: string, maxChars = 16000, maxParts = 12): string[] {
  if (!markdown || markdown.length <= maxChars) return [markdown];
  const lines = markdown.split('\n');
  const chunks: string[] = [];
  let cur = '';
  const limit = Math.max(1000, Math.floor(maxChars));
  const emit = (): void => {
    if (cur) {
      chunks.push(cur);
      cur = '';
    }
  };
  for (const line of lines) {
    if (line.length > limit) {
      emit();
      for (let i = 0; i < line.length; i += limit) chunks.push(line.slice(i, i + limit));
      continue;
    }
    if (cur.length + line.length + 1 > limit) emit();
    cur += (cur ? '\n' : '') + line;
  }
  emit();
  const bounded = chunks.slice(0, maxParts);
  if (chunks.length > maxParts) {
    bounded[maxParts - 1] = `${bounded[maxParts - 1]}\n\n[truncated: ${chunks.length - maxParts + 1} more part(s) were not included]`;
  }
  if (bounded.length <= 1) return bounded;
  return bounded.map((part, i) => `[Part ${i + 1} of ${bounded.length}]\n${part}`);
}
