import type { PreviewRequest, PreviewSibling } from '../shell/protocol';

const TEXT_LIMIT = 1024 * 1024;

function kindForSibling(sib: PreviewSibling): Promise<PreviewRequest> {
  const base = { name: sib.name, file: sib.file };
  const mime = sib.mime || '';
  if (mime.startsWith('image/')) return Promise.resolve({ kind: 'image', ...base });
  if (mime.startsWith('video/')) return Promise.resolve({ kind: 'video', ...base });
  if (mime.startsWith('audio/')) return Promise.resolve({ kind: 'audio', ...base });
  return sib.file
    .slice(0, TEXT_LIMIT + 1)
    .text()
    .then((raw) => ({
      kind: 'text' as const,
      ...base,
      text: raw.slice(0, TEXT_LIMIT),
      truncated: sib.file.size > TEXT_LIMIT,
    }));
}

/**
 * Preview modal (section 16.1). One dialog reused for images, video, audio and
 * text. Text goes through textContent only; files are only ever shown through
 * blob: URLs in <img>/<video>/<audio>, never navigated to.
 */
export class Preview {
  private readonly dialog = document.getElementById('preview') as HTMLDialogElement;
  private resolver: (() => void) | null = null;
  private req: PreviewRequest | null = null;
  private siblings: PreviewSibling[] = [];
  private index = 0;
  private url: string | null = null;
  private tiny = false;
  private token = 0;

  constructor() {
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    window.addEventListener('keydown', this.onKey, true);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.req) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    if (this.siblings.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      if (e.target instanceof HTMLMediaElement) return;
      e.preventDefault();
      e.stopPropagation();
      const next = (this.index + (e.key === 'ArrowRight' ? 1 : -1) + this.siblings.length) % this.siblings.length;
      void this.showIndex(next);
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      if (this.req?.kind === 'image') {
        this.tiny = !this.tiny;
        this.dialog.querySelector('.pv-body')?.classList.toggle('tiny', this.tiny);
      }
    }
  };

  private revoke(): void {
    if (this.url) {
      URL.revokeObjectURL(this.url);
      this.url = null;
    }
  }

  close(): void {
    this.token++;
    this.revoke();
    this.req = null;
    this.siblings = [];
    if (this.dialog.open) this.dialog.close();
    this.dialog.replaceChildren();
    const r = this.resolver;
    this.resolver = null;
    r?.();
  }

  open(req: PreviewRequest): Promise<void> {
    if (this.req) this.close();
    this.siblings = req.siblings ?? [];
    this.index = req.index ?? Math.max(0, this.siblings.findIndex((s) => s.name === req.name));
    this.tiny = false;
    return new Promise<void>((resolve) => {
      this.resolver = resolve;
      this.render(req);
      if (!this.dialog.open) this.dialog.showModal();
    });
  }

  private async showIndex(i: number): Promise<void> {
    const sib = this.siblings[i];
    if (!sib) return;
    const token = ++this.token;
    const req = await kindForSibling(sib);
    if (token !== this.token || !this.req) return;
    this.index = i;
    this.tiny = false;
    // Take the freshly computed request, but keep the siblings for further navigation.
    req.siblings = this.siblings;
    req.index = i;
    this.render(req);
  }

  private render(req: PreviewRequest): void {
    this.req = req;
    this.revoke();
    this.dialog.replaceChildren();

    const bar = document.createElement('div');
    bar.className = 'pv-bar';
    const title = document.createElement('span');
    title.className = 'pv-title';
    title.textContent = `${req.name} - XZvac Preview`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close preview');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', () => this.close());
    bar.append(title, closeBtn);

    const body = document.createElement('div');
    body.className = 'pv-body';
    if (this.tiny) body.classList.add('tiny');

    switch (req.kind) {
      case 'image': {
        const url = URL.createObjectURL(req.file);
        this.url = url;
        const img = new Image();
        img.alt = req.name;
        img.decoding = 'async';
        img.src = url;
        img.addEventListener('error', () => {
          body.replaceChildren();
          const note = document.createElement('pre');
          note.textContent = "This image couldn't be decoded by your browser.";
          body.append(note);
        });
        body.append(img);
        break;
      }
      case 'video': {
        const url = URL.createObjectURL(req.file);
        this.url = url;
        const video = document.createElement('video');
        video.controls = true;
        video.preload = 'metadata';
        video.src = url;
        video.addEventListener('error', () => {
          body.replaceChildren();
          const note = document.createElement('pre');
          note.textContent = "This video format can't be played in this browser. Try 'download' to open it on your computer.";
          body.append(note);
        });
        body.append(video);
        break;
      }
      case 'audio': {
        const url = URL.createObjectURL(req.file);
        this.url = url;
        const wrap = document.createElement('div');
        wrap.className = 'pv-audio';
        const label = document.createElement('div');
        label.textContent = req.name;
        const audio = document.createElement('audio');
        audio.controls = true;
        audio.preload = 'metadata';
        audio.src = url;
        wrap.append(label, audio);
        body.append(wrap);
        break;
      }
      case 'text': {
        const pre = document.createElement('pre');
        const text = req.text.length > TEXT_LIMIT ? req.text.slice(0, TEXT_LIMIT) : req.text;
        pre.textContent = req.truncated || req.text.length > TEXT_LIMIT ? text + '\n\n[Preview stops at 1 MB. Use more or download to read everything.]' : text;
        body.append(pre);
        break;
      }
    }

    const foot = document.createElement('div');
    foot.className = 'pv-foot';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = req.name;
    foot.append(nameSpan);
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    foot.append(spacer);
    if (req.kind === 'image') {
      const fitBtn = document.createElement('button');
      fitBtn.type = 'button';
      fitBtn.textContent = 'Fit / 100%';
      fitBtn.addEventListener('click', () => {
        this.tiny = !this.tiny;
        body.classList.toggle('tiny', this.tiny);
      });
      foot.append(fitBtn);
    }
    const hint = document.createElement('span');
    hint.textContent =
      this.siblings.length > 1 ? `Left/Right: prev/next (${this.index + 1}/${this.siblings.length})  Esc: close` : 'Esc: close';
    foot.append(hint);

    this.dialog.append(bar, body, foot);
  }
}
