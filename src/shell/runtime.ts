/** Hooks the core worker installs for commands that need worker-level control (reset, idle release, pool counts). */
export interface RuntimeHooks {
  resetAll(): Promise<void>;
  releaseIdle(): Promise<void>;
  poolReport(): { ioWorkers: string; imageWorkers: string };
  lastOrphanScan: number;
}

export const runtime: { hooks: RuntimeHooks | null } = { hooks: null };
