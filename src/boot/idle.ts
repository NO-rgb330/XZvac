/** Idle governor (section 26.6): call the returned poke on keys, commands and job ends. */
export function idleGovernor(release: () => void, ms = 30_000): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  const poke = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (running) return;
      running = true;
      try {
        release();
      } finally {
        running = false;
      }
    }, ms);
  };
  poke();
  return poke;
}

export async function memoryMB(): Promise<number | undefined> {
  const measure = (performance as Performance & { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> })
    .measureUserAgentSpecificMemory;
  if (!crossOriginIsolated || typeof measure !== 'function') return undefined;
  try {
    const result = await measure.call(performance);
    return result.bytes / 1024 ** 2;
  } catch {
    return undefined;
  }
}

/** Round a measured number for display, keeping one decimal below 100 MB. */
export function formatMB(mb: number): string {
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}
