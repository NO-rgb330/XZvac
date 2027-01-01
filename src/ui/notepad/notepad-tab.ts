/**
 * IDE tab: a GitHub-style multi-repository workspace on top of the local XZvac
 * file system. Repositories live in the VFS, each with a file tree, editor,
 * commits, branches, issues, pull requests, actions/checks and releases.
 */
import type {
  CoreApi,
  IdeCommitDetail,
  IdeCommitSummary,
  IdeIssue,
  IdePullRequest,
  IdeRelease,
  IdeRepoSummary,
  IdeRepoView,
  IdeRequest,
  IdeResult,
  IdeStateView,
  IdeTreeNode,
  IdeTreeView,
  IdeWorkflowRun,
  IdeReviewResult,
  IdeReviewScope,
} from '../../shell/protocol';
import type { ReviewFinding } from '../../engine/review';
import { formatBytes } from '../../shell/format';
import { detectLanguage, languageLabel } from '../../lib/languages';
import type { NotepadController, PromptBufferState } from '../tool';
import { SmallEditor } from './small-editor';
import { LargeEditor } from './large-editor';
import { Gutter, treeWindowRange, type GutterMarker } from './util';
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
type GhTab = 'code' | 'issues' | 'prs' | 'commits' | 'actions' | 'releases' | 'review';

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

const GH_TABS: GhTab[] = ['code', 'issues', 'prs', 'commits', 'actions', 'releases', 'review'];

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
    review: byId('gh-view-review'),
  };
  private readonly treePathEl = byId<HTMLButtonElement>('gh-tree-path');
  private readonly treeCrumbsEl = byId('gh-tree-crumbs');
  private readonly undoBtn = byId<HTMLButtonElement>('gh-undo');
  private readonly redoBtn = byId<HTMLButtonElement>('gh-redo');
  private readonly previewToggleBtn = byId<HTMLButtonElement>('nt-preview-toggle');
  private readonly previewEl = byId('gh-preview');
  private readonly previewTitleEl = byId('gh-preview-title');
  private readonly previewMetaEl = byId('gh-preview-meta');
  private readonly previewBodyEl = byId('gh-preview-body');
  private readonly newFolderBtn = byId<HTMLButtonElement>('gh-new-folder');
  private readonly copyBtn = byId<HTMLButtonElement>('gh-copy');
  private readonly pasteBtn = byId<HTMLButtonElement>('gh-paste');
  private readonly moveBtn = byId<HTMLButtonElement>('gh-move');
  private readonly renameBtn = byId<HTMLButtonElement>('gh-rename');
  private readonly deleteBtn = byId<HTMLButtonElement>('gh-delete');
  private readonly openHexBtn = byId<HTMLButtonElement>('gh-open-hex');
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
  // Review
  private readonly reviewScopeSel = byId<HTMLSelectElement>('gh-review-scope');
  private readonly reviewScanBtn = byId<HTMLButtonElement>('gh-review-scan');
  private readonly reviewShowSuppressedEl = byId<HTMLInputElement>('gh-review-show-suppressed');
  private readonly reviewSummaryEl = byId('gh-review-summary');
  private readonly reviewFixesEl = byId('gh-review-fixes');
  private readonly reviewListEl = byId('gh-review-list');
  private readonly reviewCountEl = byId('gh-review-count');
  private readonly reviewSevSel = byId<HTMLSelectElement>('gh-review-sev');
  private readonly reviewStatusSel = byId<HTMLSelectElement>('gh-review-status');
  private readonly reviewFilterInput = byId<HTMLInputElement>('gh-review-filter');
  private readonly reviewFromSel = byId<HTMLSelectElement>('gh-review-from');
  private readonly reviewToSel = byId<HTMLSelectElement>('gh-review-to');
  private readonly reviewPageEl = byId('gh-review-page');
  private readonly reviewBulkEl = byId('gh-review-bulk');
  private readonly diagnosticsEl = byId('nt-diagnostics');
  private readonly diagTextEl = byId('nt-diag-text');
  private readonly diagPrevBtn = byId<HTMLButtonElement>('nt-diag-prev');
  private readonly diagNextBtn = byId<HTMLButtonElement>('nt-diag-next');
  private readonly diagIssueBtn = byId<HTMLButtonElement>('nt-diag-issue');
  private readonly diagSuppressBtn = byId<HTMLButtonElement>('nt-diag-suppress');
  private readonly diagReviewBtn = byId<HTMLButtonElement>('nt-diag-review');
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
  private readonly multiSelected = new Set<string>();
  private anchorPath: string | null = null;
  private dragPaths: string[] | null = null;
  private clipboard: { repoId: string; paths: string[] } | null = null;
  private editorVisible = false;

  // Virtualised file tree
  private treeRows: IdeTreeNode[] = [];
  private readonly treeRowEls = new Map<string, HTMLButtonElement>();
  private static readonly TREE_ROW_H = 26;
  private treeScrollRaf = 0;

  // Lazy section metadata (only the active section is loaded; mutations refresh their own section)
  private metaRepoId = '';
  private meta: {
    issues: IdeIssue[] | null;
    prs: IdePullRequest[] | null;
    commits: IdeCommitSummary[] | null;
    runs: IdeWorkflowRun[] | null;
    releases: IdeRelease[] | null;
  } = { issues: null, prs: null, commits: null, runs: null, releases: null };
  private metaLoading: string | null = null;

  // Inline preview pane
  private previewOpen = false;
  private previewRaf = 0;

  private doc: { path: string; name: string; eol: '\n' | '\r\n'; bom: boolean; readOnly: boolean; language: string } | null = null;
  private docRepoId: string | null = null;
  private docRel = '';
  private mode: EditorMode = 'small';
  private language = 'text';
  private dirty = false;
  private busy = false;
  private editStamp = 0;
  private caseSensitive = false;

  private selectedIssue: number | null = null;
  private selectedPr: number | null = null;
  private commitDetail: IdeCommitDetail | null = null;
  private commitReview: IdeReviewResult | null = null;
  private reviewResult: IdeReviewResult | null = null;
  private reviewRepoId = '';
  private reviewLoading = false;
  private reviewSeq = 0;
  private reviewQueued = false;
  private readonly reviewChecked = new Set<string>();
  private reviewVisibleLimit = 80;
  private reviewFocusIndex = 0;
  private reviewBulkVisible: ReviewFinding[] = [];
  private inlineFindings: ReviewFinding[] = [];
  private inlineDiagIndex = 0;
  private inlineTimer: ReturnType<typeof setTimeout> | undefined;
  private inlineScanSeq = 0;
  private selectedRun: string | null = null;
  private selectedRelease: string | null = null;
  private viewError = '';
  private modalBusy = false;
  private modalOnSubmit: ((values: Record<string, string>) => Promise<string | undefined>) | null = null;

  constructor(
    private readonly core: CoreApi,
    private readonly onDirty: (dirty: boolean) => void,
    private readonly openHexTab?: (path: string) => void,
  ) {
    this.gutter = new Gutter(this.gutterEl);
    this.gutter.setOnLineClick((line) => this.onDiagnosticLine(line));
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
    this.previewToggleBtn.addEventListener('click', () => this.togglePreview());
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
    this.openHexBtn.addEventListener('click', () => this.openInHex());
    this.refreshBtn.addEventListener('click', () => void this.refreshAll());
    this.fileFilterEl.addEventListener('input', () => this.renderTree());
    this.fileFilterEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.fileFilterEl.value) {
        e.preventDefault();
        this.fileFilterEl.value = '';
        this.renderTree();
      }
    });
    this.treePathEl.addEventListener('click', () => this.jumpToFolder(''));
    this.undoBtn.addEventListener('click', () => void this.undoRedo('undo'));
    this.redoBtn.addEventListener('click', () => void this.undoRedo('redo'));
    this.filesEl.addEventListener('scroll', () => {
      if (this.treeScrollRaf) return;
      this.treeScrollRaf = requestAnimationFrame(() => {
        this.treeScrollRaf = 0;
        this.renderTreeWindow();
      });
    });
    this.filesEl.addEventListener('dragover', (e) => {
      if (!this.dragPaths) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      this.filesEl.classList.add('gh-drop-target');
    });
    this.filesEl.addEventListener('dragleave', () => this.filesEl.classList.remove('gh-drop-target'));
    this.filesEl.addEventListener('drop', (e) => {
      if (!this.dragPaths) return;
      e.preventDefault();
      this.filesEl.classList.remove('gh-drop-target');
      const paths = this.dragPaths;
      this.dragPaths = null;
      void this.moveItemsTo(paths, this.currentDir);
    });
    this.treePathEl.addEventListener('dragover', (e) => {
      if (!this.dragPaths) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      this.treePathEl.classList.add('gh-drop-target');
    });
    this.treePathEl.addEventListener('dragleave', () => this.treePathEl.classList.remove('gh-drop-target'));
    this.treePathEl.addEventListener('drop', (e) => {
      if (!this.dragPaths) return;
      e.preventDefault();
      e.stopPropagation();
      this.treePathEl.classList.remove('gh-drop-target');
      const paths = this.dragPaths;
      this.dragPaths = null;
      void this.moveItemsTo(paths, '');
    });
    const treePane = this.filesEl.closest('.gh-tree-pane') as HTMLElement | null;
    treePane?.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && k === 'c') {
        if (this.selectedRels().length) {
          e.preventDefault();
          this.copySelected();
        }
      } else if (mod && !e.shiftKey && !e.altKey && k === 'v') {
        if (this.clipboard) {
          e.preventDefault();
          void this.pasteClipboard();
        }
      } else if (mod && !e.shiftKey && !e.altKey && k === 'a') {
        e.preventDefault();
        this.selectAllVisible();
      } else if (mod && !e.shiftKey && !e.altKey && k === 'z') {
        e.preventDefault();
        void this.undoRedo('undo');
      } else if (mod && ((!e.shiftKey && !e.altKey && k === 'y') || (e.shiftKey && !e.altKey && k === 'z'))) {
        e.preventDefault();
        void this.undoRedo('redo');
      } else if (e.key === 'F2') {
        if (this.selectedRels().length === 1) {
          e.preventDefault();
          this.openRenameModal();
        }
      } else if (e.key === 'Delete') {
        if (this.selectedRels().length) {
          e.preventDefault();
          void this.deleteSelected();
        }
      } else if (e.key === 'Escape') {
        if (this.selectedRels().length) {
          e.preventDefault();
          this.selectSingle(null);
          this.anchorPath = null;
          this.renderTree();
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
        return;
      }
      if (e.key === 'F8') {
        if (this.editorVisible && this.inlineFindings.length) {
          e.preventDefault();
          this.diagStep(e.shiftKey ? -1 : 1);
        } else if (this.ghTab === 'review' && this.reviewResult) {
          e.preventDefault();
          this.reviewFocusStep(e.shiftKey ? -1 : 1);
        }
        return;
      }
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'r' && this.ghTab === 'review') {
        e.preventDefault();
        void this.loadReview(true);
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
    // Review.
    this.reviewScanBtn.addEventListener('click', () => void this.loadReview(true));
    this.reviewScopeSel.addEventListener('change', () => void this.loadReview(true));
    this.reviewShowSuppressedEl.addEventListener('change', () => this.renderReview());
    this.reviewSevSel.addEventListener('change', () => {
      this.reviewVisibleLimit = 80;
      this.reviewFocusIndex = 0;
      this.renderReview();
    });
    this.reviewStatusSel.addEventListener('change', () => {
      this.reviewVisibleLimit = 80;
      this.reviewFocusIndex = 0;
      this.renderReview();
    });
    this.reviewFilterInput.addEventListener('input', () => {
      this.reviewVisibleLimit = 80;
      this.reviewFocusIndex = 0;
      this.renderReview();
    });
    this.reviewFromSel.addEventListener('change', () => void this.loadReview(true));
    this.reviewToSel.addEventListener('change', () => void this.loadReview(true));
    // Inline diagnostics bar.
    this.diagPrevBtn.addEventListener('click', () => this.diagStep(-1));
    this.diagNextBtn.addEventListener('click', () => this.diagStep(1));
    this.diagIssueBtn.addEventListener('click', () => {
      const f = this.inlineFindings[this.inlineDiagIndex];
      if (f) this.openIssueFromFinding(f);
    });
    this.diagSuppressBtn.addEventListener('click', () => {
      const f = this.inlineFindings[this.inlineDiagIndex];
      if (f) this.openSuppressModal(f);
    });
    this.diagReviewBtn.addEventListener('click', () => this.setGhTab('review'));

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
    this.editStamp++;
    this.setDirty(true);
    if (!this.findbar.hidden) this.refreshFindCount();
    if (this.mode === 'small') this.schedulePreview();
    this.scheduleInlineDiagnostics();
  }

  private clearInlineDiagnostics(): void {
    if (this.inlineTimer !== undefined) {
      clearTimeout(this.inlineTimer);
      this.inlineTimer = undefined;
    }
    this.inlineScanSeq++;
    this.inlineFindings = [];
    this.inlineDiagIndex = 0;
    this.gutter.setMarkers(new Map());
    this.diagnosticsEl.hidden = true;
    this.diagTextEl.textContent = '';
    if (this.editorVisible) this.gutter.refresh();
  }

  private scheduleInlineDiagnostics(): void {
    if (!this.editorVisible) return;
    if (this.inlineTimer !== undefined) clearTimeout(this.inlineTimer);
    this.inlineTimer = setTimeout(() => {
      this.inlineTimer = undefined;
      void this.refreshInlineDiagnostics();
    }, 220);
  }

  private async refreshInlineDiagnostics(): Promise<void> {
    if (!this.editorVisible) {
      this.clearInlineDiagnostics();
      return;
    }
    const seq = ++this.inlineScanSeq;
    const path = this.doc ? this.docRel || this.doc.name : this.nameEl.value.trim() || 'untitled.txt';
    // Large files always exceed the inline limit: check before joining the whole document.
    const text = this.mode === 'large' ? null : this.currentText();
    if (text === null || text.length > 1_000_000 || text.includes('\u0000')) {
      if (seq !== this.inlineScanSeq) return;
      this.inlineFindings = [];
      this.inlineDiagIndex = 0;
      this.applyInlineMarkers();
      this.updateDiagBar();
      return;
    }
    try {
      const rv = await import('../../engine/review');
      if (seq !== this.inlineScanSeq || !this.editorVisible) return;
      const suppressed = new Set((this.reviewResult?.suppressions ?? []).map((x) => x.fingerprint));
      const repoFiles = new Set((this.treeView?.nodes ?? []).filter((n) => n.type === 'file').map((n) => n.path));
      repoFiles.add(path);
      const combined = [...rv.scanReviewFile(path, text), ...rv.scanImportIssuesForFile(path, text, repoFiles)];
      combined.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
      this.inlineFindings = combined.filter((f) => !suppressed.has(f.fingerprint));
    } catch {
      this.inlineFindings = [];
    }
    if (seq !== this.inlineScanSeq || !this.editorVisible) return;
    if (this.inlineDiagIndex >= this.inlineFindings.length) this.inlineDiagIndex = 0;
    this.applyInlineMarkers();
    this.updateDiagBar();
  }

  private applyInlineMarkers(): void {
    const map = new Map<number, GutterMarker>();
    for (const f of this.inlineFindings) {
      const cur = map.get(f.line);
      if (!cur) {
        map.set(f.line, { severity: f.severity, count: 1, title: `[${f.severity}] ${f.rule}: ${f.message}` });
      } else {
        cur.count++;
        cur.title += `\n[${f.severity}] ${f.rule}: ${f.message}`;
        if (f.severity === 'error' || (f.severity === 'warn' && cur.severity === 'note')) cur.severity = f.severity;
      }
    }
    this.gutter.setMarkers(map);
    if (this.editorVisible) this.gutter.refresh();
  }

  private updateDiagBar(): void {
    if (!this.inlineFindings.length) {
      this.diagnosticsEl.hidden = true;
      this.diagTextEl.textContent = '';
      return;
    }
    const n = this.inlineFindings.length;
    this.inlineDiagIndex = ((this.inlineDiagIndex % n) + n) % n;
    const f = this.inlineFindings[this.inlineDiagIndex]!;
    this.diagnosticsEl.hidden = false;
    this.diagTextEl.textContent = `${this.inlineDiagIndex + 1}/${n} [${f.severity}] ${f.rule} Ln ${f.line}: ${f.message}`;
    this.diagTextEl.className = `nt-diag-text nt-diag-${f.severity}`;
  }

  private onDiagnosticLine(line: number): void {
    if (!this.inlineFindings.length) return;
    const idx = this.inlineFindings.findIndex((f) => f.line === line);
    if (idx < 0) return;
    this.inlineDiagIndex = idx;
    this.updateDiagBar();
  }

  private diagStep(delta: number): void {
    if (!this.inlineFindings.length) return;
    const n = this.inlineFindings.length;
    this.inlineDiagIndex = ((this.inlineDiagIndex + delta) % n + n) % n;
    const f = this.inlineFindings[this.inlineDiagIndex]!;
    this.updateDiagBar();
    if (this.mode === 'large') this.large.gotoLine(f.line);
    else this.small.gotoLine(f.line);
  }

  private reviewFocusStep(delta: number): void {
    const cards = Array.from(this.reviewListEl.querySelectorAll<HTMLElement>('.gh-review-card'));
    if (!cards.length) return;
    this.reviewFocusIndex = ((this.reviewFocusIndex + delta) % cards.length + cards.length) % cards.length;
    cards.forEach((c, i) => c.classList.toggle('active', i === this.reviewFocusIndex));
    cards[this.reviewFocusIndex]!.scrollIntoView({ block: 'nearest' });
    this.msg(`Finding ${this.reviewFocusIndex + 1}/${cards.length} selected.`);
  }

  private togglePreview(): void {
    if (!this.editorVisible) {
      this.msg('Open a file to preview it.', true);
      return;
    }
    this.previewOpen = !this.previewOpen;
    this.previewEl.hidden = !this.previewOpen;
    this.previewToggleBtn.textContent = this.previewOpen ? 'Close preview' : 'Preview';
    this.previewToggleBtn.setAttribute('aria-pressed', this.previewOpen ? 'true' : 'false');
    if (this.previewOpen) this.renderPreview();
    else this.focus();
  }

  private schedulePreview(): void {
    if (!this.previewOpen || this.previewRaf) return;
    this.previewRaf = requestAnimationFrame(() => {
      this.previewRaf = 0;
      this.renderPreview();
    });
  }

  private renderPreview(): void {
    if (!this.previewOpen) return;
    const text = this.currentText();
    const lineCount = this.mode === 'large' ? this.large.lineCount() : text.split('\n').length;
    this.previewTitleEl.textContent = this.doc?.name ?? (this.nameEl.value.trim() || 'New file');
    this.previewMetaEl.textContent = `${languageLabel(this.language)} | ${plural(lineCount, 'line')} | ${text.length.toLocaleString('en-US')} chars`;
    const maxChars = 120_000;
    const sample = text.length > maxChars ? text.slice(0, maxChars) : text;
    if (this.language === 'markdown') {
      this.renderMarkdown(this.previewBodyEl, sample);
      if (text.length > maxChars) this.previewBodyEl.append(mk('div', 'gh-muted', '(preview truncated)'));
      return;
    }
    const lines = sample.replace(/\r\n?/g, '\n').split('\n');
    const shown = lines.slice(0, 300);
    const pre = mk('pre', 'gh-preview-pre', shown.join('\n'));
    this.previewBodyEl.replaceChildren(pre);
    if (text.length > maxChars || lines.length > shown.length) this.previewBodyEl.append(mk('div', 'gh-muted', '(preview truncated)'));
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
    this.clearInlineDiagnostics();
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
    this.treePathEl.textContent = '/';
    this.treeCrumbsEl.replaceChildren();
    const parts = this.currentDir ? this.currentDir.split('/') : [];
    let prefix = '';
    parts.forEach((part, index) => {
      prefix = prefix ? `${prefix}/${part}` : part;
      if (index > 0) this.treeCrumbsEl.append(mk('span', 'gh-crumb-sep', '/'));
      const target = prefix;
      const seg = mk('button', 'gh-crumb-seg', part);
      seg.type = 'button';
      seg.title = `Go to /${target}`;
      seg.addEventListener('click', () => this.jumpToFolder(target));
      this.treeCrumbsEl.append(seg);
    });
  }

  private expandAncestors(rel: string): void {
    const parts = rel.split('/');
    parts.pop();
    let prefix = '';
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      this.collapsed.delete(prefix);
    }
  }

  private jumpToFolder(path: string): void {
    const dir = path.replace(/^\/+/, '').replace(/\/+$/, '');
    this.multiSelected.clear();
    this.selectedPath = dir || null;
    this.selectedIsDir = !!dir;
    this.currentDir = dir;
    if (dir) this.expandAncestors(`${dir}/x`);
    this.updateTreePath();
    this.renderTree();
  }

  // ------------------------------------------------------------------ lazy metadata

  private resetMeta(repoId = this.currentRepoId): void {
    this.meta = { issues: null, prs: null, commits: null, runs: null, releases: null };
    this.metaRepoId = repoId;
    this.metaLoading = null;
  }

  private metaKeyFor(tab: GhTab): 'issues' | 'prs' | 'commits' | 'runs' | 'releases' | null {
    switch (tab) {
      case 'issues':
        return 'issues';
      case 'prs':
        return 'prs';
      case 'commits':
        return 'commits';
      case 'actions':
        return 'runs';
      case 'releases':
        return 'releases';
      default:
        return null;
    }
  }

  private applyMeta(res: IdeResult): void {
    if (res.issues !== undefined) this.meta.issues = res.issues;
    if (res.prs !== undefined) this.meta.prs = res.prs;
    if (res.commits !== undefined) this.meta.commits = res.commits;
    if (res.runs !== undefined) this.meta.runs = res.runs;
    if (res.releases !== undefined) this.meta.releases = res.releases;
  }

  private async ensureSection(key: 'issues' | 'prs' | 'commits' | 'runs' | 'releases'): Promise<void> {
    if (this.metaRepoId !== this.currentRepoId) this.resetMeta(this.currentRepoId);
    if (this.meta[key] !== null || this.metaLoading === key) return;
    const repoId = this.currentRepoId;
    this.metaLoading = key;
    const section = key === 'runs' ? 'actions' : key;
    try {
      const res = await this.core.tabIde({ type: 'meta', repoId, section });
      if (repoId !== this.currentRepoId) return;
      if (!res.ok) this.viewError = res.error ?? 'Could not load this section.';
      else this.applyMeta(res);
    } catch {
      if (repoId === this.currentRepoId) this.viewError = 'Could not load this section.';
    } finally {
      if (this.metaLoading === key) this.metaLoading = null;
      if (this.metaRepoId === this.currentRepoId) this.renderCurrentGhTab();
    }
  }

  // ------------------------------------------------------------------ data loading

  private async refreshAll(): Promise<void> {
    const startRepo = this.currentRepoId;
    try {
      // The tree response already includes state + repo view, so boot/first show is one round trip.
      let res = await this.core.tabIde({ type: 'tree', repoId: startRepo });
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
        if (res.repo && res.repo.repo.id !== this.currentRepoId) return;
        this.applyResult(res);
      } else {
        this.msg(res.error ?? 'Could not load the repository.', true);
      }
    } catch {
      this.msg('The repository workspace could not reach the core worker.', true);
    }
  }

  private async refreshCurrentTree(): Promise<void> {
    const repoId = this.currentRepoId;
    const res = await this.core.tabIde({ type: 'tree', repoId });
    if (repoId !== this.currentRepoId) return;
    if (res.ok) this.applyResult(res);
  }

  private pruneSelection(): void {
    if (!this.treeView) return;
    const valid = new Set(this.treeView.nodes.map((n) => n.path));
    for (const path of [...this.multiSelected]) {
      if (!valid.has(path)) this.multiSelected.delete(path);
    }
    if (this.selectedPath && !valid.has(this.selectedPath)) {
      this.selectedPath = [...this.multiSelected].pop() ?? null;
    }
    if (this.selectedPath) {
      const node = this.treeView.nodes.find((n) => n.path === this.selectedPath);
      if (node) this.selectedIsDir = node.type === 'dir';
    } else {
      this.selectedIsDir = false;
      this.multiSelected.clear();
    }
  }

  private applyResult(res: IdeResult): void {
    if (res.state) {
      this.stateView = res.state;
      if (!this.stateView.repos.some((r) => r.id === this.currentRepoId)) this.currentRepoId = this.stateView.repos[0]?.id ?? HOME_REPO;
      this.renderRepoList();
      this.renderBuilds();
      this.renderVersionBadge();
    }
    if (res.repo) {
      if (this.metaRepoId !== res.repo.repo.id) this.resetMeta(res.repo.repo.id);
      if (this.reviewRepoId !== res.repo.repo.id) this.resetReview(res.repo.repo.id);
      const prevCommits = this.repoView?.repo.id === res.repo.repo.id ? this.repoView.repo.commitCount : null;
      this.repoView = res.repo;
      if (prevCommits !== null && prevCommits !== res.repo.repo.commitCount && res.commits === undefined) this.meta.commits = null;
    }
    if (res.tree) {
      if (this.treeView !== res.tree) this.treeRowEls.clear();
      this.treeView = res.tree;
    }
    this.applyMeta(res);
    if (res.notice !== undefined && res.ok) this.msg(res.notice);
    if (res.ok) this.viewError = '';
    if (this.repoView) {
      this.pruneSelection();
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
    this.selectSingle(null);
    this.anchorPath = null;
    this.currentDir = '';
    this.collapsed.clear();
    this.resetMeta(id);
    this.resetReview(id);
    this.treeRowEls.clear();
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
    this.updateUndoRedoButtons();
    this.updateTreePath();
  }

  private renderNav(): void {
    const repo = this.repo();
    const view = this.repoView;
    if (!repo || !view) return;
    byId('gh-issues-count').textContent = String(repo.openIssues);
    byId('gh-prs-count').textContent = String(repo.openPrs);
    byId('gh-commits-count').textContent = String(repo.commitCount);
    byId('gh-actions-count').textContent = String(repo.runCount);
    byId('gh-releases-count').textContent = String(repo.releaseCount);
    this.updateReviewCount();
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
    if (this.metaRepoId !== this.currentRepoId) this.resetMeta(this.currentRepoId);
    this.renderNav();
    this.renderCurrentGhTab();
    const key = this.metaKeyFor(tab);
    if (key && this.meta[key] === null) void this.ensureSection(key);
    if (tab === 'review') {
      if (this.reviewRepoId !== this.currentRepoId) this.resetReview(this.currentRepoId);
      if (!this.reviewLoading) void this.loadReview(false);
    }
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
      case 'review':
        this.renderReview();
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

  private selectedRels(): string[] {
    const set = new Set<string>(this.multiSelected);
    if (this.selectedPath) set.add(this.selectedPath);
    return [...set];
  }

  private isSelected(path: string): boolean {
    return this.selectedPath === path || this.multiSelected.has(path);
  }

  private selectSingle(path: string | null, isDir = false): void {
    this.multiSelected.clear();
    this.selectedPath = path;
    this.selectedIsDir = isDir;
  }

  private selectMany(paths: string[]): void {
    this.multiSelected.clear();
    const unique: string[] = [];
    for (const p of paths) if (p && !unique.includes(p)) unique.push(p);
    if (!unique.length) {
      this.selectedPath = null;
      this.selectedIsDir = false;
      return;
    }
    const last = unique[unique.length - 1]!;
    for (const p of unique.slice(0, -1)) this.multiSelected.add(p);
    this.selectedPath = last;
    const node = this.treeView?.nodes.find((n) => n.path === last);
    this.selectedIsDir = node?.type === 'dir';
  }

  private toggleMulti(path: string, isDir: boolean): void {
    if (this.isSelected(path)) {
      if (this.selectedPath === path) {
        this.multiSelected.delete(path);
        const next = [...this.multiSelected].pop() ?? null;
        this.selectedPath = next;
        if (next) {
          const node = this.treeView?.nodes.find((n) => n.path === next);
          this.selectedIsDir = node?.type === 'dir';
        } else {
          this.selectedIsDir = false;
        }
      } else {
        this.multiSelected.delete(path);
      }
    } else {
      if (this.selectedPath) this.multiSelected.add(this.selectedPath);
      this.selectedPath = path;
      this.selectedIsDir = isDir;
    }
  }

  private selectRangeTo(path: string): void {
    const rows = this.treeRows;
    const targetIndex = rows.findIndex((n) => n.path === path);
    if (targetIndex < 0) return;
    let anchorIndex = this.anchorPath !== null ? rows.findIndex((n) => n.path === this.anchorPath) : -1;
    if (anchorIndex < 0 && this.selectedPath) anchorIndex = rows.findIndex((n) => n.path === this.selectedPath);
    if (anchorIndex < 0) anchorIndex = targetIndex;
    const lo = Math.min(anchorIndex, targetIndex);
    const hi = Math.max(anchorIndex, targetIndex);
    this.multiSelected.clear();
    for (let i = lo; i <= hi; i++) {
      const p = rows[i]!.path;
      if (p !== path) this.multiSelected.add(p);
    }
    this.selectedPath = path;
    this.selectedIsDir = rows[targetIndex]!.type === 'dir';
  }

  private selectAllVisible(): void {
    const rows = this.treeRows;
    if (!rows.length) return;
    this.selectMany(rows.map((n) => n.path));
    this.anchorPath = this.selectedPath;
    this.renderTree();
    this.msg(`${rows.length} item${rows.length === 1 ? '' : 's'} selected.`);
  }

  private computeTreeRows(): IdeTreeNode[] {
    const nodes = this.treeView?.nodes ?? [];
    const filter = this.fileFilterEl.value.trim().toLowerCase();
    const out: IdeTreeNode[] = [];
    for (const node of nodes) {
      if (filter) {
        if (!node.path.toLowerCase().includes(filter) && !node.name.toLowerCase().includes(filter)) continue;
      } else if (this.isUnderCollapsed(node.path)) {
        continue;
      }
      out.push(node);
    }
    return out;
  }

  private renderTree(): void {
    this.treeRows = this.computeTreeRows();
    this.emptyEl.hidden = (this.treeView?.nodes.length ?? 0) > 0;
    if (!this.treeRows.length) {
      this.filesEl.replaceChildren();
      this.updateTreeActions();
      return;
    }
    this.renderTreeWindow();
  }

  private renderTreeWindow(): void {
    const total = this.treeRows.length;
    if (!total) {
      this.filesEl.replaceChildren();
      return;
    }
    const rowH = NotepadTab.TREE_ROW_H;
    const viewH = this.filesEl.clientHeight || 320;
    const range = treeWindowRange(total, this.filesEl.scrollTop, viewH, rowH, 6);
    const top = document.createElement('div');
    top.className = 'gh-tree-spacer';
    top.style.height = `${range.start * rowH}px`;
    const bottom = document.createElement('div');
    bottom.className = 'gh-tree-spacer';
    bottom.style.height = `${Math.max(0, (total - range.end) * rowH)}px`;
    const preserved = this.filesEl.scrollTop;
    const frag = document.createDocumentFragment();
    for (let i = range.start; i < range.end; i++) {
      const node = this.treeRows[i]!;
      frag.append(this.treeRowFor(node));
    }
    this.filesEl.replaceChildren(top, frag, bottom);
    this.filesEl.scrollTop = preserved;
    // Bound the row cache while keeping the visible window reusable.
    if (this.treeRowEls.size > 220) {
      const keep = new Set<string>();
      for (let i = range.start; i < range.end; i++) keep.add(this.treeRows[i]!.path);
      for (const key of [...this.treeRowEls.keys()]) {
        if (this.treeRowEls.size <= 160) break;
        if (!keep.has(key)) this.treeRowEls.delete(key);
      }
    }
    this.updateTreeActions();
  }

  private treeRowFor(node: IdeTreeNode): HTMLButtonElement {
    let row = this.treeRowEls.get(node.path);
    if (!row || row.dataset.nodeType !== node.type) {
      row = node.type === 'dir' ? this.createDirRow(node) : this.createFileRow(node);
      this.treeRowEls.set(node.path, row);
    }
    this.updateTreeRow(row, node);
    return row;
  }

  private updateTreeRow(row: HTMLButtonElement, node: IdeTreeNode): void {
    const active = this.isSelected(node.path);
    row.classList.toggle('active', active);
    row.style.paddingLeft = `${4 + node.depth * 14}px`;
    row.title = node.path;
    if (node.type === 'dir') {
      row.setAttribute('aria-expanded', this.collapsed.has(node.path) ? 'false' : 'true');
      const arrow = row.firstElementChild;
      if (arrow && arrow.classList.contains('gh-arrow')) arrow.textContent = this.collapsed.has(node.path) ? '>' : 'v';
    } else {
      row.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }

  private createDirRow(node: IdeTreeNode): HTMLButtonElement {
    const row = mk('button', 'gh-tree-row gh-dir');
    row.type = 'button';
    row.dataset.nodeType = 'dir';
    row.draggable = true;
    const arrow = mk('span', 'gh-arrow', 'v');
    row.append(arrow, mk('span', 'gh-dir-name', node.name));
    arrow.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.collapsed.has(node.path)) this.collapsed.delete(node.path);
      else this.collapsed.add(node.path);
      this.renderTree();
    });
    row.addEventListener('click', (e) => this.handleRowClick(e, node));
    row.addEventListener('dragstart', (e) => this.onRowDragStart(e, node, row));
    row.addEventListener('dragend', () => this.onRowDragEnd(row));
    row.addEventListener('dragover', (e) => {
      if (!this.canDropInto(node.path)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('gh-drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('gh-drop-target'));
    row.addEventListener('drop', (e) => {
      if (!this.canDropInto(node.path)) return;
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove('gh-drop-target');
      const paths = this.dragPaths;
      this.dragPaths = null;
      if (paths) void this.moveItemsTo(paths, node.path);
    });
    return row;
  }

  private createFileRow(node: IdeTreeNode): HTMLButtonElement {
    const item = mk('button', 'tool-item gh-tree-row gh-file-row');
    item.type = 'button';
    item.dataset.nodeType = 'file';
    item.setAttribute('role', 'option');
    item.draggable = true;
    const name = mk('span', 'gh-file-name', node.name);
    const sub = mk('small', '', `${formatBytes(node.size)} | `);
    const lang = mk('span', 'nt-file-lang', node.languageLabel ?? 'Plain text');
    sub.append(lang);
    item.append(name, sub);
    item.addEventListener('click', (e) => this.handleRowClick(e, node));
    item.addEventListener('dragstart', (e) => this.onRowDragStart(e, node, item));
    item.addEventListener('dragend', () => this.onRowDragEnd(item));
    item.addEventListener('dragover', (e) => {
      if (!this.dragPaths) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    });
    return item;
  }

  private handleRowClick(e: MouseEvent, node: IdeTreeNode): void {
    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      e.preventDefault();
      this.toggleMulti(node.path, node.type === 'dir');
      this.anchorPath = node.path;
      this.renderTree();
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      this.selectRangeTo(node.path);
      this.renderTree();
      return;
    }
    this.anchorPath = node.path;
    if (node.type === 'dir') this.selectFolder(node.path);
    else void this.openFile(this.fullPath(node.path), node.path);
  }

  private canDropInto(dirPath: string): boolean {
    if (!this.dragPaths) return false;
    return !this.dragPaths.some((p) => dirPath === p || dirPath.startsWith(`${p}/`));
  }

  private onRowDragStart(e: DragEvent, node: IdeTreeNode, row: HTMLButtonElement): void {
    const selected = this.selectedRels();
    const paths = selected.includes(node.path) ? selected : [node.path];
    this.dragPaths = paths;
    row.classList.add('gh-dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', paths.join('\n'));
    }
  }

  private onRowDragEnd(row: HTMLButtonElement): void {
    row.classList.remove('gh-dragging');
    this.dragPaths = null;
    for (const el of Array.from(this.panel.querySelectorAll('.gh-drop-target'))) el.classList.remove('gh-drop-target');
  }

  private updateUndoRedoButtons(): void {
    const view = this.repoView;
    this.undoBtn.disabled = !view?.canUndo;
    this.redoBtn.disabled = !view?.canRedo;
    this.undoBtn.title = view?.undoLabel ? `Undo: ${view.undoLabel} (Ctrl+Z)` : 'Undo file operation (Ctrl+Z)';
    this.redoBtn.title = view?.redoLabel ? `Redo: ${view.redoLabel} (Ctrl+Y)` : 'Redo file operation (Ctrl+Y)';
  }

  private updateTreeActions(): void {
    const count = this.selectedRels().length;
    this.copyBtn.disabled = count === 0;
    this.moveBtn.disabled = count === 0;
    this.deleteBtn.disabled = count === 0;
    const oneFile = count === 1 && this.selectedPath !== null && !this.selectedIsDir;
    this.openHexBtn.disabled = !oneFile;
    this.openHexBtn.title = oneFile && this.selectedPath
      ? `Open '${this.selectedPath}' in the Hex Analyser`
      : 'Select one file to open in the Hex Analyser';
    this.renameBtn.disabled = count !== 1;
    this.pasteBtn.disabled = this.clipboard === null;
    this.pasteBtn.title = this.clipboard
      ? `Paste ${this.clipboard.paths.length === 1 ? `'${this.clipboard.paths[0]!.split('/').pop()}'` : `${this.clipboard.paths.length} items`} into the selected folder (Ctrl+V)`
      : 'Copy a file or folder first (Ctrl+C)';
    this.copyBtn.title = count > 0 ? `Copy ${count === 1 ? 'the selected item' : `${count} selected items`} (Ctrl+C)` : 'Select a file or folder first';
    this.moveBtn.title = count > 0 ? `Move ${count === 1 ? 'the selected item' : `${count} selected items`}` : 'Select a file or folder first';
    this.renameBtn.title = count === 1 ? 'Rename the selected item (F2)' : count > 1 ? 'Rename works on one item at a time' : 'Select a file or folder first';
    this.deleteBtn.title = count > 0 ? `Delete ${count === 1 ? 'the selected item' : `${count} selected items`} (Del)` : 'Select a file or folder first';
    this.updateUndoRedoButtons();
  }

  private selectFolder(path: string): void {
    if (this.selectedPath === path && this.selectedIsDir && this.multiSelected.size === 0) {
      if (this.collapsed.has(path)) this.collapsed.delete(path);
      else this.collapsed.add(path);
    } else {
      this.selectSingle(path, true);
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
    const recent = this.meta.commits ?? view.recentCommits;
    for (const c of recent.slice(0, 5)) {
      this.aboutRecentEl.append(mk('div', 'gh-recent-item', `${c.id.slice(0, 7)} ${c.message}`));
    }
    if (!recent.length) this.aboutRecentEl.append(mk('div', 'gh-muted', 'No commits yet.'));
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

  private openInHex(): void {
    const rel = this.selectedPath;
    if (!rel || this.selectedIsDir || this.multiSelected.size > 0) {
      this.msg('Select one file to open in the Hex Analyser.', true);
      return;
    }
    if (!this.openHexTab) {
      this.msg('The Hex Analyser is not available.', true);
      return;
    }
    this.openHexTab(this.fullPath(rel));
    this.msg(`Opening '${rel}' in the Hex Analyser.`);
  }

  private async openFile(path: string, rel?: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const res = await this.core.tabReadText(path);
      if (!res.ok) {
        // Binary and other non-text files cannot open in the editor, but they can
        // still be selected in the tree so Delete, Copy, Move and Rename work.
        if (rel) {
          this.selectSingle(rel, false);
          this.anchorPath = rel;
          this.renderTree();
          this.updateTreeActions();
        }
        const hint = /isn't a text file/.test(res.error) ? ' Use Open in Hex Analyser to inspect the bytes.' : '';
        this.msg(res.error + hint, true);
        return;
      }
      if (this.dirty && !confirm('Discard the unsaved changes in this tab?')) return;
      this.doc = { path: res.path, name: res.name, eol: res.eol, bom: res.bom, readOnly: false, language: res.language };
      this.docRepoId = this.currentRepoId;
      this.docRel = rel ?? this.relFromFull(res.path);
      this.currentDir = this.docRel.includes('/') ? this.docRel.slice(0, this.docRel.lastIndexOf('/')) : '';
      this.selectSingle(this.docRel, false);
      this.anchorPath = this.docRel;
      this.expandAncestors(this.docRel);
      this.editorVisible = true;
      this.loadIntoEditor(res.text, res.language);
      this.nameEl.value = res.name;
      this.setDirty(false);
      this.updateState();
      this.updateEnc();
      this.updateTreePath();
      this.renderTree();
      this.updateEditorChrome();
      this.clearInlineDiagnostics();
      this.scheduleInlineDiagnostics();
      if (this.previewOpen) this.renderPreview();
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
    if (this.ghTab !== 'code') this.setGhTab('code');
    this.doc = null;
    this.docRel = '';
    this.docRepoId = this.currentRepoId;
    this.selectSingle(null);
    this.editorVisible = true;
    this.clearEditor();
    this.clearInlineDiagnostics();
    if (this.previewOpen) {
      this.previewEl.hidden = true;
      this.previewOpen = false;
      this.previewToggleBtn.textContent = 'Preview';
      this.previewToggleBtn.setAttribute('aria-pressed', 'false');
    }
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
    this.selectSingle(null);
    this.anchorPath = null;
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
    const stamp = this.editStamp;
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
        this.selectSingle(this.docRel, false);
        this.expandAncestors(this.docRel);
      }
      this.nameEl.value = res.name;
      if (this.editStamp === stamp) this.setDirty(false);
      this.msg(`Saved ${res.name} (${formatBytes(res.size)}).`);
      if (this.previewOpen) this.renderPreview();
      this.renderCrumb();
      await this.refreshCurrentTree();
      this.updateTreePath();
      this.renderCrumb();
      this.scheduleInlineDiagnostics();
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
    try {
      const pre = await this.core.tabIde({ type: 'review', repoId: this.currentRepoId, scope: 'working' });
      if (pre.ok && pre.review) {
        const errors = pre.review.findings.filter((f) => !f.suppressed && (f.status === 'new' || f.status === 'worsened' || f.status === 'current') && f.severity === 'error');
        const warnings = pre.review.findings.filter((f) => !f.suppressed && (f.status === 'new' || f.status === 'worsened' || f.status === 'current') && f.severity === 'warn');
        if (errors.length) {
          const list = errors.slice(0, 5).map((f) => `- ${f.rule} ${f.path}:${f.line}: ${f.message}`).join('\n');
          if (!confirm(`Pre-commit review found ${errors.length} new error${errors.length === 1 ? '' : 's'}:\n${list}\n\nCommit anyway?`)) {
            this.msg('Commit cancelled: fix the review errors first.', true);
            return;
          }
        } else if (warnings.length) {
          this.msg(`Pre-commit review: ${warnings.length} new warning${warnings.length === 1 ? '' : 's'} (no errors).`);
        } else {
          this.msg('Pre-commit review: no new errors or warnings.');
        }
      }
    } catch {
      /* a pre-commit scan failure must not block the commit */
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
        const next = this.currentDir ? `${this.currentDir}/${name}` : name;
        this.applyResult(res);
        this.selectSingle(next, true);
        this.anchorPath = next;
        this.currentDir = next;
        this.updateTreePath();
        this.renderTree();
        this.msg(res.notice ?? `Created folder '${next}'.`);
        return undefined;
      },
    });
  }

  private openRenameModal(): void {
    const paths = this.selectedRels();
    if (paths.length !== 1) {
      this.msg(paths.length > 1 ? 'Rename works on one item at a time.' : 'Select a file or folder in the tree first.', true);
      return;
    }
    const oldRel = paths[0]!;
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
        const isDir = node?.type === 'dir';
        if (isDir) {
          this.currentDir = newRel;
          this.updateTreePath();
        }
        this.applyResult(res);
        this.selectSingle(newRel, isDir);
        this.anchorPath = newRel;
        this.renderTree();
        this.renderCrumb();
        return undefined;
      },
    });
  }

  private hasSelection(): boolean {
    if (!this.selectedRels().length) {
      this.msg('Select a file or folder in the tree first.', true);
      return false;
    }
    return true;
  }

  private copySelected(): void {
    if (!this.hasSelection()) return;
    const paths = this.selectedRels().sort();
    this.clipboard = { repoId: this.currentRepoId, paths };
    this.updateTreeActions();
    if (paths.length === 1) this.msg(`Copied '${paths[0]}' to the IDE clipboard. Select a folder and click Paste.`);
    else this.msg(`Copied ${paths.length} items to the IDE clipboard. Select a folder and click Paste.`);
  }

  private async pasteClipboard(): Promise<void> {
    const clip = this.clipboard;
    if (!clip) {
      this.msg('Nothing to paste. Select a file or folder and click Copy first.', true);
      return;
    }
    try {
      const res = await this.core.tabIde({
        type: 'copyItems',
        repoId: this.currentRepoId,
        fromRepoId: clip.repoId,
        paths: clip.paths,
        toDir: this.currentDir,
      });
      if (!res.ok) {
        this.msg(res.error ?? 'The item could not be pasted.', true);
        return;
      }
      const newPaths = res.paths ?? clip.paths;
      this.applyResult(res);
      this.selectMany(newPaths);
      for (const p of newPaths) this.expandAncestors(p);
      this.updateTreePath();
      this.renderTree();
      this.msg(res.notice ?? 'Pasted.');
    } catch {
      this.msg('The item could not be pasted.', true);
    }
  }

  private openMoveModal(): void {
    if (!this.hasSelection()) return;
    const paths = this.selectedRels().sort();
    const label = paths.length === 1 ? `Move '${paths[0]}'` : `Move ${paths.length} items`;
    this.openModal({
      title: label,
      fields: [{ name: 'dest', label: 'Destination folder (relative to the repository, blank = root)', placeholder: 'src' }],
      submitLabel: 'Move here',
      onSubmit: async (values) => {
        const toDir = (values.dest ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
        return await this.moveItemsTo(paths, toDir);
      },
    });
  }

  private async moveItemsTo(paths: string[], toDir: string): Promise<string | undefined> {
    if (!paths.length) return 'Select a file or folder in the tree first.';
    try {
      const res = await this.core.tabIde({ type: 'moveItems', repoId: this.currentRepoId, paths, toDir });
      if (!res.ok) {
        this.msg(res.error ?? 'The items could not be moved.', true);
        return res.error ?? 'The items could not be moved.';
      }
      const newPaths = res.paths ?? paths;
      for (let i = 0; i < paths.length && i < newPaths.length; i++) {
        if (paths[i] !== newPaths[i]) this.updateDocAfterRename(paths[i]!, newPaths[i]!);
      }
      this.currentDir = toDir;
      if (toDir) this.expandAncestors(`${toDir}/x`);
      this.applyResult(res);
      this.selectMany(newPaths);
      for (const p of newPaths) this.expandAncestors(p);
      this.updateTreePath();
      this.renderTree();
      this.msg(res.notice ?? 'Moved.');
      return undefined;
    } catch {
      this.msg('The items could not be moved.', true);
      return 'The items could not be moved.';
    }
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
    this.renderCrumb();
  }

  private async deleteSelected(): Promise<void> {
    const paths = this.selectedRels().sort();
    if (!paths.length) {
      this.msg('Select a file or folder in the tree first.', true);
      return;
    }
    const label = paths.length === 1 ? `'${paths[0]}'` : `${paths.length} items`;
    if (!confirm(`Delete ${label} from '${this.repo()?.name ?? this.currentRepoId}'? You can undo this from the IDE.`)) return;
    const res = await this.core.tabIde({ type: 'deleteItems', repoId: this.currentRepoId, paths });
    if (!res.ok) {
      this.msg(res.error ?? 'The items could not be deleted.', true);
      return;
    }
    const docAffected =
      this.doc !== null &&
      this.docRepoId === this.currentRepoId &&
      paths.some((rel) => this.docRel === rel || this.docRel.startsWith(`${rel}/`));
    if (docAffected) this.clearDocState(true);
    for (const rel of paths) {
      if (this.currentDir === rel || this.currentDir.startsWith(`${rel}/`)) {
        this.currentDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      }
    }
    this.selectSingle(null);
    this.anchorPath = null;
    this.updateTreePath();
    this.applyResult(res);
    this.msg(res.notice ?? (paths.length === 1 ? `Deleted '${paths[0]}'.` : `Deleted ${paths.length} items.`));
  }

  private async undoRedo(direction: 'undo' | 'redo'): Promise<void> {
    if (this.busy) return;
    try {
      const res = await this.core.tabIde({ type: direction, repoId: this.currentRepoId });
      if (!res.ok) {
        this.msg(res.error ?? `Nothing to ${direction}.`, true);
        return;
      }
      this.applyResult(res);
      this.reconcileDocPath();
      if (this.previewOpen) this.renderPreview();
      this.msg(res.notice ?? `${direction === 'undo' ? 'Undid' : 'Redid'} the last file operation.`);
    } catch {
      this.msg(`The ${direction} could not be completed.`, true);
    }
  }

  private reconcileDocPath(): void {
    if (!this.doc || this.docRepoId !== this.currentRepoId || !this.treeView) return;
    const nodes = this.treeView.nodes;
    if (nodes.some((n) => n.path === this.docRel && n.type === 'file')) return;
    const matches = nodes.filter((n) => n.type === 'file' && n.name === this.doc!.name);
    if (matches.length === 1) {
      this.docRel = matches[0]!.path;
      this.doc.path = this.fullPath(this.docRel);
      this.currentDir = this.docRel.includes('/') ? this.docRel.slice(0, this.docRel.lastIndexOf('/')) : '';
      this.updateTreePath();
      this.renderCrumb();
    }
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

  // ------------------------------------------------------------------ review / insights

  private resetReview(repoId = this.currentRepoId): void {
    this.reviewResult = null;
    this.reviewRepoId = repoId;
    this.reviewLoading = false;
    this.reviewSeq++;
    this.reviewQueued = false;
    this.commitReview = null;
    this.reviewChecked.clear();
    this.reviewBulkVisible = [];
    this.reviewFromSel.dataset.sig = '';
    this.reviewToSel.dataset.sig = '';
    this.updateReviewCount();
  }

  private updateReviewCount(): void {
    if (!this.reviewResult) {
      this.reviewCountEl.textContent = '-';
      return;
    }
    const c = this.reviewResult.counts;
    this.reviewCountEl.textContent = String(c.new + c.still + c.improved + c.worsened + c.current);
  }

  private async loadReview(showMsg: boolean): Promise<void> {
    const repoId = this.currentRepoId;
    if (this.reviewRepoId !== repoId) this.resetReview(repoId);
    if (this.reviewLoading) {
      this.reviewQueued = true;
      return;
    }
    const seq = ++this.reviewSeq;
    const scope = (this.reviewScopeSel.value || 'working') as IdeReviewScope;
    let path: string | undefined;
    let from: string | undefined;
    let to: string | undefined;
    if (scope === 'range') {
      if (this.metaRepoId !== repoId) this.resetMeta(repoId);
      if (this.meta.commits === null) {
        try {
          const m = await this.core.tabIde({ type: 'meta', repoId, section: 'commits' });
          if (seq !== this.reviewSeq || repoId !== this.currentRepoId) return;
          if (m.ok) this.applyMeta(m);
        } catch {
          /* handled below */
        }
      }
      const commits = this.meta.commits ?? [];
      if (!commits.length) {
        this.msg('No commits yet. Create at least one commit to compare a range.', true);
        return;
      }
      const sig = commits.map((c) => c.id).join(',');
      if (this.reviewFromSel.dataset.sig !== sig) {
        this.reviewFromSel.dataset.sig = sig;
        this.reviewToSel.dataset.sig = sig;
        const fill = (sel: HTMLSelectElement, preferred: string): void => {
          sel.replaceChildren();
          for (const c of commits) {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = `${c.id.slice(0, 7)} ${c.message}`;
            sel.append(opt);
          }
          sel.value = commits.some((c) => c.id === preferred) ? preferred : commits[0]!.id;
        };
        fill(this.reviewToSel, this.reviewToSel.value || commits[0]!.id);
        if (commits.length > 1) {
          fill(this.reviewFromSel, this.reviewFromSel.value || commits[1]!.id);
        } else {
          // A single commit compares against the empty baseline instead of failing.
          this.reviewFromSel.replaceChildren();
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = '(empty baseline)';
          this.reviewFromSel.append(opt);
          this.reviewFromSel.value = '';
        }
      }
      if (!this.reviewToSel.value) this.reviewToSel.value = commits[0]!.id;
      from = this.reviewFromSel.value || undefined;
      to = this.reviewToSel.value || undefined;
      if (from && to && from === to) {
        this.msg('Choose two different commits for the range.', true);
        return;
      }
      this.reviewFromSel.hidden = false;
      this.reviewToSel.hidden = false;
    } else {
      this.reviewFromSel.hidden = true;
      this.reviewToSel.hidden = true;
    }
    if (scope === 'file') {
      const selected = this.selectedRels();
      const rel =
        selected.find((p) => this.treeView?.nodes.some((n) => n.path === p && n.type === 'file')) ??
        (this.doc && this.docRepoId === repoId ? this.docRel : '');
      if (!rel) {
        this.msg('Select a file in the tree or open one, then scan the file.', true);
        return;
      }
      path = rel;
    }
    this.reviewLoading = true;
    this.viewError = '';
    if (this.ghTab === 'review') this.renderReview();
    try {
      const req: IdeRequest = { type: 'review', repoId, scope };
      if (path !== undefined) req.path = path;
      if (from !== undefined) req.from = from;
      if (to !== undefined) req.to = to;
      const res = await this.core.tabIde(req);
      if (seq !== this.reviewSeq || repoId !== this.currentRepoId) return;
      if (!res.ok || !res.review) {
        this.reviewResult = null;
        this.viewError = res.error ?? 'The review scan failed.';
      } else {
        this.reviewResult = res.review;
        this.reviewChecked.clear();
        this.reviewVisibleLimit = 80;
        this.reviewFocusIndex = 0;
      }
    } catch {
      if (seq !== this.reviewSeq || repoId !== this.currentRepoId) return;
      this.reviewResult = null;
      this.viewError = 'The review scan could not reach the core worker.';
    } finally {
      if (seq === this.reviewSeq && repoId === this.currentRepoId) {
        this.reviewLoading = false;
        this.updateReviewCount();
        if (this.ghTab === 'review') this.renderReview();
        if (showMsg && this.reviewResult) {
          const c = this.reviewResult.counts;
          this.msg(`Scan complete: ${c.new} new, ${c.fixed} fixed, ${c.still} still present, ${c.suppressed} suppressed.`);
        }
        if (this.reviewQueued) {
          this.reviewQueued = false;
          void this.loadReview(showMsg);
        }
      }
    }
  }

  private reviewChip(className: string, text: string): HTMLSpanElement {
    return mk('span', `gh-review-chip ${className}`, text);
  }

  private renderReview(): void {
    const summary = this.reviewSummaryEl;
    const fixes = this.reviewFixesEl;
    const list = this.reviewListEl;
    summary.replaceChildren();
    fixes.replaceChildren();
    fixes.hidden = true;
    list.replaceChildren();
    this.reviewBulkEl.hidden = true;
    this.reviewPageEl.textContent = '';
    this.reviewBulkVisible = [];
    if (this.reviewLoading && !this.reviewResult) {
      list.append(mk('div', 'gh-empty', 'Scanning...'));
      return;
    }
    if (this.viewError && !this.reviewResult) {
      list.append(mk('div', 'gh-empty', this.viewError));
      return;
    }
    const review = this.reviewResult;
    if (!review) {
      list.append(mk('div', 'gh-empty', 'Choose a scope and press Scan to find issues and compare them with the baseline.'));
      return;
    }
    const c = review.counts;
    const row1 = mk('div', 'gh-review-row');
    row1.append(
      mk('strong', '', review.label),
      mk('span', 'gh-muted', `vs ${review.baselineLabel}`),
      this.reviewChip(review.risk.grade, `Risk ${review.risk.score}/100 ${review.risk.grade}`),
      mk('span', 'gh-muted', `${plural(review.scannedFiles, 'file')} scanned`),
    );
    const row2 = mk('div', 'gh-review-row');
    row2.append(
      this.reviewChip('new', `${c.new} new`),
      this.reviewChip('fixed', `${c.fixed} fixed`),
      this.reviewChip('still', `${c.still} still present`),
      this.reviewChip('improved', `${c.improved} improved`),
      this.reviewChip('worsened', `${c.worsened} worsened`),
      this.reviewChip('note', `${c.errors} errors / ${c.warnings} warnings / ${c.notes} notes`),
      this.reviewChip('suppressed', `${c.suppressed} suppressed`),
      ...(c.current ? [this.reviewChip('still', `${c.current} current`)] : []),
    );
    summary.append(row1, row2);
    if (review.risk.factors.length) summary.append(mk('div', 'gh-review-meta', `Risk factors: ${review.risk.factors.join('; ')}`));
    if (review.limits.length) summary.append(mk('div', 'gh-review-meta', `Limits: ${review.limits.join('; ')}`));
    if (this.viewError) summary.append(mk('div', 'gh-review-meta', this.viewError));

    const ins = review.insights;
    if (ins) {
      const insBox = mk('div', 'gh-review-insights');
      insBox.append(
        mk(
          'div',
          'gh-review-meta',
          `Change insights: ${plural(ins.changedFiles.length, 'file')}, +${ins.addedLines} -${ins.removedLines} | tests: ${ins.testsChanged.join(', ') || 'none'} | docs: ${ins.docsChanged.join(', ') || 'none'} | config: ${ins.configChanged.join(', ') || 'none'}`,
        ),
      );
      if (ins.apiChanges.length) {
        const shown = ins.apiChanges.slice(0, 8).map((a) => `${a.kind} ${a.name} (${a.path})`);
        insBox.append(mk('div', 'gh-review-meta', `API changes (${ins.apiChanges.length}): ${shown.join('; ')}${ins.apiChanges.length > 8 ? ' ...' : ''}`));
      }
      if (ins.impactedFiles.length) {
        insBox.append(mk('div', 'gh-review-meta', `Impacted files (${ins.impactedFiles.length}): ${ins.impactedFiles.slice(0, 10).join(', ')}${ins.impactedFiles.length > 10 ? ' ...' : ''}`));
      }
      if (ins.routesAdded.length || ins.routesRemoved.length) {
        const routes = [...ins.routesAdded.map((r) => `+${r}`), ...ins.routesRemoved.map((r) => `-${r}`)];
        insBox.append(mk('div', 'gh-review-meta', `Routes: ${routes.join(', ')}`));
      }
      if (ins.envAdded.length || ins.envRemoved.length) {
        const env = [...ins.envAdded.map((v) => `+${v}`), ...ins.envRemoved.map((v) => `-${v}`)];
        insBox.append(mk('div', 'gh-review-meta', `Env vars: ${env.join(', ')}`));
      }
      if (ins.manifestNotes.length) insBox.append(mk('div', 'gh-review-meta', `Manifest: ${ins.manifestNotes.join('; ')}`));
      summary.append(insBox);
    }
    if (review.history.length) {
      const recent = review.history.slice(-5).reverse();
      const hist = recent.map((h) => `${formatWhen(h.at)} ${h.scope}: +${h.new} fixed ${h.fixed} still ${h.still} risk ${h.riskScore}/${h.grade}`).join(' | ');
      summary.append(mk('div', 'gh-review-meta', `History (${review.history.length} scans): ${hist}`));
    }

    if (review.issueFixes.length) {
      fixes.hidden = false;
      fixes.append(mk('div', 'gh-review-meta', `Linked issue fix evidence (${review.issueFixes.length})`));
      for (const item of review.issueFixes) {
        const ev = item.evidence;
        const card = mk('div', 'gh-fix-card');
        const head = mk('div', 'gh-review-row');
        head.append(mk('strong', '', `#${item.issue} ${item.title}`), this.reviewChip(ev.status, ev.status));
        const viewBtn = mk('button', 'mini', 'View issue');
        viewBtn.type = 'button';
        viewBtn.addEventListener('click', () => {
          this.selectedIssue = item.issue;
          this.issueFilterSel.value = item.state;
          this.setGhTab('issues');
        });
        head.append(viewBtn);
        card.append(head, mk('div', '', ev.summary));
        const details: string[] = [];
        if (ev.commits.length) details.push(`commits: ${ev.commits.join(', ')}`);
        if (ev.prs.length) details.push(`PRs: ${ev.prs.map((n) => `#${n}`).join(', ')}`);
        if (ev.testsChanged) details.push('tests changed');
        if (ev.checksPassed) details.push('checks passed');
        if (details.length) card.append(mk('div', 'gh-review-meta', details.join(' | ')));
        if (ev.fixedFindings.length) {
          const ul = mk('ul', 'gh-evidence-list');
          for (const f of ev.fixedFindings) ul.append(mk('li', '', f));
          card.append(ul);
        }
        fixes.append(card);
      }
    }

    const showSuppressed = this.reviewShowSuppressedEl.checked;
    const sevFilter = this.reviewSevSel.value || 'all';
    const statusFilter = this.reviewStatusSel.value || 'all';
    const q = this.reviewFilterInput.value.trim().toLowerCase();
    const visible = review.findings.filter((f) => {
      if (!showSuppressed && f.suppressed) return false;
      if (sevFilter !== 'all' && f.severity !== sevFilter) return false;
      if (statusFilter !== 'all' && (f.status ?? '') !== statusFilter) return false;
      if (q) {
        const hay = `${f.rule} ${f.title} ${f.path} ${f.message} ${f.evidence} ${f.status ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    this.reviewBulkVisible = visible;
    this.renderReviewBulkBar();
    if (!visible.length) {
      list.append(mk('div', 'gh-empty', review.findings.length ? 'No findings match the current filters.' : 'No review findings in this scope.'));
      return;
    }
    const page = visible.slice(0, this.reviewVisibleLimit);
    this.reviewPageEl.textContent = `${page.length} of ${visible.length} findings`;
    for (const f of page) {
      const card = mk('div', `gh-review-card${f.suppressed ? ' suppressed' : ''}`);
      card.dataset.fingerprint = f.fingerprint;
      const head = mk('div', 'gh-review-card-head');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'gh-review-check';
      cb.title = 'Select finding for bulk actions';
      cb.checked = this.reviewChecked.has(f.fingerprint);
      cb.addEventListener('change', () => {
        if (cb.checked) this.reviewChecked.add(f.fingerprint);
        else this.reviewChecked.delete(f.fingerprint);
        this.updateReviewBulkButtons();
      });
      head.append(cb);
      if (f.status) head.append(this.reviewChip(f.status, f.status));
      head.append(
        this.reviewChip(f.severity, f.severity),
        mk('strong', 'gh-review-title', f.title),
        mk('span', 'gh-review-rule', f.rule),
        mk('span', 'gh-muted', `${f.path}:${f.line}`),
        mk('span', 'gh-muted', `${f.confidence} confidence`),
      );
      if (f.suppressed) head.append(this.reviewChip('suppressed', 'suppressed'));
      if (f.beforeSeverity) head.append(mk('span', 'gh-muted', `was ${f.beforeSeverity}`));
      card.append(head);
      card.append(mk('div', '', f.message));
      if (f.evidence) card.append(mk('pre', 'gh-review-evidence', f.evidence));
      card.append(mk('div', 'gh-review-suggest', `Suggestion: ${f.suggestion}`));
      const actions = mk('div', 'gh-review-actions');
      const openBtn = mk('button', 'mini', 'Open');
      openBtn.type = 'button';
      openBtn.title = `Open ${f.path} at line ${f.line}`;
      openBtn.addEventListener('click', () => void this.openReviewFinding(f));
      actions.append(openBtn);
      if (f.suppressed) {
        const unsup = mk('button', 'mini', 'Unsuppress');
        unsup.type = 'button';
        unsup.addEventListener('click', () => void this.unsuppressFinding(f));
        actions.append(unsup);
      } else if (f.status !== 'fixed') {
        const issueBtn = mk('button', 'mini', 'Create issue');
        issueBtn.type = 'button';
        issueBtn.addEventListener('click', () => this.openIssueFromFinding(f));
        const sup = mk('button', 'mini', 'Suppress');
        sup.type = 'button';
        sup.addEventListener('click', () => this.openSuppressModal(f));
        actions.append(issueBtn, sup);
      }
      card.append(actions);
      list.append(card);
    }
    if (visible.length > page.length) {
      const more = mk('button', 'tb-btn', `Show more (${visible.length - page.length} remaining)`);
      more.type = 'button';
      more.addEventListener('click', () => {
        this.reviewVisibleLimit += 80;
        this.renderReview();
      });
      const wrap = mk('div', 'gh-empty');
      wrap.append(more);
      list.append(wrap);
    }
  }

  private renderReviewBulkBar(): void {
    const bulk = this.reviewBulkEl;
    const visible = this.reviewBulkVisible;
    if (!this.reviewResult || !visible.length) {
      bulk.hidden = true;
      bulk.replaceChildren();
      return;
    }
    bulk.hidden = false;
    bulk.replaceChildren();
    const add = (label: string, id: string, onClick: () => void): HTMLButtonElement => {
      const b = mk('button', 'mini', label);
      b.type = 'button';
      b.id = id;
      b.addEventListener('click', onClick);
      bulk.append(b);
      return b;
    };
    bulk.append(mk('span', 'gh-muted', `${visible.length} shown`));
    add('Select shown', 'gh-review-select-all', () => {
      for (const f of visible) if (!f.suppressed) this.reviewChecked.add(f.fingerprint);
      this.renderReview();
    });
    add('Clear', 'gh-review-clear', () => {
      this.reviewChecked.clear();
      this.renderReview();
    });
    add('Create issues', 'gh-review-bulk-issue', () => void this.bulkCreateIssues());
    add('Suppress', 'gh-review-bulk-suppress', () => this.bulkSuppress());
    add('Copy Markdown', 'gh-review-bulk-copy', () => void this.bulkCopyMarkdown());
    const count = mk('span', 'gh-muted', '0 selected');
    bulk.append(count);
    this.updateReviewBulkButtons();
  }

  private updateReviewBulkButtons(): void {
    const n = this.reviewChecked.size;
    const count = this.reviewBulkEl.querySelector<HTMLSpanElement>(':scope > span.gh-muted:last-child');
    if (count) count.textContent = `${n} selected`;
    for (const id of ['gh-review-bulk-issue', 'gh-review-bulk-suppress', 'gh-review-bulk-copy']) {
      const b = this.reviewBulkEl.querySelector<HTMLButtonElement>(`#${id}`);
      if (b) b.disabled = n === 0;
    }
  }

  private checkedFindings(): ReviewFinding[] {
    const review = this.reviewResult;
    if (!review) return [];
    return review.findings.filter((f) => this.reviewChecked.has(f.fingerprint));
  }

  private findingIssuePayload(f: ReviewFinding): { title: string; body: string; labels: string[]; origin: { fingerprint: string; rule: string; path: string; line: number } } {
    const label = f.category === 'security' || f.severity === 'error' || f.category === 'correctness' ? 'bug' : 'enhancement';
    return {
      title: `[${f.rule}] ${f.message}`.slice(0, 150),
      body: [
        `Rule: ${f.rule} (${f.category}, ${f.severity}, ${f.confidence} confidence)`,
        `Location: ${f.path}:${f.line}`,
        `Evidence: ${f.evidence}`,
        `Suggestion: ${f.suggestion}`,
        '',
        'Fix with a commit message such as "Fix ... #<this issue>" (or "Closes #<n>") to record fix evidence.',
      ].join('\n'),
      labels: [label],
      origin: { fingerprint: f.fingerprint, rule: f.rule, path: f.path, line: f.line },
    };
  }

  private async bulkCreateIssues(): Promise<void> {
    const items = this.checkedFindings().filter((f) => !f.suppressed && f.status !== 'fixed');
    if (!items.length) {
      this.msg('Select at least one active finding first.', true);
      return;
    }
    let created = 0;
    let lastRes: IdeResult | null = null;
    for (const f of items) {
      const payload = this.findingIssuePayload(f);
      const res = await this.core.tabIde({
        type: 'issueCreate',
        repoId: this.currentRepoId,
        title: payload.title,
        body: payload.body,
        labels: payload.labels,
        origin: payload.origin,
      });
      if (res.ok) {
        created++;
        lastRes = res;
      }
    }
    this.reviewChecked.clear();
    if (lastRes) this.applyResult(lastRes);
    this.msg(`Created ${created} issue${created === 1 ? '' : 's'} from selected findings.`);
  }

  private bulkSuppress(): void {
    const items = this.checkedFindings().filter((f) => !f.suppressed && f.status !== 'fixed');
    if (!items.length) {
      this.msg('Select at least one active finding first.', true);
      return;
    }
    this.openModal({
      title: `Suppress ${items.length} finding${items.length === 1 ? '' : 's'}`,
      fields: [{ name: 'reason', label: 'Reason (stored locally)', value: 'Accepted in this repository' }],
      submitLabel: 'Suppress selected',
      onSubmit: async (values) => {
        for (const f of items) {
          const res = await this.core.tabIde({
            type: 'suppressFinding',
            repoId: this.currentRepoId,
            fingerprint: f.fingerprint,
            rule: f.rule,
            path: f.path,
            reason: values.reason ?? '',
          });
          if (!res.ok) return res.error ?? 'A finding could not be suppressed.';
        }
        this.reviewChecked.clear();
        await this.loadReview(false);
        if (this.editorVisible) this.scheduleInlineDiagnostics();
        this.msg(`Suppressed ${items.length} finding${items.length === 1 ? '' : 's'}.`);
        return undefined;
      },
    });
  }

  private async copyTextToClipboard(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      /* fall through to the textarea fallback */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  private async bulkCopyMarkdown(): Promise<void> {
    const items = this.checkedFindings();
    if (!items.length) {
      this.msg('Select at least one finding first.', true);
      return;
    }
    const review = this.reviewResult;
    const lines = [`# Review findings - ${review?.label ?? 'IDE'} vs ${review?.baselineLabel ?? ''}`, ''];
    for (const f of items) {
      lines.push(`- [${f.status ?? 'current'}][${f.severity}] ${f.rule} ${f.path}:${f.line} - ${f.message}`);
      if (f.evidence) lines.push(`  - Evidence: ${f.evidence.replace(/\s+/g, ' ')}`);
      lines.push(`  - Suggestion: ${f.suggestion}`);
    }
    const ok = await this.copyTextToClipboard(lines.join('\n') + '\n');
    this.msg(ok ? `Copied ${items.length} finding${items.length === 1 ? '' : 's'} as Markdown.` : 'The clipboard refused the copy.', !ok);
  }

  private appendPathReviewChips(container: HTMLElement, review: IdeReviewResult | null | undefined, path: string): void {
    if (!review) return;
    const list = review.findings.filter((f) => !f.suppressed && f.path === path && (f.status === 'new' || f.status === 'worsened' || f.status === 'fixed'));
    if (!list.length) return;
    const fixed = list.filter((f) => f.status === 'fixed').length;
    const fresh = list.filter((f) => f.status === 'new' || f.status === 'worsened').length;
    if (fixed) container.append(this.reviewChip('fixed', `${fixed} fixed`));
    if (fresh) container.append(this.reviewChip('new', `${fresh} new`));
  }

  private renderReviewBrief(container: HTMLElement, review: IdeReviewResult | null): void {
    if (!review) return;
    const box = mk('div', 'gh-review-brief');
    const head = mk('div', 'gh-review-row');
    head.append(
      mk('strong', '', `Review: ${review.label}`),
      this.reviewChip(review.risk.grade, `Risk ${review.risk.score}/100 ${review.risk.grade}`),
      this.reviewChip('new', `${review.counts.new} new`),
      this.reviewChip('fixed', `${review.counts.fixed} fixed`),
      this.reviewChip('still', `${review.counts.still} still present`),
      this.reviewChip('worsened', `${review.counts.worsened} worsened`),
    );
    box.append(head);
    if (review.insights) {
      const ins = review.insights;
      box.append(
        mk(
          'div',
          'gh-review-meta',
          `Change insights: ${plural(ins.changedFiles.length, 'file')}, +${ins.addedLines} -${ins.removedLines} | API changes ${ins.apiChanges.length} | impacted ${ins.impactedFiles.length} | tests ${ins.testsChanged.length} | docs ${ins.docsChanged.length}`,
        ),
      );
      if (ins.manifestNotes.length) box.append(mk('div', 'gh-review-meta', `Manifest: ${ins.manifestNotes.join('; ')}`));
    }
    if (review.risk.factors.length) box.append(mk('div', 'gh-review-meta', `Risk factors: ${review.risk.factors.join('; ')}`));
    if (review.limits.length) box.append(mk('div', 'gh-review-meta', `Limits: ${review.limits.join('; ')}`));
    const notable = review.findings
      .filter((f) => f.status === 'fixed' || f.status === 'new' || f.status === 'worsened' || f.severity === 'error')
      .slice(0, 8);
    for (const f of notable) {
      const row = mk('div', 'gh-review-row');
      row.append(
        this.reviewChip(f.status ?? 'still', f.status ?? 'still'),
        this.reviewChip(f.severity, f.severity),
        mk('span', '', `${f.path}:${f.line} ${f.rule} - ${f.message}`),
      );
      box.append(row);
    }
    if (!notable.length) box.append(mk('div', 'gh-review-meta', 'No new, fixed or error findings in this change.'));
    if (review.issueFixes.length) box.append(mk('div', 'gh-review-meta', 'Fix evidence:'));
    for (const item of review.issueFixes.slice(0, 6)) {
      const ev = item.evidence;
      const row = mk('div', 'gh-review-row');
      row.append(mk('strong', '', `#${item.issue} ${item.title}`), this.reviewChip(ev.status, ev.status), mk('span', 'gh-muted', ev.summary));
      box.append(row);
    }
    container.append(box);
  }

  private async openReviewFinding(f: ReviewFinding): Promise<void> {
    const node = this.treeView?.nodes.find((n) => n.path === f.path && n.type === 'file');
    if (!node) {
      this.msg(`'${f.path}' is not in the current repository tree.`, true);
      return;
    }
    this.setGhTab('code');
    await this.openFile(this.fullPath(f.path), f.path);
    const line = Math.max(1, f.line);
    if (this.editorVisible) {
      if (this.mode === 'large') this.large.gotoLine(line);
      else this.small.gotoLine(line);
    }
  }

  private openSuppressModal(f: ReviewFinding): void {
    this.openModal({
      title: `Suppress ${f.rule} in ${f.path}`,
      fields: [{ name: 'reason', label: 'Reason (stored locally)', value: 'Accepted in this repository' }],
      submitLabel: 'Suppress finding',
      onSubmit: async (values) => {
        const res = await this.core.tabIde({
          type: 'suppressFinding',
          repoId: this.currentRepoId,
          fingerprint: f.fingerprint,
          rule: f.rule,
          path: f.path,
          reason: values.reason ?? '',
        });
        if (!res.ok) return res.error ?? 'The finding could not be suppressed.';
        await this.loadReview(false);
        if (this.editorVisible) this.scheduleInlineDiagnostics();
        this.msg(res.notice ?? 'Finding suppressed.');
        return undefined;
      },
    });
  }

  private async unsuppressFinding(f: ReviewFinding): Promise<void> {
    const res = await this.core.tabIde({ type: 'unsuppressFinding', repoId: this.currentRepoId, fingerprint: f.fingerprint });
    if (!res.ok) {
      this.msg(res.error ?? 'The finding could not be unsuppressed.', true);
      return;
    }
    await this.loadReview(false);
    if (this.editorVisible) this.scheduleInlineDiagnostics();
    this.msg(res.notice ?? 'Finding unsuppressed.');
  }

  private openIssueFromFinding(f: ReviewFinding): void {
    const payload = this.findingIssuePayload(f);
    this.openModal({
      title: `Create issue from ${f.rule} finding`,
      fields: [
        { name: 'title', label: 'Title', required: true, value: payload.title },
        { name: 'body', label: 'Description', type: 'textarea', rows: 7, value: payload.body },
        { name: 'labels', label: 'Labels (comma separated)', value: payload.labels.join(', ') },
      ],
      submitLabel: 'Create issue',
      onSubmit: async (values) => {
        const labels = (values.labels ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        const res = await this.core.tabIde({
          type: 'issueCreate',
          repoId: this.currentRepoId,
          title: values.title ?? payload.title,
          body: values.body ?? '',
          labels,
          origin: payload.origin,
        });
        if (!res.ok) return res.error ?? 'The issue could not be created.';
        this.applyResult(res);
        this.selectedIssue = res.issues?.[0]?.number ?? null;
        this.msg(res.notice ?? 'Issue created from finding.');
        return undefined;
      },
    });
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
    const commits = this.meta.commits;
    this.commitsBranchEl.textContent = `${view.currentBranch} | ${commits === null ? 'loading...' : plural(commits.length, 'commit')}`;
    this.commitListEl.replaceChildren();
    this.commitListEl.classList.toggle('has-detail', this.commitDetail !== null);
    if (this.viewError) this.commitListEl.append(mk('div', 'gh-empty', this.viewError));
    if (commits === null) {
      this.commitListEl.append(mk('div', 'gh-empty', 'Loading commits...'));
      this.commitDetailEl.hidden = true;
      return;
    }
    if (!commits.length) this.commitListEl.append(mk('div', 'gh-empty', 'No commits yet. Save a file and use Commit changes.'));
    for (const c of commits) {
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
      this.commitReview = null;
      this.renderCommits();
    });
    head.append(mk('span', 'gh-badge', c.id), back);
    this.commitDetailEl.append(head);
    this.commitDetailEl.append(mk('div', 'gh-detail-meta', `Commit ${c.id} on ${c.branch} | user | ${formatWhen(c.at)} | parent ${c.parent ?? 'none'} | ${plural(c.files, 'file')} changed, +${c.added} -${c.removed}`));
    const changes = mk('div', 'gh-changes');
    for (const ch of c.changes) {
      const row = mk('div', 'gh-change-row');
      row.append(mk('span', 'gh-change-path', `${ch.status === 'added' ? 'A' : ch.status === 'deleted' ? 'D' : 'M'} ${ch.path}`), mk('span', 'gh-add', `+${ch.added}`), mk('span', 'gh-del', `-${ch.removed}`));
      this.appendPathReviewChips(row, this.commitReview, ch.path);
      if (ch.truncated) row.append(mk('span', 'gh-muted', '(large)'));
      changes.append(row);
    }
    this.commitDetailEl.append(changes);
    for (const d of detail.diffs) {
      const box = mk('div', 'gh-diff');
      const h = mk('div', 'gh-diff-head');
      h.append(mk('span', '', `${d.status === 'added' ? 'A' : d.status === 'deleted' ? 'D' : 'M'} ${d.path}`), mk('span', 'gh-add', `+${d.added}`), mk('span', 'gh-del', `-${d.removed}`));
      this.appendPathReviewChips(h, this.commitReview, d.path);
      box.append(h);
      if (d.before !== undefined) box.append(mk('pre', 'gh-diff-before', d.before.split('\n').map((l) => `- ${l}`).join('\n')));
      if (d.after !== undefined) box.append(mk('pre', 'gh-diff-after', d.after.split('\n').map((l) => `+ ${l}`).join('\n')));
      if (d.truncated || (d.before === undefined && d.after === undefined)) {
        box.append(mk('div', 'gh-muted', d.truncated ? 'Diff preview was truncated; large or binary content is not archived.' : 'No archived diff preview for this file.'));
      }
      this.commitDetailEl.append(box);
    }
    this.renderReviewBrief(this.commitDetailEl, this.commitReview);
  }

  private async openCommitDetail(commitId: string): Promise<void> {
    try {
      const res = await this.core.tabIde({ type: 'commitDetail', repoId: this.currentRepoId, commitId });
      if (!res.ok || !res.commitDetail) {
        this.viewError = res.error ?? 'The commit could not be loaded.';
        this.commitReview = null;
        this.renderCommits();
        return;
      }
      this.commitDetail = res.commitDetail;
      this.commitReview = res.review ?? null;
      this.renderCommits();
    } catch {
      this.viewError = 'The commit could not be loaded.';
      this.commitReview = null;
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
    const all = this.meta.issues;
    if (all === null) {
      this.issueListEl.replaceChildren(mk('div', 'gh-empty', this.viewError || 'Loading issues...'));
      this.issueDetailEl.hidden = true;
      this.issueDetailEl.replaceChildren();
      return;
    }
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
    if (issue.evidence) {
      const ev = issue.evidence;
      const box = mk('div', `gh-evidence ${ev.status}`);
      const ehead = mk('div', 'gh-review-row');
      ehead.append(mk('strong', '', 'Fix evidence'), this.reviewChip(ev.status, ev.status));
      box.append(ehead, mk('div', '', ev.summary));
      const bits: string[] = [];
      if (ev.commits.length) bits.push(`commits: ${ev.commits.join(', ')}`);
      if (ev.prs.length) bits.push(`PRs: ${ev.prs.map((n) => `#${n}`).join(', ')}`);
      if (ev.testsChanged) bits.push('tests changed');
      if (ev.checksPassed) bits.push('checks passed');
      if (bits.length) box.append(mk('div', 'gh-review-meta', bits.join(' | ')));
      if (ev.fixedFindings.length) {
        const ul = mk('ul', 'gh-evidence-list');
        for (const f of ev.fixedFindings) ul.append(mk('li', '', f));
        box.append(ul);
      }
      this.issueDetailEl.append(box);
    }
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
        this.selectedIssue = res.issues?.[0]?.number ?? null;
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
    const all = this.meta.prs;
    if (all === null) {
      this.prListEl.replaceChildren(mk('div', 'gh-empty', this.viewError || 'Loading pull requests...'));
      this.prDetailEl.hidden = true;
      this.prDetailEl.replaceChildren();
      return;
    }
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
      if (pr.mergeGate && !pr.mergeGate.ready) {
        merge.disabled = true;
        merge.title = pr.mergeGate.blockers.join('; ');
      }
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
    if (pr.linkedIssues && pr.linkedIssues.length) this.prDetailEl.append(mk('div', 'gh-detail-meta', `linked issues: ${pr.linkedIssues.map((n) => `#${n}`).join(', ')}`));
    this.prDetailEl.append(mk('div', 'gh-body', pr.body || '(no description)'));
    if (pr.mergeGate) {
      const gate = mk('div', `gh-merge-gate ${pr.mergeGate.ready ? 'ready' : 'blocked'}`);
      const ghead = mk('div', 'gh-review-row');
      ghead.append(mk('strong', '', `Merge gate: ${pr.mergeGate.ready ? 'ready' : 'blocked'}`));
      if (pr.mergeGate.ready) ghead.append(this.reviewChip('verified', 'ready'));
      else ghead.append(this.reviewChip('regressed', 'blocked'));
      gate.append(ghead);
      if (pr.mergeGate.blockers.length) {
        const ul = mk('ul', 'gh-evidence-list');
        for (const b of pr.mergeGate.blockers) ul.append(mk('li', '', b));
        gate.append(ul);
      }
      if (pr.mergeGate.notes.length) gate.append(mk('div', 'gh-review-meta', `Notes: ${pr.mergeGate.notes.join('; ')}`));
      this.prDetailEl.append(gate);
    }
    this.prDetailEl.append(mk('div', 'gh-detail-meta', `${plural(pr.files, 'file')} changed, +${pr.added} -${pr.removed}`));
    const changes = mk('div', 'gh-changes');
    for (const ch of pr.changes) {
      const row = mk('div', 'gh-change-row');
      row.append(mk('span', 'gh-change-path', `${ch.status === 'added' ? 'A' : ch.status === 'deleted' ? 'D' : 'M'} ${ch.path}`), mk('span', 'gh-add', `+${ch.added}`), mk('span', 'gh-del', `-${ch.removed}`));
      this.appendPathReviewChips(row, pr.review, ch.path);
      changes.append(row);
    }
    this.prDetailEl.append(changes);
    this.renderReviewBrief(this.prDetailEl, pr.review ?? null);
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
        this.selectedPr = res.prs?.[0]?.number ?? null;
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
    const runs = this.meta.runs;
    this.runListEl.replaceChildren();
    this.runListEl.classList.toggle('has-detail', this.selectedRun !== null);
    if (this.viewError) this.runListEl.append(mk('div', 'gh-empty', this.viewError));
    if (runs === null) {
      this.runListEl.append(mk('div', 'gh-empty', 'Loading workflow runs...'));
      this.runDetailEl.hidden = true;
      return;
    }
    if (!runs.length) this.runListEl.append(mk('div', 'gh-empty', 'No workflow runs yet. Use Run workflow: Checks.'));
    for (const run of runs) {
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
    const run: IdeWorkflowRun | undefined = runs.find((r) => r.id === this.selectedRun);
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
    this.selectedRun = res.runs?.[0]?.id ?? null;
    this.applyResult(res);
    this.msg(res.notice ?? 'Checks completed.');
  }

  // ------------------------------------------------------------------ releases

  private renderReleases(): void {
    const view = this.repoView;
    if (!view) return;
    const releases = this.meta.releases;
    this.releaseListEl.replaceChildren();
    this.releaseListEl.classList.toggle('has-detail', this.selectedRelease !== null);
    if (this.viewError) this.releaseListEl.append(mk('div', 'gh-empty', this.viewError));
    if (releases === null) {
      this.releaseListEl.append(mk('div', 'gh-empty', 'Loading releases...'));
      this.releaseDetailEl.hidden = true;
      return;
    }
    if (!releases.length) this.releaseListEl.append(mk('div', 'gh-empty', 'No releases yet. Use New release to tag one.'));
    for (const rel of releases) {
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
    const rel: IdeRelease | undefined = releases.find((r) => r.id === this.selectedRelease);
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
    const commits = this.meta.commits ?? [];
    const commitOptions = [{ value: '', label: `Latest on ${view.currentBranch}` }, ...commits.slice(0, 20).map((c) => ({ value: c.id, label: `${c.id} ${c.message}` }))];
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
        this.selectedRelease = res.releases?.[0]?.id ?? null;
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
        this.selectSingle(null);
        this.anchorPath = null;
        this.currentDir = '';
        this.collapsed.clear();
        this.resetMeta(this.currentRepoId);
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
    this.selectSingle(null);
    this.anchorPath = null;
    this.currentDir = '';
    this.collapsed.clear();
    this.resetMeta(HOME_REPO);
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
        this.selectSingle(null);
        this.anchorPath = null;
        this.currentDir = '';
        this.collapsed.clear();
        this.resetMeta(this.currentRepoId);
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
    this.clearInlineDiagnostics();
    this.previewOpen = false;
    this.previewEl.hidden = true;
    this.previewToggleBtn.textContent = 'Preview';
    this.previewToggleBtn.setAttribute('aria-pressed', 'false');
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

  applyBufferText(path: string, text: string): boolean {
    const doc = this.doc;
    if (!this.editorVisible || !doc || doc.readOnly) return false;
    const rel = path.replace(/^\/home\/user\/?/, '').replace(/^\/+/, '');
    if (doc.path !== path && this.docRel !== rel && !doc.path.endsWith('/' + rel)) return false;
    this.loadIntoEditor(text, this.language);
    this.editStamp++;
    this.setDirty(true);
    this.scheduleInlineDiagnostics();
    if (this.previewOpen) this.renderPreview();
    return true;
  }

  shutdown(): void {
    this.closeModal();
    this.large.shutdown();
  }
}
