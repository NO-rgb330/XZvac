/// <reference types="vite/client" />

declare const __VERSION__: string;
declare const __BUILD_HASH__: string;
declare const __BUILD_DATE__: string;

declare module 'virtual:skull-art' {
  const art: string;
  export default art;
}

interface Performance {
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
}

interface IdleDeadline {
  readonly didTimeout: boolean;
  timeRemaining(): number;
}

interface Window {
  requestIdleCallback?: (cb: (deadline: IdleDeadline) => void, opts?: { timeout: number }) => number;
}
