/** Uploads are off by default in every tab (section 26.5). */
let enabled = false;
let changeHook: ((on: boolean) => void) | null = null;

export const uploadsEnabled = (): boolean => enabled;

export function setUploads(on: boolean): void {
  enabled = on;
  changeHook?.(on);
}

export function onUploadsChange(cb: (on: boolean) => void): void {
  changeHook = cb;
}

export function installDropZone(
  onDrop: (handles: FileSystemHandle[]) => void,
  notice: (text: string) => void,
  overlay: HTMLElement,
): void {
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
  // The Hex Analyser handles its own drops (opens in place without importing).
  const ownDrop = (e: DragEvent) => (e.target as Element | null)?.closest?.('#tab-hex') != null;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const hideSoon = (ms: number) => {
    if (hideTimer !== undefined) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      overlay.hidden = true;
    }, ms);
  };

  addEventListener(
    'dragover',
    (e) => {
      const de = e as DragEvent;
      if (!hasFiles(de) || ownDrop(de)) return;
      e.preventDefault(); // always: a dropped file must never navigate the tab away
      if (de.dataTransfer) de.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
      overlay.hidden = false;
      overlay.textContent = enabled ? 'Drop to import' : "Uploads are off. Type 'fileupload true'.";
      hideSoon(1200);
    },
    true,
  );

  addEventListener(
    'dragleave',
    (e) => {
      const de = e as DragEvent;
      if (!de.relatedTarget) overlay.hidden = true;
    },
    true,
  );

  addEventListener('dragend', () => {
    overlay.hidden = true;
  }, true);

  addEventListener(
    'drop',
    (e) => {
      const de = e as DragEvent;
      if (!hasFiles(de) || ownDrop(de)) return;
      e.preventDefault();
      e.stopPropagation();
      overlay.hidden = true;
      if (!enabled) {
        notice("Uploads are off. Type 'fileupload true' to allow them.");
        return;
      }
      if (!de.dataTransfer) return;
      const items = Array.from(de.dataTransfer.items).filter((i) => i.kind === 'file');
      const pending = items.map((i) => {
        const withHandle = i as DataTransferItem & {
          getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
        };
        if (typeof withHandle.getAsFileSystemHandle === 'function') return withHandle.getAsFileSystemHandle();
        const f = i.getAsFile();
        return Promise.resolve(f as unknown as FileSystemHandle | null);
      });
      void Promise.all(pending).then((list) => onDrop(list.filter((h): h is FileSystemHandle => h != null)));
    },
    true,
  );
}

export interface DroppedFile {
  file: File;
  path?: string;
}

/** Recursively expand dropped handles into files, keeping folder structure as a relative path. */
export async function filesFromHandles(handles: FileSystemHandle[]): Promise<DroppedFile[]> {
  const out: DroppedFile[] = [];
  const walk = async (handle: FileSystemHandle, prefix: string): Promise<void> => {
    if (handle.kind === 'file') {
      try {
        const file = await (handle as FileSystemFileHandle).getFile();
        out.push(prefix ? { file, path: prefix ? `${prefix}/${handle.name}` : handle.name } : { file });
      } catch {
        out.push({ file: new File([], handle.name), path: prefix ? `${prefix}/${handle.name}` : handle.name });
      }
      return;
    }
    const dir = handle as FileSystemDirectoryHandle;
    const nextPrefix = prefix ? `${prefix}/${handle.name}` : handle.name;
    try {
      const iterable = dir as unknown as { values(): AsyncIterable<FileSystemHandle> };
      for await (const entry of iterable.values()) await walk(entry, nextPrefix);
    } catch {
      /* a folder we cannot list contributes nothing */
    }
  };
  for (const h of handles) {
    // A bare File passed through the fallback path has no handle kind.
    if (h instanceof File) out.push({ file: h });
    else await walk(h, '');
  }
  return out;
}
