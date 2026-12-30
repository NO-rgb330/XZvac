/**
 * IDE tab: a GitHub-style multi-repository workspace on top of the local XZvac
 * file system. Repositories live in the VFS, each with a file tree, editor,
 * commits, branches, issues, pull requests, actions/checks and releases.
 */
import type {
  CoreApi,
  IdeCommitDetail,
  IdeIssue,
  IdePullRequest,
  IdeRelease,
  IdeRepoSummary,
  IdeRepoView,
  IdeRequest,
  IdeResult,
  IdeStateView,
  IdeTreeView,
  IdeWorkflowRun,
} from '../../shell/protocol';
import { formatBytes } from '../../shell/format';
import { detectLanguage, languageLabel } from '../../lib/languages';
import type { NotepadController, PromptBufferState } from '../tool';
import { SmallEditor } from './small-editor';
import { LargeEditor } from './large-editor';
import { Gutter } from './util';
import { NOTEPAD_HTML } from './notepad-markup';
import './notepad.css';

const notepadRoot = document.getElementById('tab-notepad');
if (notepadRoot && !notepadRoot.querySelector('#nt-files')) {
  notepadRoot.innerHTML = NOTEPAD_HTML;
  notepadRoot.classList.add('gh-app');
}

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function mk<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

const LARGE_THRESHOLD = 2 * 1024 * 1024;
const LANGUAGE_SAMPLE = 8192;
const HOME_REPO = 'home';

type EditorMode = 'small' | 'large';
type GhTab = 'code' | 'issues' | 'prs' | 'commits' | 'actions' | 'releases';

interface ModalField {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'select' | 'checkbox';
  value?: string;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  required?: boolean;
  rows?: number;
}

const GH_TABS: GhTab[] = ['code', 'issues', 'prs', 'commits', 'actions', 'releases'];

function formatWhen(at: number): string {
  try {
    return new Date(at).toLocaleString();
  } catch {
    return String(at);
  }
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export class NotepadTab implements NotepadController {
  readonly kind = 'notepad' as const;
  readonly title = 'IDE';

  private readonly panel = byId('tab-notepad');
  // Legacy Notepad IDs (kept for the editor, tests and keyboard flow).
  private readonly filesEl = byId('nt-files');
  private readonly emptyEl = byId('nt-empty');
  private readonly nameEl = byId<HTMLInputElement>('nt-name');
  private readonly stateEl = byId('nt-state');
  private readonly textEl = byId<HTMLTextAreaElement>('nt-text');
  private readonly saveBtn = byId<HTMLButtonElement>('nt-save');
  private readonly reloadBtn = byId<HTMLButtonElement>('nt-reload');
  private readonly newBtn = byId<HTMLButtonElement>('nt-new');
  private readonly msgEl = byId('nt-msg');
  private readonly posEl = byId('nt-pos');
  private readonly encEl = byId('nt-enc');
  private readonly eolEl = byId('nt-eol');
  private readonly langEl = byId('nt-lang');
  private readonly editorEl = byId('nt-editor');
  private readonly gutterEl = byId('nt-gutter');
  private readonly preEl = byId('nt-hl');
  private readonly largeEl = byId('nt-large');
  private readonly largeView = byId('nt-large-view');
  private readonly largeSizer = byId('nt-large-sizer');
  private readonly largeRows = byId('nt-large-rows');
  private readonly largeSels = byId('nt-large-sels');
  private readonly largeCaret = byId('nt-large-caret');
  private readonly findToggleBtn = byId<HTMLButtonElement>('nt-find-toggle');
  private readonly findbar = byId('nt-findbar');
  private readonly findInput = byId<HTMLInputElement>('nt-find');
  private readonly replaceInput = byId<HTMLInputElement>('nt-replace');
  private readonly findCaseBtn = byId<HTMLButtonElement>('nt-find-case');
  private readonly findPrevBtn = byId<HTMLButtonElement>('nt-find-prev');
  private readonly findNextBtn = byId<HTMLButtonElement>('nt-find-next');
  private readonly replaceOneBtn = byId<HTMLButtonElement>('nt-replace-one');
  private readonly replaceAllBtn = byId<HTMLButtonElement>('nt-replace-all');
  private readonly gotoInput = byId<HTMLInputElement>('nt-goto');
  private readonly gotoBtn = byId<HTMLButtonElement>('nt-goto-btn');
  private readonly findCountEl = byId('nt-find-count');
  private readonly findCloseBtn = byId<HTMLButtonElement>('nt-find-close');

  // GitHub-style workspace.
  private readonly repoSearch = byId<HTMLInputElement>('gh-repo-search');
  private readonly topRepo = byId('gh-top-repo');
  private readonly statusEl = byId('gh-status');
  private readonly versionBadge = byId('gh-version-badge');
  private readonly newRepoBtn = byId<HTMLButtonElement>('gh-new-repo');
  private readonly repoCountEl = byId('gh-repo-count');
  private readonly repoListEl = byId('gh-repo-list');
  private readonly buildsEl = byId('gh-builds');
  private readonly repoNameEl = byId('gh-repo-name');
  private readonly starBtn = byId<HTMLButtonElement>('gh-star');
  private readonly newFileTopBtn = byId<HTMLButtonElement>('gh-new-file-top');
  private readonly newFolderTopBtn = byId<HTMLButtonElement>('gh-new-folder-top');
  private readonly uploadBtn = byId<HTMLButtonElement>('gh-upload');
  private readonly uploadInput = byId<HTMLInputElement>('gh-upload-input');
  private readonly repoDescEl = byId('gh-repo-desc');
  private readonly branchSel = byId<HTMLSelectElement>('gh-branch');
  private readonly newBranchBtn = byId<HTMLButtonElement>('gh-new-branch');
  private readonly navBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#tab-notepad .gh-nav-btn'));
  private readonly views: Record<GhTab, HTMLElement> = {
    code: byId('gh-view-code'),
    issues: byId('gh-view-issues'),
    prs: byId('gh-view-prs'),
    commits: byId('gh-view-commits'),
    actions: byId('gh-view-actions'),
    releases: byId('gh-view-releases'),
  };
  private readonly treePathEl = byId<HTMLButtonElement>('gh-tree-path');
  private readonly newFolderBtn = byId<HTMLButtonElement>('gh-new-folder');
  private readonly copyBtn = byId<HTMLButtonElement>('gh-copy');
  private readonly pasteBtn = byId<HTMLButtonElement>('gh-paste');
  private readonly moveBtn = byId<HTMLButtonElement>('gh-move');
  private readonly renameBtn = byId<HTMLButtonElement>('gh-rename');
  private readonly deleteBtn = byId<HTMLButtonElement>('gh-delete');
  private readonly duplicateRepoBtn = byId<HTMLButtonElement>('gh-duplicate-repo');
  private readonly deleteRepoBtn = byId<HTMLButtonElement>('gh-delete-repo');
  private readonly refreshBtn = byId<HTMLButtonElement>('gh-refresh');
  private readonly fileFilterEl = byId<HTMLInputElement>('gh-file-filter');
  private readonly repoHomeEl = byId('gh-repo-home');
  private readonly editorWrapEl = byId('nt-editor-wrap');
  private readonly homeTitleEl = byId('gh-home-title');
  private readonly homeDescEl = byId('gh-home-desc');
  private readonly readmeEl = byId('gh-readme');
  private readonly homeNewBtn = byId<HTMLButtonElement>('gh-home-new');
  private readonly homeFolderBtn = byId<HTMLButtonElement>('gh-home-folder');
  private readonly homeReadmeBtn = byId<HTMLButtonElement>('gh-home-readme');
  private readonly crumbEl = byId('gh-crumb');
  private readonly editorCloseBtn = byId<HTMLButtonElement>('gh-editor-close');
  private readonly commitBranchEl = byId('gh-commit-branch');
  private readonly commitMsgEl = byId<HTMLInputElement>('gh-commit-msg');
  private readonly commitBtn = byId<HTMLButtonElement>('gh-commit-btn');
  private readonly aboutDescEl = byId('gh-about-desc');
  private readonly aboutFilesEl = byId('gh-about-files');
  private readonly aboutBranchesEl = byId('gh-about-branches');
  private readonly aboutCommitsEl = byId('gh-about-commits');
  private readonly aboutSizeEl = byId('gh-about-size');
  private readonly aboutLangsEl = byId('gh-about-langs');
  private readonly aboutRecentEl = byId('gh-about-recent');
  // Issues
  private readonly issueFilterSel = byId<HTMLSelectElement>('gh-issue-filter');
  private readonly newIssueBtn = byId<HTMLButtonElement>('gh-new-issue');
  private readonly issueListEl = byId('gh-issue-list');
  private readonly issueDetailEl = byId('gh-issue-detail');
  // Pull requests
  private readonly prFilterSel = byId<HTMLSelectElement>('gh-pr-filter');
  private readonly newPrBtn = byId<HTMLButtonElement>('gh-new-pr');
  private readonly prListEl = byId('gh-pr-list');
  private readonly prDetailEl = byId('gh-pr-detail');
  // Commits
  private readonly commitsBranchEl = byId('gh-commits-branch');
  private readonly commitListEl = byId('gh-commit-list');
  private readonly commitDetailEl = byId('gh-commit-detail');
  // Actions
  private readonly runChecksBtn = byId<HTMLButtonElement>('gh-run-checks');
  private readonly runListEl = byId('gh-run-list');
  private readonly runDetailEl = byId('gh-run-detail');
  // Releases
  private readonly newReleaseBtn = byId<HTMLButtonElement>('gh-new-release');
  private readonly releaseListEl = byId('gh-release-list');
  private readonly releaseDetailEl = byId('gh-release-detail');
  // Modal
  private readonly modalEl = byId('gh-modal');
  private readonly modalForm = byId<HTMLFormElement>('gh-modal-form');
  private readonly modalTitleEl = byId('gh-modal-title');
  private readonly modalFieldsEl = byId('gh-modal-fields');
  private readonly modalMsgEl = byId('gh-modal-msg');
  private readonly modalXBtn = byId<HTMLButtonElement>('gh-modal-x');
  private readonly modalCancelBtn = byId<HTMLButtonElement>('gh-modal-cancel');

  private readonly gutter: Gutter;
  private readonly small: SmallEditor;
  private readonly large: LargeEditor;

  private stateView: IdeStateView | null = null;
  private repoView: IdeRepoView | null = null;
  private treeView: IdeTreeView | null = null;
  private currentRepoId = HOME_REPO;
  private ghTab: GhTab = 'code';
  private selectedPath: string | null = null;
  private selectedIsDir = false;
  private currentDir = '';
  private readonly collapsed = new Set<string>();
  private clipboard: { repoId: string; path: string; name: string; isDir: boolean } | null = null;
  private editorVisible = false;

  private doc: { path: string; name: string; eol: '\n' | '\r\n'; bom: boolean; readOnly: boolean; language: string } | null = null;
  private docRepoId: string | null = null;
  private docRel = '';
  private mode: EditorMode = 'small';
  private language = 'text';
  private dirty = false;
  private busy = false;
  private caseSensitive = false;

  private selectedIssue: number | null = null;
  private selectedPr: number | null = null;
  private commitDetail: IdeCommitDetail | null = null;
  private selectedRun: string | null = null;
  private selectedRelease: string | null = null;
  private viewError = '';
  private modalBusy = false;
  private modalOnSubmit: ((values: Record<string, string>) => Promise<string | undefined>) | null = null;

  constructor(
    private readonly core: CoreApi,
    private readonly onDirty: (dirty: boolean) => void,
  ) {
    this.gutter = new Gutter(this.gutterEl);
    const callbacks = {
      onEdit: () => this.handleEdit(),
      onCursor: (line: number, col: number) => this.handleCursor(line, col),
    };
    this.small = new SmallEditor(this.textEl, this.preEl, this.gutter, callbacks);
    this.large = new LargeEditor(
      this.textEl,
      this.largeView,
      this.largeSizer,
      this.largeRows,
      this.largeSels,
      this.largeCaret,
      this.gutter,
      callbacks,
    );
    this.setMode('small');

    // Editor actions.
    this.saveBtn.addEventListener('click', () => void this.save());
    this.reloadBtn.addEventListener('click', () => void this.reload());
    this.newBtn.addEventListener('click', () => this.newFile());
    this.textEl.addEventListener('keydown', (e) => this.onTabKeyDown(e));
    this.editorCloseBtn.addEventListener('click', () => this.closeEditor());
    this.commitBtn.addEventListener('click', () => void this.commitChanges());
    this.commitMsgEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.commitChanges();
      }
    });

    // Find / replace / go-to bar.
    this.findToggleBtn.addEventListener('click', () => {
      if (this.findbar.hidden) this.openFind('find');
      else this.closeFind();
    });
    this.findCloseBtn.addEventListener('click', () => this.closeFind());
    this.findInput.addEventListener('input', () => this.refreshFindCount());
    this.findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.findStep(!e.shiftKey);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.replaceOne();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });
    this.findCaseBtn.addEventListener('click', () => {
      this.caseSensitive = !this.caseSensitive;
      this.findCaseBtn.setAttribute('aria-pressed', this.caseSensitive ? 'true' : 'false');
      this.refreshFindCount();
    });
    this.findPrevBtn.addEventListener('click', () => this.findStep(false));
    this.findNextBtn.addEventListener('click', () => this.findStep(true));
    this.replaceOneBtn.addEventListener('click', () => this.replaceOne());
    this.replaceAllBtn.addEventListener('click', () => this.replaceAll());
    this.gotoBtn.addEventListener('click', () => this.gotoFromInput());
    this.gotoInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.gotoFromInput();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeFind();
      }
    });

    // Repository / topbar.
    this.repoSearch.addEventListener('input', () => this.renderRepoList());
    this.repoSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.repoSearch.value) {
        e.preventDefault();
        this.repoSearch.value = '';
        this.renderRepoList();
      }
    });
    this.newRepoBtn.addEventListener('click', () => this.openNewRepoModal());
    this.starBtn.addEventListener('click', () => void this.toggleStar());
    this.duplicateRepoBtn.addEventListener('click', () => this.openDuplicateModal());
    this.deleteRepoBtn.addEventListener('click', () => void this.deleteRepo());
    this.branchSel.addEventListener('change', () => void this.switchBranch(this.branchSel.value));
    this.newBranchBtn.addEventListener('click', () => this.openNewBranchModal());
    this.newFileTopBtn.addEventListener('click', () => this.newFile());
    this.newFolderTopBtn.addEventListener('click', () => this.openNewFolderModal());
    this.uploadBtn.addEventListener('click', () => this.uploadInput.click());
    this.uploadInput.addEventListener('change', () => void this.uploadFiles());
    for (const btn of this.navBtns) {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.ghTab as GhTab | undefined;
        if (tab) this.setGhTab(tab);
      });
    }

    // File tree toolbar.
    this.newFolderBtn.addEventListener('click', () => this.openNewFolderModal());
    this.copyBtn.addEventListener('click', () => this.copySelected());
    this.pasteBtn.addEventListener('click', () => void this.pasteClipboard());
    this.moveBtn.addEventListener('click', () => this.openMoveModal());
    this.renameBtn.addEventListener('click', () => this.openRenameModal());
    this.deleteBtn.addEventListener('click', () => void this.deleteSelected());
    this.refreshBtn.addEventListener('click', () => void this.refreshAll());
    this.fileFilterEl.addEventListener('input', () => this.renderTree());
    this.fileFilterEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.fileFilterEl.value) {
        e.preventDefault();
        this.fileFilterEl.value = '';
        this.renderTree();
      }
    });
    this.treePathEl.addEventListener('click', () => {
      this.selectedPath = null;
      this.selectedIsDir = false;
      this.currentDir = '';
      this.updateTreePath();
      this.renderTree();
    });
    const treePane = this.filesEl.closest('.gh-tree-pane') as HTMLElement | null;
    treePane?.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && k === 'c') {
        if (this.selectedPath) {
          e.preventDefault();
          this.copySelected();
        }
      } else if (mod && !e.shiftKey && !e.altKey && k === 'v') {
        if (this.clipboard) {
          e.preventDefault();
          void this.pasteClipboard();
        }
      } else if (e.key === 'F2') {
        if (this.selectedPath) {
          e.preventDefault();
          this.openRenameModal();
        }
      } else if (e.key === 'Delete') {
        if (this.selectedPath) {
          e.preventDefault();
          void this.deleteSelected();
        }
      }
    });
    this.panel.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        const target = e.target as HTMLElement | null;
        if (target && target.tagName === 'INPUT' && target.id !== 'gh-repo-search' && target.id !== 'gh-file-filter') return;
        e.preventDefault();
        if (this.ghTab !== 'code') this.setGhTab('code');
        this.fileFilterEl.focus();
        this.fileFilterEl.select();
      }
    });

    // Repository home.
    this.homeNewBtn.addEventListener('click', () => this.newFile());
    this.homeFolderBtn.addEventListener('click', () => this.openNewFolderModal());
    this.homeReadmeBtn.addEventListener('click', () => void this.addOrEditReadme());

    // Issues.
    this.issueFilterSel.addEventListener('change', () => this.renderIssues());
    this.newIssueBtn.addEventListener('click', () => this.openNewIssueModal());
    // Pull requests.
    this.prFilterSel.addEventListener('change', () => this.renderPrs());
    this.newPrBtn.addEventListener('click', () => this.openNewPrModal());
    // Actions.
    this.runChecksBtn.addEventListener('click', () => void this.runChecks());
    // Releases.
    this.newReleaseBtn.addEventListener('click', () => this.openNewReleaseModal());

    // Modal.
    this.modalForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.submitModal();
    });
    this.modalXBtn.addEventListener('click', () => this.closeModal());
    this.modalCancelBtn.addEventListener('click', () => this.closeModal());
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && !this.modalEl.hidden) {
          e.preventDefault();
          e.stopPropagation();
          this.closeModal();
        }
      },
      true,
    );

    this.setLanguageLabel('text');
    this.updateState();
    this.updatePosText(1, 1);
    this.renderCrumb();
  }

  // ------------------------------------------------------------------ base helpers

  private repo(): IdeRepoSummary | null {
    return this.repoView?.repo ?? null;
  }

  private repoRootPath(repoId = this.currentRepoId): string {
    if (repoId === HOME_REPO) return '/home/user';
    const name = this.stateView?.repos.find((r) => r.id === repoId)?.name ?? this.repoView?.repo.name ?? repoId;
    return `/home/user/repos/${name}`;
  }

  private fullPath(rel: string, repoId = this.currentRepoId): string {
    return rel ? `${this.repoRootPath(repoId)}/${rel}` : this.repoRootPath(repoId);
  }

  private relFromFull(full: string, repoId = this.currentRepoId): string {
    const root = this.repoRootPath(repoId);
    return full === root ? '' : full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;
  }

  private msg(text: string, err = false): void {
    this.msgEl.textContent = text;
    this.msgEl.classList.toggle('err', err);
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('err', err);
    this.statusEl.title = text;
  }

  private setDirty(v: boolean): void {
    if (this.dirty === v) return;
    this.dirty = v;
    this.onDirty(v);
    this.updateState();
  }

  private handleEdit(): void {
    if (this.busy) return;
    this.setDirty(true);
    if (!this.findbar.hidden) this.refreshFindCount();
  }

  private handleCursor(line: number, col: number): void {
    this.updatePosText(line, col);
  }

  private updatePosText(line: number, col: number): void {
    this.posEl.textContent = `Ln ${line}, Col ${col}`;
  }

  private updateState(): void {
    this.stateEl.textContent = this.doc === null ? 'New file' : this.dirty ? 'Modified' : 'Saved';
    this.nameEl.readOnly = this.doc !== null;
    this.saveBtn.disabled = this.busy;
  }

  private updateEnc(): void {
    this.encEl.textContent = this.doc?.bom ? 'UTF-8 BOM' : 'UTF-8';
    this.eolEl.textContent = this.doc?.eol === '\r\n' ? 'CRLF' : 'LF';
  }

  private setLanguageLabel(id: string): void {
    this.language = id || 'text';
    const label = languageLabel(this.language);
    this.langEl.textContent = label;
    this.langEl.title = `Detected language: ${label}`;
  }

  private applyLanguage(id: string): void {
    const next = id || 'text';
    this.setLanguageLabel(next);
    if (this.mode === 'large') this.large.setLanguage(next);
    else this.small.setLanguage(next);
  }

  private setMode(mode: EditorMode): void {
    this.mode = mode;
    const large = mode === 'large';
    this.panel.dataset.mode = mode;
    this.editorEl.classList.toggle('nt-large-on', large);
    this.preEl.hidden = large;
    this.largeEl.hidden = !large;
    this.small.setActive(!large);
    this.large.setActive(large);
  }

  private currentText(): string {
    return this.mode === 'large' ? this.large.getText() : this.small.getText();
  }

  private loadIntoEditor(text: string, language: string): void {
    const lang = language || 'text';
    this.setLanguageLabel(lang);
    if (text.length > LARGE_THRESHOLD) {
      this.setMode('large');
      this.small.clear();
      this.large.setText(text, lang);
    } else {
      this.setMode('small');
      this.large.clearState();
      this.small.setText(text, lang);
    }
  }

  private clearEditor(): void {
    this.setMode('small');
    this.large.clearState();
    this.setLanguageLabel('text');
    this.small.setText('', 'text');
  }

  private updateEditorChrome(): void {
    this.repoHomeEl.hidden = this.editorVisible;
    this.editorWrapEl.hidden = !this.editorVisible;
    const branch = this.repoView?.currentBranch ?? 'main';
    this.commitBranchEl.textContent = branch;
    this.renderCrumb();
  }

  private renderCrumb(): void {
    const repoName = this.repo()?.name ?? 'home';
    if (this.doc) this.crumbEl.textContent = `${repoName} / ${this.docRel || this.doc.name}`;
    else if (this.editorVisible) this.crumbEl.textContent = `${repoName}${this.currentDir ? `/${this.currentDir}` : ''} / new file`;
    else this.crumbEl.textContent = repoName;
  }

  private clearDocState(showHome = true): void {
    this.doc = null;
    this.docRel = '';
    this.docRepoId = null;
    this.dirty = false;
    this.onDirty(false);
    this.findbar.hidden = true;
    this.findCountEl.textContent = '';
    this.nameEl.value = 'untitled.txt';
    this.clearEditor();
    this.updatePosText(1, 1);
    this.updateEnc();
    this.updateState();
    this.editorVisible = !showHome;
    this.updateEditorChrome();
    this.renderTree();
  }

  private updateTreePath(): void {
    this.treePathEl.textContent = this.currentDir ? `/${this.currentDir}` : '/';
  }

  // ------------------------------------------------------------------ data loading

  private async refreshAll(): Promise<void> {
    try {
      // The tree response already includes state + repo view, so boot/first show is one round trip.
      let res = await this.core.tabIde({ type: 'tree', repoId: this.currentRepoId });
      if (!res.ok) {
        const st = await this.core.tabIde({ type: 'state' });
        if (!st.ok || !st.state) {
          this.msg(st.error ?? 'Could not load repositories.', true);
          return;
        }
        this.stateView = st.state;
        this.currentRepoId = st.state.repos[0]?.id ?? HOME_REPO;
        res = await this.core.tabIde({ type: 'tree', repoId: this.currentRepoId });
      }
      if (res.ok) {
        this.applyResult(res);
      } else {
        this.msg(res.error ?? 'Could not load the repository.', true);
      }
    } catch {
      this.msg('The repository workspace could not reach the core worker.', true);
    }
  }

  private async refreshCurrentTree(): Promise<void> {
    const res = await this.core.tabIde({ type: 'tree', repoId: this.currentRepoId });
    if (res.ok) this.applyResult(res);
  }

  private applyResult(res: IdeResult): void {
    if (res.state) {
      this.stateView = res.state;
      if (!this.stateView.repos.some((r) => r.id === this.currentRepoId)) this.currentRepoId = this.stateView.repos[0]?.id ?? HOME_REPO;
      this.renderRepoList();
      this.renderBuilds();
      this.renderVersionBadge();
    }
    if (res.repo) this.repoView = res.repo;
    if (res.tree) this.treeView = res.tree;
    if (res.notice !== undefined && res.ok) this.msg(res.notice);
    if (res.ok) this.viewError = '';
    if (this.repoView) {
      this.renderRepoHeader();
      this.renderNav();
      this.updateEditorChrome();
      this.renderCurrentGhTab();
    }
  }

  private async runRepo(req: IdeRequest): Promise<IdeResult> {
    try {
      const res = await this.core.tabIde(req);
      if (res.ok) {
        if (res.repo) this.currentRepoId = res.repo.repo.id;
        this.applyResult(res);
      } else {
        this.viewError = res.error ?? 'The repository action failed.';
        this.renderCurrentGhTab();
      }
      return res;
    } catch {
      this.viewError = 'The repository workspace could not reach the core worker.';
      this.renderCurrentGhTab();
      return { ok: false, error: this.viewError };
    }
  }

  private renderVersionBadge(): void {
    const st = this.stateView;
    if (!st) return;
    this.versionBadge.textContent = `v${st.activeVersion}`;
    this.versionBadge.title = `Bundled code v${st.bundledVersion} | ${st.builds.length} saved builds`;
  }

  private renderBuilds(): void {
    this.buildsEl.replaceChildren();
    const st = this.stateView;
    if (!st) return;
    for (const b of st.builds) {
      const row = mk('div', `gh-build${b.active ? ' active' : ''}`, `${b.active ? '* ' : '  '}${b.label}${b.bundled ? ' (bundled)' : ''}`);
      row.title = `${b.date}${b.commit ? ` (${b.commit})` : ''}\n${b.notes}`;
      this.buildsEl.append(row);
    }
    this.repoCountEl.textContent = `${st.repos.length} / ${st.limit}`;
  }

  private renderRepoList(): void {
    const st = this.stateView;
    if (!st) return;
    const q = this.repoSearch.value.trim().toLowerCase();
    this.repoListEl.replaceChildren();
    const frag = document.createDocumentFragment();
    for (const repo of st.repos) {
      if (q && !repo.name.toLowerCase().includes(q) && !repo.description.toLowerCase().includes(q)) continue;
      const item = mk('button', 'gh-repo-item');
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', repo.id === this.currentRepoId ? 'true' : 'false');
      if (repo.id === this.currentRepoId) item.classList.add('active');
      const title = mk('span', '', `${repo.starred ? '* ' : ''}${repo.name}`);
      const sub = mk(
        'small',
        'gh-repo-sub',
        `${repo.isDefault ? 'default | ' : ''}${plural(repo.fileCount, 'file')} | ${repo.branch}`,
      );
      item.append(title, sub);
      item.title = repo.description || `user/${repo.name}`;
      item.addEventListener('click', () => void this.selectRepo(repo.id));
      frag.append(item);
    }
    this.repoListEl.append(frag);
    if (!this.repoListEl.childElementCount) {
      this.repoListEl.append(mk('div', 'tool-empty', q ? 'No repositories match that search.' : 'No repositories yet.'));
    }
  }

  private async selectRepo(id: string): Promise<void> {
    if (this.busy) return;
    if (id === this.currentRepoId && this.repoView) return;
    if (this.dirty && !confirm('Discard the unsaved changes in this tab and switch repository?')) return;
    this.clearDocState(true);
    this.currentRepoId = id;
    this.selectedPath = null;
    this.selectedIsDir = false;
    this.currentDir = '';
    this.collapsed.clear();
    this.commitDetail = null;
    this.selectedIssue = null;
    this.selectedPr = null;
    this.selectedRun = null;
    this.selectedRelease = null;
    this.viewError = '';
    this.ghTab = 'code';
    this.commitMsgEl.value = '';
    await this.refreshCurrentTree();
  }

  // ------------------------------------------------------------------ repo header / nav

  private renderRepoHeader(): void {
    const repo = this.repo();
    if (!repo) return;
    this.topRepo.textContent = `user/${repo.name}`;
    this.repoNameEl.textContent = repo.name;
    this.duplicateRepoBtn.disabled = false;
    this.deleteRepoBtn.disabled = repo.isDefault;
    this.deleteRepoBtn.title = repo.isDefault ? "The default 'home' repository cannot be deleted" : `Delete repository '${repo.name}'`;
    this.repoDescEl.textContent = repo.description || 'No description yet.';
    this.starBtn.textContent = repo.starred ? 'Starred' : 'Star';
    this.starBtn.setAttribute('aria-pressed', repo.starred ? 'true' : 'false');
    this.branchSel.replaceChildren();
    for (const b of this.repoView?.branches ?? []) {
      const opt = document.createElement('option');
      opt.value = b.name;
      opt.textContent = b.name;
      this.branchSel.append(opt);
    }
    this.branchSel.value = this.repoView?.currentBranch ?? repo.branch;
    this.commitBranchEl.textContent = this.branchSel.value || 'main';
    this.updateTreePath();
  }

  private renderNav(): void {
    const repo = this.repo();
    const view = this.repoView;
    if (!repo || !view) return;
    byId('gh-issues-count').textContent = String(repo.openIssues);
    byId('gh-prs-count').textContent = String(repo.openPrs);
    byId('gh-commits-count').textContent = String(repo.commitCount);
    byId('gh-actions-count').textContent = String(view.runs.length);
    byId('gh-releases-count').textContent = String(view.releases.length);
    for (const btn of this.navBtns) {
      const on = btn.dataset.ghTab === this.ghTab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (const tab of GH_TABS) {
      const el = this.views[tab];
      el.hidden = tab !== this.ghTab;
      el.classList.toggle('active', tab === this.ghTab);
    }
  }

  private setGhTab(tab: GhTab): void {
    this.ghTab = tab;
    this.viewError = '';
    this.renderNav();
    this.renderCurrentGhTab();
  }

  private renderCurrentGhTab(): void {
    switch (this.ghTab) {
      case 'code':
        this.renderTree();
        this.renderAbout();
        this.renderHome();
        this.updateEditorChrome();
        this.updateTreeActions();
        break;
      case 'issues':
        this.renderIssues();
        break;
      case 'prs':
        this.renderPrs();
        break;
      case 'commits':
        this.renderCommits();
        break;
      case 'actions':
        this.renderActions();
        break;
      case 'releases':
        this.renderReleases();
        break;
    }
  }

  // ------------------------------------------------------------------ file tree

  private isUnderCollapsed(path: string): boolean {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (this.collapsed.has(parts.slice(0, i).join('/'))) return true;
    }
    return false;
  }

  private renderTree(): void {
    const nodes = this.treeView?.nodes ?? [];
    const filter = this.fileFilterEl.value.trim().toLowerCase();
    this.filesEl.replaceChildren();
    const frag = document.createDocumentFragment();
    this.emptyEl.hidden = nodes.length > 0;
    for (const node of nodes) {
      if (filter) {
        if (!node.path.toLowerCase().includes(filter) && !node.name.toLowerCase().includes(filter)) continue;
      } else if (this.isUnderCollapsed(node.path)) {
        continue;
      }
      const pad = `${4 + node.depth * 14}px`;
      if (node.type === 'dir') {
        const row = mk('button', `gh-tree-row gh-dir${this.selectedIsDir && this.selectedPath === node.path ? ' active' : ''}`);
        row.type = 'button';
        row.style.paddingLeft = pad;
        row.title = node.path;
        const collapsed = this.collapsed.has(node.path);
        row.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        const arrow = mk('span', 'gh-arrow', collapsed ? '>' : 'v');
        arrow.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.collapsed.has(node.path)) this.collapsed.delete(node.path);
          else this.collapsed.add(node.path);
          this.renderTree();
        });
        row.append(arrow, mk('span', '', node.name));
        row.addEventListener('click', () => this.selectFolder(node.path));
        frag.append(row);
      } else {
        const active = !this.selectedIsDir && this.selectedPath === node.path;
        const item = mk('button', `tool-item gh-tree-row gh-file-row${active ? ' active' : ''}`);
        item.type = 'button';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', active ? 'true' : 'false');
        item.style.paddingLeft = pad;
        item.title = node.path;
        const name = mk('span', 'gh-file-name', node.name);
        const sub = mk('small', '', `${formatBytes(node.size)} | `);
        const lang = mk('span', 'nt-file-lang', node.languageLabel ?? 'Plain text');
        sub.append(lang);
        item.append(name, sub);
        item.addEventListener('click', () => void this.openFile(this.fullPath(node.path), node.path));
        frag.append(item);
      }
    }
    this.filesEl.append(frag);
    this.updateTreeActions();
  }

  private updateTreeActions(): void {
    const hasSel = this.selectedPath !== null;
    this.copyBtn.disabled = !hasSel;
    this.moveBtn.disabled = !hasSel;
    this.renameBtn.disabled = !hasSel;
    this.deleteBtn.disabled = !hasSel;
    this.pasteBtn.disabled = this.clipboard === null;
    this.pasteBtn.title = this.clipboard ? `Paste '${this.clipboard.name}' into the selected folder (Ctrl+V)` : 'Copy a file or folder first (Ctrl+C)';
    this.copyBtn.title = hasSel ? 'Copy the selected file or folder (Ctrl+C)' : 'Select a file or folder first';
    this.moveBtn.title = hasSel ? 'Move the selected file or folder' : 'Select a file or folder first';
    this.renameBtn.title = hasSel ? 'Rename the selected file or folder (F2)' : 'Select a file or folder first';
    this.deleteBtn.title = hasSel ? 'Delete the selected file or folder (Del)' : 'Select a file or folder first';
  }

  private selectFolder(path: string): void {
    if (this.selectedIsDir && this.selectedPath === path) {
      if (this.collapsed.has(path)) this.collapsed.delete(path);
      else this.collapsed.add(path);
    } else {
      this.selectedPath = path;
      this.selectedIsDir = true;
      this.currentDir = path;
      this.collapsed.delete(path);
    }
    this.updateTreePath();
    this.renderTree();
  }

  private renderAbout(): void {
    const repo = this.repo();
    const view = this.repoView;
    if (!repo || !view) return;
    this.aboutDescEl.textContent = repo.description || 'No description provided.';
    this.aboutFilesEl.textContent = String(this.treeView?.totalFiles ?? repo.fileCount);
    this.aboutBranchesEl.textContent = String(repo.branchCount);
    this.aboutCommitsEl.textContent = String(repo.commitCount);
    this.aboutSizeEl.textContent = formatBytes(this.treeView?.totalBytes ?? repo.bytes);
    this.aboutLangsEl.replaceChildren();
    const langs = this.treeView?.languages ?? [];
    const total = langs.reduce((n, l) => n + Math.max(1, l.bytes), 0);
    for (const l of langs.slice(0, 8)) {
      const pct = total > 0 ? Math.max(1, Math.round((Math.max(1, l.bytes) / total) * 100)) : 0;
      const row = mk('div', 'gh-lang-row');
      row.append(mk('span', '', l.label), mk('span', '', `${pct}%`));
      this.aboutLangsEl.append(row);
    }
    if (!langs.length) this.aboutLangsEl.append(mk('div', 'gh-muted', 'No files yet.'));
    this.aboutRecentEl.replaceChildren();
    for (const c of view.commits.slice(0, 5)) {
      this.aboutRecentEl.append(mk('div', 'gh-recent-item', `${c.id.slice(0, 7)} ${c.message}`));
    }
    if (!view.commits.length) this.aboutRecentEl.append(mk('div', 'gh-muted', 'No commits yet.'));
  }

  private renderMarkdown(container: HTMLElement, text: string): void {
    container.replaceChildren();
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let inCode = false;
    let pre: HTMLPreElement | null = null;
    let list: HTMLUListElement | null = null;
    const closeList = (): void => {
      list = null;
    };
    for (const line of lines) {
      if (/^```/.test(line.trim())) {
        closeList();
        if (inCode) {
          pre = null;
          inCode = false;
        } else {
          inCode = true;
          pre = mk('pre');
          container.append(pre);
        }
        continue;
      }
      if (inCode) {
        if (pre) pre.textContent += `${line}\n`;
        continue;
      }
      const heading = /^(#{1,3})\s+(.*)$/.exec(line);
      if (heading) {
        closeList();
        const level = heading[1]!.length;
        const el = mk(level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3', '', heading[2]!.replace(/[#*`]/g, '').trim());
        container.append(el);
        continue;
      }
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      if (bullet) {
        if (!list) {
          list = mk('ul');
          container.append(list);
        }
        list.append(mk('li', '', bullet[1]!.replace(/\*\*([^*]+)\*\*/g, '$1')));
        continue;
      }
      closeList();
      if (!line.trim()) continue;
      container.append(mk('p', '', line.replace(/\*\*([^*]+)\*\*/g, '$1')));
    }
  }

  private renderHome(): void {
    const repo = this.repo();
    if (!repo) return;
    this.homeTitleEl.textContent = `user/${repo.name}`;
    this.homeDescEl.textContent = repo.description || 'No description provided yet.';
    const readme = this.treeView?.readme;
    if (readme) {
      this.renderMarkdown(this.readmeEl, readme.text);
      if (readme.truncated) this.readmeEl.append(mk('div', 'gh-muted', '(README preview truncated)'));
      this.homeReadmeBtn.textContent = 'Edit README';
    } else {
      this.readmeEl.replaceChildren(mk('div', 'gh-readme-empty', 'No README yet. Add one to describe this repository.'));
      this.homeReadmeBtn.textContent = 'Add README';
    }
  }

  // ------------------------------------------------------------------ file actions

  private async openFile(path: string, rel?: string): Promise<void> {
    if (this.busy) return;
    if (this.dirty && !confirm('Discard the unsaved changes in this tab?')) return;
    this.busy = true;
    try {
      const res = await this.core.tabReadText(path);
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      this.doc = { path: res.path, name: res.name, eol: res.eol, bom: res.bom, readOnly: false, language: res.language };
      this.docRepoId = this.currentRepoId;
      this.docRel = rel ?? this.relFromFull(res.path);
      this.currentDir = this.docRel.includes('/') ? this.docRel.slice(0, this.docRel.lastIndexOf('/')) : '';
      this.selectedPath = this.docRel;
      this.selectedIsDir = false;
      this.editorVisible = true;
      this.loadIntoEditor(res.text, res.language);
      this.nameEl.value = res.name;
      this.setDirty(false);
      this.updateState();
      this.updateEnc();
      this.updateTreePath();
      this.renderTree();
      this.updateEditorChrome();
      this.msg(`Opened ${res.name} (${formatBytes(res.size)}).`);
      this.focus();
    } catch {
      this.msg('The file could not be opened.', true);
    } finally {
      this.busy = false;
      this.updateState();
    }
  }

  private newFile(): void {
    if (this.dirty && !confirm('Discard the unsaved changes in this tab?')) return;
    this.doc = null;
    this.docRel = '';
    this.docRepoId = this.currentRepoId;
    this.editorVisible = true;
    this.clearEditor();
    this.nameEl.value = 'untitled.txt';
    this.findbar.hidden = true;
    this.setDirty(false);
    this.updateState();
    this.updateEnc();
    this.updatePosText(1, 1);
    this.updateTreePath();
    this.updateEditorChrome();
    this.msg('New file. Type a name, then Save (Ctrl+S).');
    this.nameEl.focus();
    this.nameEl.select();
  }

  private closeEditor(): void {
    if (this.dirty && !confirm('Close the editor and discard the unsaved changes?')) return;
    this.clearDocState(true);
    this.selectedPath = null;
    this.selectedIsDir = false;
    this.currentDir = '';
    this.updateTreePath();
    this.renderTree();
    this.renderHome();
    this.msg('');
  }

  private async reload(): Promise<void> {
    if (!this.doc) {
      this.msg('Nothing to reload: this is a new file.');
      return;
    }
    if (this.dirty && !confirm('Reload the file and lose your unsaved changes?')) return;
    this.setDirty(false);
    await this.openFile(this.doc.path, this.docRel);
  }

  private async save(): Promise<void> {
    if (this.busy) return;
    const doc = this.doc;
    const name = doc ? doc.name : this.nameEl.value.trim();
    if (!doc && !name) {
      this.msg('Type a file name first.', true);
      this.nameEl.focus();
      return;
    }
    const eol = doc?.eol ?? '\n';
    const bom = doc?.bom ?? false;
    const text = this.currentText();
    const repoId = doc ? this.docRepoId ?? this.currentRepoId : this.currentRepoId;
    const dirPath = doc ? undefined : this.fullPath(this.currentDir, repoId);
    this.busy = true;
    this.updateState();
    try {
      const res = await this.core.tabWriteText(doc ? doc.path : null, name, text, eol, bom, dirPath);
      if (!res.ok) {
        this.msg(res.error, true);
        return;
      }
      const detected = detectLanguage(res.name, text.slice(0, LANGUAGE_SAMPLE));
      if (detected.id !== this.language) this.applyLanguage(detected.id);
      this.doc = { path: res.path, name: res.name, eol, bom, readOnly: false, language: detected.id };
      this.docRepoId = repoId;
      this.docRel = this.relFromFull(res.path, repoId);
      if (!doc) {
        this.currentDir = this.docRel.includes('/') ? this.docRel.slice(0, this.docRel.lastIndexOf('/')) : '';
        this.selectedPath = this.docRel;
        this.selectedIsDir = false;
      }
      this.nameEl.value = res.name;
      this.setDirty(false);
      this.msg(`Saved ${res.name} (${formatBytes(res.size)}).`);
      this.renderCrumb();
      await this.refreshCurrentTree();
      this.updateTreePath();
      this.renderCrumb();
    } catch {
      this.msg('The file could not be saved.', true);
    } finally {
      this.busy = false;
      this.updateState();
      this.updateEnc();
      this.focus();
    }
  }

  private async commitChanges(): Promise<void> {
    if (this.busy) return;
    const message = this.commitMsgEl.value.trim();
    if (!message) {
      this.msg('Type a commit message.', true);
      this.commitMsgEl.focus();
      return;
    }
    if (this.dirty) {
      await this.save();
      if (this.dirty) return;
    }
    const res = await this.runRepo({ type: 'commit', repoId: this.currentRepoId, message });
    if (res.ok) {
      this.commitMsgEl.value = '';
      this.msg(res.notice ?? 'Committed changes.');
    } else {
      this.msg(res.error ?? 'The commit could not be created.', true);
    }
  }

  private openNewFolderModal(): void {
    this.openModal({
      title: 'New folder',
      fields: [{ name: 'name', label: `Folder name in /${this.currentDir || ''}`, required: true, placeholder: 'src' }],
      submitLabel: 'Create folder',
      onSubmit: async (values) => {
        const name = values.name!.trim();
        const res = await this.core.tabIde({ type: 'mkdir', repoId: this.currentRepoId, dir: this.currentDir, name });
        if (!res.ok) return res.error ?? 'The folder could not be created.';
        this.applyResult(res);
        const next = this.currentDir ? `${this.currentDir}/${name}` : name;
        this.selectedPath = next;
        this.selectedIsDir = true;
        this.currentDir = next;
        this.updateTreePath();
        this.renderTree();
        this.msg(res.notice ?? `Created folder '${next}'.`);
        return undefined;
      },
    });
  }

  private openRenameModal(): void {
    if (!this.selectedPath) {
      this.msg('Select a file or folder in the tree first.', true);
      return;
    }
    const oldRel = this.selectedPath;
    const base = oldRel.split('/').pop() ?? oldRel;
    const node = this.treeView?.nodes.find((n) => n.path === oldRel);
    this.openModal({
      title: `Rename ${node?.type === 'dir' ? 'folder' : 'file'}`,
      fields: [{ name: 'name', label: `New name for ${oldRel}`, value: base, required: true }],
      submitLabel: 'Rename',
      onSubmit: async (values) => {
        const newName = values.name!.trim();
        const res = await this.core.tabIde({ type: 'renamePath', repoId: this.currentRepoId, path: oldRel, newName });
        if (!res.ok) return res.error ?? 'The item could not be renamed.';
        const parent = oldRel.includes('/') ? oldRel.slice(0, oldRel.lastIndexOf('/')) : '';
        const newRel = parent ? `${parent}/${newName}` : newName;
        this.updateDocAfterRename(oldRel, newRel);
        this.selectedPath = newRel;
        this.selectedIsDir = node?.type === 'dir';
        if (this.selectedIsDir) {
          this.currentDir = newRel;
          this.updateTreePath();
        }
        this.applyResult(res);
        this.renderCrumb();
        return undefined;
      },
    });
  }

  private hasSelection(): boolean {
    if (!this.selectedPath) {
      this.msg('Select a file or folder in the tree first.', true);
      return false;
    }
    return true;
  }

  private copySelected(): void {
    if (!this.hasSelection()) return;
    const rel = this.selectedPath!;
    const node = this.treeView?.nodes.find((n) => n.path === rel);
    this.clipboard = { repoId: this.currentRepoId, path: rel, name: rel.split('/').pop() ?? rel, isDir: node?.type === 'dir' };
    this.updateTreeActions();
    this.msg(`Copied '${rel}' to the IDE clipboard. Select a folder and click Paste.`);
  }

  private async pasteClipboard(): Promise<void> {
    const clip = this.clipboard;
    if (!clip) {
      this.msg('Nothing to paste. Select a file or folder and click Copy first.', true);
      return;
    }
    try {
      const res = await this.core.tabIde({
        type: 'copyPath',
        repoId: this.currentRepoId,
        fromRepoId: clip.repoId,
        path: clip.path,
        toDir: this.currentDir,
      });
      if (!res.ok) {
        this.msg(res.error ?? 'The item could not be pasted.', true);
        return;
      }
      this.selectedPath = res.path ?? clip.path;
      this.selectedIsDir = clip.isDir;
      this.applyResult(res);
      this.updateTreePath();
      this.renderTree();
      this.msg(res.notice ?? 'Pasted.');
    } catch {
      this.msg('The item could not be pasted.', true);
    }
  }

  private openMoveModal(): void {
    if (!this.hasSelection()) return;
    const oldRel = this.selectedPath!;
    const node = this.treeView?.nodes.find((n) => n.path === oldRel);
    const isDir = node?.type === 'dir';
    this.openModal({
      title: `Move ${isDir ? 'folder' : 'file'} '${oldRel}'`,
      fields: [{ name: 'dest', label: 'Destination folder (relative to the repository, blank = root)', placeholder: 'src' }],
      submitLabel: 'Move here',
      onSubmit: async (values) => {
        const toDir = (values.dest ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
        const res = await this.core.tabIde({ type: 'movePath', repoId: this.currentRepoId, path: oldRel, toDir });
        if (!res.ok) return res.error ?? 'The item could not be moved.';
        const newRel = res.path ?? oldRel;
        this.updateDocAfterRename(oldRel, newRel);
        this.selectedPath = newRel;
        this.selectedIsDir = isDir;
        this.currentDir = newRel.includes('/') ? newRel.slice(0, newRel.lastIndexOf('/')) : '';
        const parts = this.currentDir ? this.currentDir.split('/') : [];
        let prefix = '';
        for (const part of parts) {
          prefix = prefix ? `${prefix}/${part}` : part;
          this.collapsed.delete(prefix);
        }
        this.applyResult(res);
        this.updateTreePath();
        this.renderTree();
        this.msg(res.notice ?? `Moved '${oldRel}' to '${newRel}'.`);
        return undefined;
      },
    });
  }

  private updateDocAfterRename(oldRel: string, newRel: string): void {
    if (!this.doc || this.docRepoId !== this.currentRepoId) return;
    if (this.docRel === oldRel) {
      this.docRel = newRel;
      this.doc.path = this.fullPath(newRel);
      this.doc.name = newRel.split('/').pop() ?? newRel;
      this.nameEl.value = this.doc.name;
    } else if (this.docRel.startsWith(`${oldRel}/`)) {
      const next = newRel + this.docRel.slice(oldRel.length);
      this.docRel = next;
      this.doc.path = this.fullPath(next);
    } else {
      return;
    }
    this.currentDir = this.docRel.includes('/') ? this.docRel.slice(0, this.docRel.lastIndexOf('/')) : '';
    this.updateTreePath();
  }

  private async deleteSelected(): Promise<void> {
    if (!this.selectedPath) {
      this.msg('Select a file or folder in the tree first.', true);
      return;
    }
    const rel = this.selectedPath;
    const node = this.treeView?.nodes.find((n) => n.path === rel);
    const label = node?.type === 'dir' ? 'folder' : 'file';
    if (!confirm(`Delete ${label} '${rel}' from '${this.repo()?.name ?? this.currentRepoId}'? This cannot be undone from the IDE.`)) return;
    const res = await this.core.tabIde({ type: 'deletePath', repoId: this.currentRepoId, path: rel });
    if (!res.ok) {
      this.msg(res.error ?? 'The item could not be deleted.', true);
      return;
    }
    if (this.doc && this.docRepoId === this.currentRepoId && (this.docRel === rel || this.docRel.startsWith(`${rel}/`))) {
      this.clearDocState(true);
    }
    this.selectedPath = null;
    this.selectedIsDir = false;
    if (this.currentDir === rel || this.currentDir.startsWith(`${rel}/`)) {
      this.currentDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    }
    this.updateTreePath();
    this.applyResult(res);
    this.msg(res.notice ?? `Deleted '${rel}'.`);
  }

  private async uploadFiles(): Promise<void> {
    const files = Array.from(this.uploadInput.files ?? []);
    this.uploadInput.value = '';
    if (!files.length) return;
    const target = this.fullPath(this.currentDir, this.currentRepoId);
    try {
      const report = await this.core.importFiles(files, target, true);
      if (report.ok > 0) {
        await this.refreshCurrentTree();
        this.msg(`Imported ${plural(report.ok, 'file')} into /${this.currentDir || ''}.`);
      }
      if (report.failed.length) this.msg(`Imported ${report.ok}; ${report.failed.length} failed.`, true);
      else if (!report.ok) this.msg('No files were imported.', true);
    } catch {
      this.msg('The files could not be imported.', true);
    }
  }

  private async addOrEditReadme(): Promise<void> {
    const existing = this.treeView?.nodes.find((n) => n.depth === 0 && n.type === 'file' && /^readme(\.(md|txt|markdown))?$/i.test(n.name));
    if (existing) {
      this.setGhTab('code');
      await this.openFile(this.fullPath(existing.path), existing.path);
      return;
    }
    const repo = this.repo();
    const content = `# ${repo?.name ?? 'repository'}\n\n${repo?.description || 'A repository in XZvac.'}\n`;
    const res = await this.core.tabWriteText(null, 'README.md', content, '\n', false, this.repoRootPath());
    if (!res.ok) {
      this.msg(res.error, true);
      return;
    }
    await this.refreshCurrentTree();
    this.setGhTab('code');
    await this.openFile(res.path, 'README.md');
  }

  // ------------------------------------------------------------------ commits / branches

  private openNewBranchModal(): void {
    this.openModal({
      title: 'Create a branch',
      fields: [{ name: 'name', label: 'Branch name', required: true, placeholder: 'feature/idea' }],
      submitLabel: 'Create branch',
      onSubmit: async (values) => {
        const res = await this.core.tabIde({ type: 'branchCreate', repoId: this.currentRepoId, name: values.name!.trim() });
        if (!res.ok) return res.error ?? 'The branch could not be created.';
        this.applyResult(res);
        this.msg(res.notice ?? 'Branch created.');
        return undefined;
      },
    });
  }

  private async switchBranch(name: string): Promise<void> {
    if (!name) return;
    const res = await this.runRepo({ type: 'branchSwitch', repoId: this.currentRepoId, name });
    if (res.ok) this.msg(res.notice ?? `Switched to ${name}.`);
  }

  private async toggleStar(): Promise<void> {
    const repo = this.repo();
    if (!repo) return;
    const res = await this.runRepo({ type: 'updateRepo', repoId: this.currentRepoId, patch: { starred: !repo.starred } });
    if (res.ok) this.msg(res.notice ?? 'Repository updated.');
  }

  private renderCommits(): void {
    const view = this.repoView;
    if (!view) return;
    this.commitsBranchEl.textContent = `${view.currentBranch} | ${plural(view.commits.length, 'commit')}`;
    this.commitListEl.replaceChildren();
    this.commitListEl.classList.toggle('has-detail', this.commitDetail !== null);
    if (this.viewError) this.commitListEl.append(mk('div', 'gh-empty', this.viewError));
    if (!view.commits.length) this.commitListEl.append(mk('div', 'gh-empty', 'No commits yet. Save a file and use Commit changes.'));
    for (const c of view.commits) {
      const item = mk('button', `gh-item${this.commitDetail?.commit.id === c.id ? ' active' : ''}`);
      item.type = 'button';
      const main = mk('div', 'gh-item-main');
      main.append(mk('span', 'gh-item-title', `${c.id} ${c.message}`), mk('small', '', `${c.branch} | ${formatWhen(c.at)} | ${plural(c.files, 'file')} | +${c.added} -${c.removed}`));
      item.append(main);
      item.addEventListener('click', () => void this.openCommitDetail(c.id));
      this.commitListEl.append(item);
    }
    const detail = this.commitDetail;
    this.commitDetailEl.hidden = detail === null;
    this.commitDetailEl.replaceChildren();
    if (!detail) return;
    const c = detail.commit;
    const head = mk('div', 'gh-detail-head');
    head.append(mk('strong', 'gh-detail-title', c.message));
    const back = mk('button', 'mini', 'Back');
    back.type = 'button';
    back.addEventListener('click', () => {
      this.commitDetail = null;
      this.renderCommits();
    });
    head.append(mk('span', 'gh-badge', c.id), back);
    this.commitDetailEl.append(head);
    this.commitDetailEl.append(mk('div', 'gh-detail-meta', `Commit ${c.id} on ${c.branch} | user | ${formatWhen(c.at)} | parent ${c.parent ?? 'none'} | ${plural(c.files, 'file')} changed, +${c.added} -${c.removed}`));
    const changes = mk('div', 'gh-changes');
    for (const ch of c.changes) {
      const row = mk('div', 'gh-change-row');
      row.append(mk('span', 'gh-change-path', `${ch.status === 'added' ? 'A' : ch.status === 'deleted' ? 'D' : 'M'} ${ch.path}`), mk('span', 'gh-add', `+${ch.added}`), mk('span', 'gh-del', `-${ch.removed}`));
      if (ch.truncated) row.append(mk('span', 'gh-muted', '(large)'));
      changes.append(row);
    }
    this.commitDetailEl.append(changes);
    for (const d of detail.diffs) {
      const box = mk('div', 'gh-diff');
      const h = mk('div', 'gh-diff-head');
      h.append(mk('span', '', `${d.status === 'added' ? 'A' : d.status === 'deleted' ? 'D' : 'M'} ${d.path}`), mk('span', 'gh-add', `+${d.added}`), mk('span', 'gh-del', `-${d.removed}`));
      box.append(h);
      if (d.before !== undefined) box.append(mk('pre', 'gh-diff-before', d.before.split('\n').map((l) => `- ${l}`).join('\n')));
      if (d.after !== undefined) box.append(mk('pre', 'gh-diff-after', d.after.split('\n').map((l) => `+ ${l}`).join('\n')));
      if (d.truncated || (d.before === undefined && d.after === undefined)) {
        box.append(mk('div', 'gh-muted', d.truncated ? 'Diff preview was truncated; large or binary content is not archived.' : 'No archived diff preview for this file.'));
      }
      this.commitDetailEl.append(box);
    }
  }

  private async openCommitDetail(commitId: string): Promise<void> {
    try {
      const res = await this.core.tabIde({ type: 'commitDetail', repoId: this.currentRepoId, commitId });
      if (!res.ok || !res.commitDetail) {
        this.viewError = res.error ?? 'The commit could not be loaded.';
        this.renderCommits();
        return;
      }
      this.commitDetail = res.commitDetail;
      this.renderCommits();
    } catch {
      this.viewError = 'The commit could not be loaded.';
      this.renderCommits();
    }
  }

  // ------------------------------------------------------------------ issues

  private issueFilter(): 'open' | 'closed' | 'all' {
    const v = this.issueFilterSel.value;
    return v === 'closed' || v === 'all' ? v : 'open';
  }

  private renderIssues(): void {
    const view = this.repoView;
    if (!view) return;
    const all = view.issues;
    const filter = this.issueFilter();
    const filtered = all.filter((i) => filter === 'all' || i.state === filter);
    this.issueListEl.replaceChildren();
    this.issueListEl.classList.toggle('has-detail', this.selectedIssue !== null);
    if (this.viewError) this.issueListEl.append(mk('div', 'gh-empty', this.viewError));
    if (!filtered.length) this.issueListEl.append(mk('div', 'gh-empty', filter === 'open' ? 'No open issues. Use New issue to report one.' : 'No issues here.'));
    for (const issue of filtered) {
      const item = mk('button', `gh-item${this.selectedIssue === issue.number ? ' active' : ''}`);
      item.type = 'button';
      const main = mk('div', 'gh-item-main');
      main.append(mk('span', 'gh-item-title', `#${issue.number} ${issue.title}`), mk('small', '', `${issue.labels.join(', ') || 'no labels'} | ${plural(issue.comments.length, 'comment')} | ${formatWhen(issue.createdAt)}`));
      item.append(mk('span', `gh-item-state ${issue.state}`, issue.state === 'open' ? 'Open' : 'Closed'), main);
      item.addEventListener('click', () => {
        this.selectedIssue = issue.number;
        this.viewError = '';
        this.renderIssues();
      });
      this.issueListEl.append(item);
    }
    const issue = all.find((i) => i.number === this.selectedIssue) ?? null;
    this.issueDetailEl.hidden = issue === null;
    this.issueDetailEl.replaceChildren();
    if (!issue) return;
    this.renderIssueDetail(issue);
  }

  private renderIssueDetail(issue: IdeIssue): void {
    const head = mk('div', 'gh-detail-head');
    head.append(mk('strong', 'gh-detail-title', `#${issue.number} ${issue.title}`), mk('span', `gh-item-state ${issue.state}`, issue.state === 'open' ? 'Open' : 'Closed'));
    const spacer = mk('span', 'spacer');
    const toggle = mk('button', 'tb-btn', issue.state === 'open' ? 'Close issue' : 'Reopen issue');
    toggle.id = 'gh-issue-toggle';
    toggle.type = 'button';
    toggle.addEventListener('click', () => void this.setIssueState(issue.number, issue.state === 'open' ? 'closed' : 'open'));
    const back = mk('button', 'mini', 'Back');
    back.type = 'button';
    back.addEventListener('click', () => {
      this.selectedIssue = null;
      this.viewError = '';
      this.renderIssues();
    });
    head.append(spacer, toggle, back);
    this.issueDetailEl.append(head);
    const metaParts = [`opened ${formatWhen(issue.createdAt)} by ${issue.author}`];
    if (issue.labels.length) metaParts.push(`labels: ${issue.labels.join(', ')}`);
    this.issueDetailEl.append(mk('div', 'gh-detail-meta', metaParts.join(' | ')));
    this.issueDetailEl.append(mk('div', 'gh-body', issue.body || '(no description)'));
    for (const c of issue.comments) {
      const box = mk('div', 'gh-comment');
      box.append(mk('div', 'gh-comment-head', `${c.author} commented ${formatWhen(c.at)}`), mk('div', 'gh-comment-body', c.body));
      this.issueDetailEl.append(box);
    }
    const ta = mk('textarea', '');
    ta.id = 'gh-issue-comment';
    ta.rows = 2;
    ta.placeholder = 'Leave a comment';
    ta.spellcheck = false;
    const btn = mk('button', 'tb-btn primary', 'Comment');
    btn.id = 'gh-issue-comment-btn';
    btn.type = 'button';
    btn.addEventListener('click', () => void this.commentIssue(issue.number, ta.value));
    const actions = mk('div', 'gh-detail-actions');
    actions.append(btn);
    this.issueDetailEl.append(ta, actions);
  }

  private openNewIssueModal(): void {
    this.openModal({
      title: 'New issue',
      fields: [
        { name: 'title', label: 'Title', required: true, placeholder: 'Something is broken' },
        { name: 'body', label: 'Description', type: 'textarea', rows: 4, placeholder: 'What happened?' },
        { name: 'labels', label: 'Labels (comma separated: bug, enhancement, question, documentation)', placeholder: 'bug' },
      ],
      submitLabel: 'Submit new issue',
      onSubmit: async (values) => {
        const labels = values.labels!.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
        const res = await this.core.tabIde({ type: 'issueCreate', repoId: this.currentRepoId, title: values.title!, body: values.body ?? '', labels });
        if (!res.ok) return res.error ?? 'The issue could not be created.';
        this.selectedIssue = res.repo?.issues[0]?.number ?? null;
        this.issueFilterSel.value = 'open';
        this.applyResult(res);
        this.msg(res.notice ?? 'Issue created.');
        return undefined;
      },
    });
  }

  private async commentIssue(number: number, body: string): Promise<void> {
    if (!body.trim()) {
      this.viewError = 'Type a comment first.';
      this.renderIssues();
      return;
    }
    const res = await this.core.tabIde({ type: 'issueComment', repoId: this.currentRepoId, number, body });
    if (!res.ok) {
      this.viewError = res.error ?? 'The comment could not be added.';
      this.renderIssues();
      return;
    }
    this.applyResult(res);
  }

  private async setIssueState(number: number, state: 'open' | 'closed'): Promise<void> {
    const res = await this.core.tabIde({ type: 'issueState', repoId: this.currentRepoId, number, state });
    if (!res.ok) {
      this.viewError = res.error ?? 'The issue could not be updated.';
      this.renderIssues();
      return;
    }
    this.applyResult(res);
  }

  // ------------------------------------------------------------------ pull requests

  private prFilter(): 'open' | 'closed' | 'merged' | 'all' {
    const v = this.prFilterSel.value;
    return v === 'closed' || v === 'merged' || v === 'all' ? v : 'open';
  }

  private renderPrs(): void {
    const view = this.repoView;
    if (!view) return;
    const all = view.prs;
    const filter = this.prFilter();
    const filtered = all.filter((p) => filter === 'all' || p.state === filter);
    this.prListEl.replaceChildren();
    this.prListEl.classList.toggle('has-detail', this.selectedPr !== null);
    if (this.viewError) this.prListEl.append(mk('div', 'gh-empty', this.viewError));
    if (!filtered.length) this.prListEl.append(mk('div', 'gh-empty', filter === 'open' ? 'No open pull requests. Create a branch, commit, then open one.' : 'No pull requests here.'));
    for (const pr of filtered) {
      const item = mk('button', `gh-item${this.selectedPr === pr.number ? ' active' : ''}`);
      item.type = 'button';
      const main = mk('div', 'gh-item-main');
      main.append(mk('span', 'gh-item-title', `#${pr.number} ${pr.title}`), mk('small', '', `${pr.head} -> ${pr.base} | ${plural(pr.files, 'file')} | +${pr.added} -${pr.removed} | ${plural(pr.comments.length, 'comment')}`));
      item.append(mk('span', `gh-item-state ${pr.state}`, pr.state === 'open' ? 'Open' : pr.state === 'merged' ? 'Merged' : 'Closed'), main);
      item.addEventListener('click', () => {
        this.selectedPr = pr.number;
        this.viewError = '';
        this.renderPrs();
      });
      this.prListEl.append(item);
    }
    const pr = all.find((p) => p.number === this.selectedPr) ?? null;
    this.prDetailEl.hidden = pr === null;
    this.prDetailEl.replaceChildren();
    if (!pr) return;
    this.renderPrDetail(pr);
  }

  private renderPrDetail(pr: IdePullRequest): void {
    const head = mk('div', 'gh-detail-head');
    head.append(mk('strong', 'gh-detail-title', `#${pr.number} ${pr.title}`), mk('span', `gh-item-state ${pr.state}`, pr.state === 'open' ? 'Open' : pr.state === 'merged' ? 'Merged' : 'Closed'));
    const spacer = mk('span', 'spacer');
    if (pr.state === 'open') {
      const merge = mk('button', 'tb-btn primary', 'Merge pull request');
      merge.id = 'gh-pr-merge';
      merge.type = 'button';
      merge.addEventListener('click', () => void this.prAction(pr.number, 'merge'));
      head.append(merge);
    }
    if (pr.state !== 'merged') {
      const toggle = mk('button', 'tb-btn', pr.state === 'open' ? 'Close pull request' : 'Reopen pull request');
      toggle.id = 'gh-pr-toggle';
      toggle.type = 'button';
      toggle.addEventListener('click', () => void this.prAction(pr.number, pr.state === 'open' ? 'close' : 'reopen'));
      head.append(toggle);
    }
    const back = mk('button', 'mini', 'Back');
    back.type = 'button';
    back.addEventListener('click', () => {
      this.selectedPr = null;
      this.viewError = '';
      this.renderPrs();
    });
    head.append(spacer, back);
    this.prDetailEl.append(head);
    this.prDetailEl.append(mk('div', 'gh-detail-meta', `user wants to merge ${pr.head} into ${pr.base} | opened ${formatWhen(pr.createdAt)}${pr.mergedAt ? ` | merged ${formatWhen(pr.mergedAt)}` : ''}`));
    this.prDetailEl.append(mk('div', 'gh-body', pr.body || '(no description)'));
    this.prDetailEl.append(mk('div', 'gh-detail-meta', `${plural(pr.files, 'file')} changed, +${pr.added} -${pr.removed}`));
    const changes = mk('div', 'gh-changes');
    for (const ch of pr.changes) {
      const row = mk('div', 'gh-change-row');
      row.append(mk('span', 'gh-change-path', `${ch.status === 'added' ? 'A' : ch.status === 'deleted' ? 'D' : 'M'} ${ch.path}`), mk('span', 'gh-add', `+${ch.added}`), mk('span', 'gh-del', `-${ch.removed}`));
      changes.append(row);
    }
    this.prDetailEl.append(changes);
    for (const c of pr.comments) {
      const box = mk('div', 'gh-comment');
      box.append(mk('div', 'gh-comment-head', `${c.author} commented ${formatWhen(c.at)}`), mk('div', 'gh-comment-body', c.body));
      this.prDetailEl.append(box);
    }
    const ta = mk('textarea', '');
    ta.id = 'gh-pr-comment';
    ta.rows = 2;
    ta.placeholder = 'Leave a comment';
    ta.spellcheck = false;
    const btn = mk('button', 'tb-btn primary', 'Comment');
    btn.id = 'gh-pr-comment-btn';
    btn.type = 'button';
    btn.addEventListener('click', () => void this.commentPr(pr.number, ta.value));
    const actions = mk('div', 'gh-detail-actions');
    actions.append(btn);
    this.prDetailEl.append(ta, actions);
  }

  private openNewPrModal(): void {
    const view = this.repoView;
    if (!view) return;
    const branches = view.branches.map((b) => b.name);
    const defaults = view.branches.map((b) => ({ value: b.name, label: b.name }));
    const current = view.currentBranch;
    const headDefault = current !== 'main' ? current : branches.find((b) => b !== 'main') ?? current;
    this.openModal({
      title: 'Open a pull request',
      fields: [
        { name: 'title', label: 'Title', required: true, placeholder: 'Describe the change' },
        { name: 'body', label: 'Description', type: 'textarea', rows: 3 },
        { name: 'head', label: 'Compare (head branch)', type: 'select', value: headDefault, options: defaults },
        { name: 'base', label: 'Base branch', type: 'select', value: 'main', options: defaults },
      ],
      submitLabel: 'Create pull request',
      onSubmit: async (values) => {
        const res = await this.core.tabIde({
          type: 'prCreate',
          repoId: this.currentRepoId,
          title: values.title!,
          body: values.body ?? '',
          head: values.head ?? headDefault,
          base: values.base ?? 'main',
        });
        if (!res.ok) return res.error ?? 'The pull request could not be created.';
        this.selectedPr = res.repo?.prs[0]?.number ?? null;
        this.prFilterSel.value = 'open';
        this.applyResult(res);
        this.msg(res.notice ?? 'Pull request created.');
        return undefined;
      },
    });
  }

  private async commentPr(number: number, body: string): Promise<void> {
    if (!body.trim()) {
      this.viewError = 'Type a comment first.';
      this.renderPrs();
      return;
    }
    const res = await this.core.tabIde({ type: 'prComment', repoId: this.currentRepoId, number, body });
    if (!res.ok) {
      this.viewError = res.error ?? 'The comment could not be added.';
      this.renderPrs();
      return;
    }
    this.applyResult(res);
  }

  private async prAction(number: number, action: 'merge' | 'close' | 'reopen'): Promise<void> {
    const res = await this.core.tabIde({ type: 'prAction', repoId: this.currentRepoId, number, action });
    if (!res.ok) {
      this.viewError = res.error ?? 'The pull request could not be updated.';
      this.renderPrs();
      return;
    }
    this.applyResult(res);
    this.msg(res.notice ?? 'Pull request updated.');
  }

  // ------------------------------------------------------------------ actions / checks

  private renderActions(): void {
    const view = this.repoView;
    if (!view) return;
    this.runListEl.replaceChildren();
    this.runListEl.classList.toggle('has-detail', this.selectedRun !== null);
    if (this.viewError) this.runListEl.append(mk('div', 'gh-empty', this.viewError));
    if (!view.runs.length) this.runListEl.append(mk('div', 'gh-empty', 'No workflow runs yet. Use Run workflow: Checks.'));
    for (const run of view.runs) {
      const item = mk('button', `gh-item${this.selectedRun === run.id ? ' active' : ''}`);
      item.type = 'button';
      const main = mk('div', 'gh-item-main');
      main.append(mk('span', 'gh-item-title', `${run.title} #${run.number}`), mk('small', '', `${run.conclusion} | ${formatWhen(run.at)}`));
      item.append(mk('span', `gh-item-state ${run.conclusion === 'success' ? 'open' : run.conclusion === 'failure' ? 'closed' : ''}`, run.conclusion), main);
      item.addEventListener('click', () => {
        this.selectedRun = run.id;
        this.viewError = '';
        this.renderActions();
      });
      this.runListEl.append(item);
    }
    const run: IdeWorkflowRun | undefined = view.runs.find((r) => r.id === this.selectedRun);
    this.runDetailEl.hidden = !run;
    this.runDetailEl.replaceChildren();
    if (!run) return;
    const head = mk('div', 'gh-detail-head');
    head.append(mk('strong', 'gh-detail-title', `${run.title} #${run.number}`), mk('span', 'gh-badge', run.conclusion));
    const spacer = mk('span', 'spacer');
    const back = mk('button', 'mini', 'Back');
    back.type = 'button';
    back.addEventListener('click', () => {
      this.selectedRun = null;
      this.renderActions();
    });
    head.append(spacer, back);
    this.runDetailEl.append(head, mk('div', 'gh-detail-meta', formatWhen(run.at)));
    for (const r of run.results) {
      const row = mk('div', 'gh-result');
      row.append(mk('span', `gh-result-status ${r.status}`, r.status === 'pass' ? 'PASS' : r.status === 'warn' ? 'WARN' : 'FAIL'), mk('span', 'gh-result-name', r.name), mk('span', 'gh-muted', r.detail));
      this.runDetailEl.append(row);
    }
  }

  private async runChecks(): Promise<void> {
    const res = await this.core.tabIde({ type: 'runChecks', repoId: this.currentRepoId });
    if (!res.ok) {
      this.viewError = res.error ?? 'The checks could not run.';
      this.renderActions();
      return;
    }
    this.selectedRun = res.repo?.runs[0]?.id ?? null;
    this.applyResult(res);
    this.msg(res.notice ?? 'Checks completed.');
  }

  // ------------------------------------------------------------------ releases

  private renderReleases(): void {
    const view = this.repoView;
    if (!view) return;
    this.releaseListEl.replaceChildren();
    this.releaseListEl.classList.toggle('has-detail', this.selectedRelease !== null);
    if (this.viewError) this.releaseListEl.append(mk('div', 'gh-empty', this.viewError));
    if (!view.releases.length) this.releaseListEl.append(mk('div', 'gh-empty', 'No releases yet. Use New release to tag one.'));
    for (const rel of view.releases) {
      const item = mk('button', `gh-item${this.selectedRelease === rel.id ? ' active' : ''}`);
      item.type = 'button';
      const main = mk('div', 'gh-item-main');
      main.append(mk('span', 'gh-item-title', `${rel.tag} - ${rel.title}`), mk('small', '', `${formatWhen(rel.at)}${rel.commitId ? ` | ${rel.commitId}` : ''}`));
      item.append(main);
      item.addEventListener('click', () => {
        this.selectedRelease = rel.id;
        this.viewError = '';
        this.renderReleases();
      });
      this.releaseListEl.append(item);
    }
    const rel: IdeRelease | undefined = view.releases.find((r) => r.id === this.selectedRelease);
    this.releaseDetailEl.hidden = !rel;
    this.releaseDetailEl.replaceChildren();
    if (!rel) return;
    const head = mk('div', 'gh-detail-head');
    head.append(mk('strong', 'gh-detail-title', `${rel.tag} - ${rel.title}`), mk('span', 'gh-badge', 'Release'));
    const spacer = mk('span', 'spacer');
    const back = mk('button', 'mini', 'Back');
    back.type = 'button';
    back.addEventListener('click', () => {
      this.selectedRelease = null;
      this.renderReleases();
    });
    head.append(spacer, back);
    this.releaseDetailEl.append(head, mk('div', 'gh-detail-meta', `published ${formatWhen(rel.at)} by ${rel.author}${rel.commitId ? ` | commit ${rel.commitId}` : ''}`));
    this.releaseDetailEl.append(mk('div', 'gh-body', rel.body || '(no release notes)'));
  }

  private openNewReleaseModal(): void {
    const view = this.repoView;
    if (!view) return;
    const commitOptions = [{ value: '', label: `Latest on ${view.currentBranch}` }, ...view.commits.slice(0, 20).map((c) => ({ value: c.id, label: `${c.id} ${c.message}` }))];
    this.openModal({
      title: 'New release',
      fields: [
        { name: 'tag', label: 'Tag', required: true, placeholder: 'v1.0.0' },
        { name: 'title', label: 'Title', placeholder: 'First release' },
        { name: 'body', label: 'Release notes', type: 'textarea', rows: 4 },
        { name: 'commit', label: 'Target commit', type: 'select', value: '', options: commitOptions },
      ],
      submitLabel: 'Publish release',
      onSubmit: async (values) => {
        const req: IdeRequest = {
          type: 'releaseCreate',
          repoId: this.currentRepoId,
          tag: values.tag!.trim(),
          title: values.title ?? '',
          body: values.body ?? '',
        };
        if (values.commit) req.commitId = values.commit;
        const res = await this.core.tabIde(req);
        if (!res.ok) return res.error ?? 'The release could not be published.';
        this.selectedRelease = res.repo?.releases[0]?.id ?? null;
        this.applyResult(res);
        this.msg(res.notice ?? 'Release published.');
        return undefined;
      },
    });
  }

  // ------------------------------------------------------------------ repo actions

  private openDuplicateModal(): void {
    const repo = this.repo();
    if (!repo) return;
    this.openModal({
      title: 'Duplicate repository',
      fields: [{ name: 'name', label: 'New repository name', value: `${repo.name}-copy`, required: true }],
      submitLabel: 'Create duplicate',
      onSubmit: async (values) => {
        if (this.dirty && !confirm('Discard the unsaved changes in this tab and switch to the duplicate?')) return 'Unsaved changes were kept.';
        const res = await this.core.tabIde({ type: 'duplicateRepo', repoId: this.currentRepoId, name: values.name!.trim() });
        if (!res.ok) return res.error ?? 'The repository could not be duplicated.';
        this.clearDocState(true);
        this.currentRepoId = res.repo?.repo.id ?? this.currentRepoId;
        this.selectedPath = null;
        this.selectedIsDir = false;
        this.currentDir = '';
        this.collapsed.clear();
        this.ghTab = 'code';
        this.applyResult(res);
        this.msg(res.notice ?? 'Repository duplicated.');
        return undefined;
      },
    });
  }

  private async deleteRepo(): Promise<void> {
    const repo = this.repo();
    if (!repo) return;
    if (repo.isDefault) {
      this.msg("The default 'home' repository cannot be deleted.", true);
      return;
    }
    if (!confirm(`Delete repository '${repo.name}'? Its files, commits, issues and pull requests will be removed from XZvac.`)) return;
    const res = await this.core.tabIde({ type: 'deleteRepo', repoId: this.currentRepoId });
    if (!res.ok) {
      this.msg(res.error ?? 'The repository could not be deleted.', true);
      return;
    }
    this.clearDocState(true);
    this.currentRepoId = HOME_REPO;
    this.selectedPath = null;
    this.selectedIsDir = false;
    this.currentDir = '';
    this.collapsed.clear();
    this.ghTab = 'code';
    this.applyResult(res);
    await this.refreshCurrentTree();
    this.msg(res.notice ?? 'Repository deleted.');
  }

  private openNewRepoModal(): void {
    this.openModal({
      title: 'Create a new repository',
      fields: [
        { name: 'name', label: 'Repository name', required: true, placeholder: 'my-project' },
        { name: 'description', label: 'Description', type: 'textarea', rows: 2, placeholder: 'What is this project?' },
        { name: 'readme', label: 'Initialize this repository with a README', type: 'checkbox', value: 'yes' },
      ],
      submitLabel: 'Create repository',
      onSubmit: async (values) => {
        if (this.dirty && !confirm('Discard the unsaved changes in this tab and switch to the new repository?')) return 'Unsaved changes were kept.';
        const res = await this.core.tabIde({
          type: 'createRepo',
          input: {
            name: values.name!.trim(),
            description: values.description ?? '',
            initReadme: values.readme === 'yes',
          },
        });
        if (!res.ok) return res.error ?? 'The repository could not be created.';
        this.clearDocState(true);
        this.currentRepoId = res.repo?.repo.id ?? this.currentRepoId;
        this.selectedPath = null;
        this.selectedIsDir = false;
        this.currentDir = '';
        this.collapsed.clear();
        this.selectedIssue = null;
        this.selectedPr = null;
        this.commitDetail = null;
        this.selectedRun = null;
        this.selectedRelease = null;
        this.ghTab = 'code';
        this.applyResult(res);
        this.msg(res.notice ?? 'Repository created.');
        return undefined;
      },
    });
  }

  // ------------------------------------------------------------------ modal

  private openModal(opts: {
    title: string;
    fields: ModalField[];
    submitLabel?: string;
    onSubmit: (values: Record<string, string>) => Promise<string | undefined>;
  }): void {
    this.modalOnSubmit = opts.onSubmit;
    this.modalTitleEl.textContent = opts.title;
    this.modalMsgEl.textContent = '';
    this.modalFieldsEl.replaceChildren();
    byId('gh-modal-ok').textContent = opts.submitLabel ?? 'OK';
    for (const f of opts.fields) {
      const label = mk('label', f.type === 'checkbox' ? 'gh-check' : '');
      const type = f.type ?? 'text';
      let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      if (type === 'textarea') {
        const ta = mk('textarea');
        ta.rows = f.rows ?? 4;
        ta.value = f.value ?? '';
        if (f.placeholder) ta.placeholder = f.placeholder;
        ta.spellcheck = false;
        input = ta;
      } else if (type === 'select') {
        const sel = mk('select');
        for (const o of f.options ?? []) {
          const opt = document.createElement('option');
          opt.value = o.value;
          opt.textContent = o.label;
          sel.append(opt);
        }
        sel.value = f.value ?? '';
        input = sel;
      } else if (type === 'checkbox') {
        const cb = mk('input');
        cb.type = 'checkbox';
        cb.checked = f.value === 'yes';
        input = cb;
      } else {
        const text = mk('input');
        text.type = 'text';
        text.value = f.value ?? '';
        if (f.placeholder) text.placeholder = f.placeholder;
        text.spellcheck = false;
        text.autocomplete = 'off';
        input = text;
      }
      input.id = `gh-dlg-${f.name}`;
      input.dataset.field = f.name;
      if (f.required) input.dataset.required = 'yes';
      if (type === 'checkbox') label.append(input, mk('span', '', f.label));
      else {
        label.append(mk('span', '', f.label), input);
      }
      this.modalFieldsEl.append(label);
    }
    this.modalEl.hidden = false;
    const first = this.modalFieldsEl.querySelector<HTMLElement>('input, textarea, select');
    first?.focus();
  }

  private closeModal(): void {
    if (this.modalEl.hidden) return;
    this.modalEl.hidden = true;
    this.modalOnSubmit = null;
    this.modalBusy = false;
    this.modalFieldsEl.replaceChildren();
    this.modalMsgEl.textContent = '';
  }

  private async submitModal(): Promise<void> {
    if (this.modalBusy || !this.modalOnSubmit) return;
    const values: Record<string, string> = {};
    const controls = Array.from(this.modalFieldsEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-field]'));
    for (const c of controls) {
      const name = c.dataset.field!;
      if (c instanceof HTMLInputElement && c.type === 'checkbox') values[name] = c.checked ? 'yes' : '';
      else values[name] = c.value;
    }
    for (const c of controls) {
      if (c.dataset.required !== 'yes') continue;
      const name = c.dataset.field!;
      if (!values[name]?.trim()) {
        const label = c.closest('label');
        const caption = label?.querySelector('span')?.textContent ?? name;
        this.modalMsgEl.textContent = `Fill in ${caption}.`;
        c.focus();
        return;
      }
    }
    this.modalBusy = true;
    this.modalMsgEl.textContent = '';
    try {
      const err = await this.modalOnSubmit(values);
      if (err) {
        this.modalMsgEl.textContent = err;
        return;
      }
      this.closeModal();
    } catch (e) {
      this.modalMsgEl.textContent = (e as Error)?.message ?? String(e);
    } finally {
      this.modalBusy = false;
    }
  }

  // ------------------------------------------------------------------ keyboard / find

  private onTabKeyDown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        e.stopPropagation();
        void this.save();
        return;
      }
      if (k === 'f') {
        e.preventDefault();
        e.stopPropagation();
        this.openFind('find');
        return;
      }
      if (k === 'h') {
        e.preventDefault();
        e.stopPropagation();
        this.openFind('replace');
        return;
      }
      if (k === 'g') {
        e.preventDefault();
        e.stopPropagation();
        this.openFind('goto');
        return;
      }
    }
  }

  private openFind(focus: 'find' | 'replace' | 'goto'): void {
    if (!this.editorVisible) return;
    this.findbar.hidden = false;
    if (focus === 'replace') {
      this.replaceInput.focus();
      this.replaceInput.select();
    } else if (focus === 'goto') {
      this.gotoInput.focus();
      this.gotoInput.select();
    } else {
      this.findInput.focus();
      this.findInput.select();
    }
    this.refreshFindCount();
  }

  private closeFind(): void {
    if (this.findbar.hidden) return;
    this.findbar.hidden = true;
    this.findCountEl.textContent = '';
    this.focus();
  }

  private refreshFindCount(): void {
    const q = this.findInput.value;
    if (!q) {
      this.findCountEl.textContent = '';
      return;
    }
    const n = this.mode === 'large' ? this.large.countMatches(q, this.caseSensitive) : this.small.countMatches(q, this.caseSensitive);
    this.findCountEl.textContent = n === 0 ? 'No matches' : `${n} match${n === 1 ? '' : 'es'}`;
  }

  private findStep(forward: boolean): void {
    const q = this.findInput.value;
    if (!q) return;
    const ok = this.mode === 'large' ? this.large.find(q, this.caseSensitive, forward) : this.small.find(q, this.caseSensitive, forward);
    if (!ok) this.findCountEl.textContent = 'No matches';
    else this.refreshFindCount();
  }

  private replaceOne(): void {
    const q = this.findInput.value;
    if (!q) return;
    const rep = this.replaceInput.value;
    const ok =
      this.mode === 'large'
        ? this.large.replaceOne(q, rep, this.caseSensitive)
        : this.small.replaceOne(q, rep, this.caseSensitive);
    if (!ok) this.findCountEl.textContent = 'No matches';
    else this.refreshFindCount();
  }

  private replaceAll(): void {
    const q = this.findInput.value;
    if (!q) return;
    const rep = this.replaceInput.value;
    const n =
      this.mode === 'large'
        ? this.large.replaceAll(q, rep, this.caseSensitive)
        : this.small.replaceAll(q, rep, this.caseSensitive);
    if (n === 0) {
      this.msg('No matches to replace.', true);
      this.findCountEl.textContent = 'No matches';
      return;
    }
    this.msg(`Replaced ${n} occurrence${n === 1 ? '' : 's'}.`);
    this.refreshFindCount();
  }

  private gotoFromInput(): void {
    const raw = this.gotoInput.value.trim();
    if (!/^\d+$/.test(raw)) {
      this.msg('Type a line number to go to.', true);
      this.gotoInput.focus();
      return;
    }
    const line = Math.max(1, Number(raw));
    if (this.mode === 'large') this.large.gotoLine(line);
    else this.small.gotoLine(line);
    this.closeFind();
  }

  // ------------------------------------------------------------------ lifecycle / prompt

  onShow(): void {
    if (!this.stateView) {
      void this.refreshAll();
    } else {
      void this.refreshCurrentTree();
    }
    this.updateState();
    if (this.editorVisible) {
      if (this.mode === 'large') this.large.onShow();
      else this.small.onShow();
    }
  }

  onHide(): void {
    /* edits stay in the editor buffers */
  }

  requestClose(): boolean {
    if (this.dirty && !confirm(`Close IDE? Unsaved changes to '${this.doc?.name ?? this.nameEl.value}' will be lost.`)) {
      return false;
    }
    this.busy = false;
    this.closeModal();
    this.doc = null;
    this.dirty = false;
    this.onDirty(false);
    this.editorVisible = false;
    this.findbar.hidden = true;
    this.findCountEl.textContent = '';
    this.clearEditor();
    this.nameEl.value = 'untitled.txt';
    this.msg('');
    this.updatePosText(1, 1);
    this.updateEnc();
    this.renderTree();
    this.updateState();
    this.updateEditorChrome();
    return true;
  }

  focus(): void {
    if (this.editorVisible) {
      if (this.mode === 'large') this.large.focus();
      else this.small.focus();
    }
  }

  promptState(): PromptBufferState | null {
    const text = this.currentText();
    if (this.doc === null && !text) return null;
    let cursorLine: number;
    if (this.mode === 'large') cursorLine = this.large.cursorLine1();
    else cursorLine = text.slice(0, this.textEl.selectionStart).split('\n').length;
    return { path: this.doc?.path ?? '', text, cursorLine };
  }

  shutdown(): void {
    this.closeModal();
    this.large.shutdown();
  }
}
