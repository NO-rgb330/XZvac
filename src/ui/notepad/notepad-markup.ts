/** Static markup for the Notepad IDE tab, injected when the lazy Notepad chunk loads. */
export const NOTEPAD_HTML = `
<header class="gh-topbar">
  <span class="gh-brand">XZvac <span class="gh-logo">Repositories</span></span>
  <span id="gh-top-repo" class="gh-top-repo">user/home</span>
  <span class="spacer"></span>
  <input id="gh-repo-search" class="gh-search" type="search" placeholder="Find a repository..." aria-label="Find a repository" spellcheck="false" autocomplete="off">
  <span id="gh-version-badge" class="gh-badge" title="Active build"></span>
  <button id="gh-new-repo" class="tb-btn primary" type="button">New repository</button>
</header>
<div class="gh-layout">
  <aside class="gh-repos-pane">
    <div class="gh-pane-head"><span>Repositories</span><span id="gh-repo-count" class="gh-count">1 / 1000</span></div>
    <div id="gh-repo-list" class="gh-repo-list" role="listbox" aria-label="Repositories"></div>
    <div class="gh-pane-foot">
      <div class="gh-foot-title">Saved builds</div>
      <div id="gh-builds" class="gh-builds"></div>
    </div>
  </aside>
  <main class="gh-repo-main">
    <div class="gh-repo-head">
      <div class="gh-repo-title-row">
        <span class="gh-repo-icon" aria-hidden="true">[]</span>
        <span class="gh-muted">user</span><span class="gh-muted">/</span><strong id="gh-repo-name">home</strong>
        <span id="gh-visibility" class="gh-badge">Private</span>
        <button id="gh-star" class="mini" type="button" title="Star repository" aria-pressed="false">Star</button>
        <span class="spacer"></span>
        <button id="gh-new-file-top" class="tb-btn" type="button">Add file</button>
        <button id="gh-new-folder-top" class="tb-btn" type="button">Add folder</button>
        <button id="gh-upload" class="tb-btn" type="button">Upload</button>
      </div>
      <div class="gh-repo-sub">
        <span id="gh-repo-desc" class="gh-repo-desc"></span>
        <span class="spacer"></span>
        <label class="gh-branch-label">Branch
          <select id="gh-branch" class="gh-select" aria-label="Current branch"></select>
        </label>
        <button id="gh-new-branch" class="mini" type="button">New branch</button>
      </div>
    </div>
    <nav class="gh-nav" role="tablist" aria-label="Repository sections">
      <button type="button" class="gh-nav-btn active" data-gh-tab="code" role="tab" aria-selected="true">Code</button>
      <button type="button" class="gh-nav-btn" data-gh-tab="issues" role="tab" aria-selected="false">Issues <span id="gh-issues-count" class="gh-pill">0</span></button>
      <button type="button" class="gh-nav-btn" data-gh-tab="prs" role="tab" aria-selected="false">Pull requests <span id="gh-prs-count" class="gh-pill">0</span></button>
      <button type="button" class="gh-nav-btn" data-gh-tab="commits" role="tab" aria-selected="false">Commits <span id="gh-commits-count" class="gh-pill">0</span></button>
      <button type="button" class="gh-nav-btn" data-gh-tab="actions" role="tab" aria-selected="false">Actions <span id="gh-actions-count" class="gh-pill">0</span></button>
      <button type="button" class="gh-nav-btn" data-gh-tab="releases" role="tab" aria-selected="false">Releases <span id="gh-releases-count" class="gh-pill">0</span></button>
      <button type="button" class="gh-nav-btn" data-gh-tab="settings" role="tab" aria-selected="false">Settings</button>
    </nav>
    <div class="gh-views">
      <section id="gh-view-code" class="gh-view active" role="tabpanel" aria-label="Code">
        <div class="gh-code-layout">
          <aside class="gh-tree-pane">
            <div class="gh-tree-toolbar"><span id="gh-tree-path" class="gh-tree-path">/</span><span class="spacer"></span><button id="nt-new" class="mini" type="button" title="New file in the selected folder">New file</button><button id="gh-new-folder" class="mini" type="button">New folder</button></div>
            <div class="gh-tree-actions"><button id="gh-rename" class="mini" type="button">Rename</button><button id="gh-delete" class="mini" type="button">Delete</button><button id="gh-refresh" class="mini" type="button">Refresh</button></div>
            <input id="gh-file-filter" class="gh-filter" type="search" placeholder="Find a file..." aria-label="Find a file" spellcheck="false" autocomplete="off">
            <div id="nt-files" class="tool-list gh-tree" role="listbox" aria-label="Repository files"></div>
            <div id="nt-empty" class="tool-empty">This repository is empty. Create a file or folder, or upload files.</div>
            <input id="gh-upload-input" type="file" multiple hidden>
          </aside>
          <div class="gh-code-pane">
            <div id="gh-repo-home" class="gh-repo-home">
              <div class="gh-repo-home-head"><strong id="gh-home-title">home</strong><span id="gh-home-visibility" class="gh-badge">Private</span></div>
              <p id="gh-home-desc" class="gh-home-desc"></p>
              <div id="gh-readme" class="gh-readme"></div>
              <div class="gh-home-actions"><button id="gh-home-new" class="tb-btn primary" type="button">New file</button><button id="gh-home-folder" class="tb-btn" type="button">New folder</button><button id="gh-home-readme" class="tb-btn" type="button">Add README</button></div>
            </div>
            <div id="nt-editor-wrap" class="nt-editor-wrap" hidden>
              <div class="tool-head gh-editor-head">
                <span id="gh-crumb" class="gh-crumb"></span>
                <input id="nt-name" class="nt-name" type="text" spellcheck="false" autocomplete="off" aria-label="File name" value="untitled.txt">
                <span id="nt-state" class="nt-state">New file</span>
                <span class="spacer"></span>
                <button id="nt-find-toggle" class="tb-btn" type="button" title="Find and replace (Ctrl+F)">Find</button>
                <button id="nt-save" class="tb-btn primary" type="button">Save</button>
                <button id="nt-reload" class="tb-btn" type="button" title="Reopen the file from XZvac, discarding edits">Reload</button>
                <button id="gh-editor-close" class="mini" type="button" title="Back to the repository">Close</button>
              </div>
              <div id="nt-findbar" class="nt-findbar" hidden>
                <input id="nt-find" type="text" spellcheck="false" autocomplete="off" aria-label="Find" placeholder="Find"><input id="nt-replace" type="text" spellcheck="false" autocomplete="off" aria-label="Replace with" placeholder="Replace with"><button id="nt-find-case" type="button" aria-pressed="false" title="Match case">Aa</button><button id="nt-find-prev" type="button" title="Previous match">Prev</button><button id="nt-find-next" type="button" title="Next match">Next</button><button id="nt-replace-one" type="button">Replace</button><button id="nt-replace-all" type="button">All</button><span class="spacer"></span><input id="nt-goto" class="nt-goto" type="text" spellcheck="false" autocomplete="off" aria-label="Go to line" placeholder="Line"><button id="nt-goto-btn" type="button">Go</button><span id="nt-find-count" class="nt-find-count"></span><button id="nt-find-close" type="button" aria-label="Close find bar" title="Close find bar">x</button>
              </div>
              <div id="nt-editor" class="nt-editor">
                <div id="nt-gutter" class="nt-gutter" aria-hidden="true"></div>
                <div id="nt-stage">
                  <textarea id="nt-text" spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off" aria-label="Notepad text"></textarea>
                  <pre id="nt-hl" aria-hidden="true"></pre>
                  <div id="nt-large" hidden>
                    <div id="nt-large-view" tabindex="-1" role="textbox" aria-label="Notepad text (large file)" aria-multiline="true">
                      <div id="nt-large-sizer" class="nt-large-sizer"></div>
                      <div id="nt-large-rows" class="nt-large-rows"></div>
                      <div id="nt-large-sels" class="nt-large-sels"></div>
                      <div id="nt-large-caret" class="nt-large-caret"></div>
                    </div>
                  </div>
                </div>
              </div>
              <div class="gh-commit-box"><span class="gh-muted">Commit to <strong id="gh-commit-branch">main</strong></span><input id="gh-commit-msg" class="gh-commit-input" type="text" placeholder="Commit message" aria-label="Commit message" spellcheck="false" autocomplete="off"><button id="gh-commit-btn" class="tb-btn primary" type="button">Commit changes</button></div>
              <div class="tool-foot"><span id="nt-msg" class="tool-msg"></span><span class="spacer"></span><span id="nt-lang">Plain text</span><span id="nt-pos">Ln 1, Col 1</span><span id="nt-enc">UTF-8</span><span id="nt-eol">LF</span></div>
            </div>
          </div>
          <aside class="gh-about" id="gh-about">
            <div class="gh-about-title">About</div>
            <p id="gh-about-desc" class="gh-about-desc"></p>
            <div id="gh-about-topics" class="gh-topics"></div>
            <div class="gh-about-row"><span>Files</span><strong id="gh-about-files">0</strong></div>
            <div class="gh-about-row"><span>Branches</span><strong id="gh-about-branches">1</strong></div>
            <div class="gh-about-row"><span>Commits</span><strong id="gh-about-commits">0</strong></div>
            <div class="gh-about-row"><span>Size</span><strong id="gh-about-size">0 B</strong></div>
            <div class="gh-about-title">Languages</div>
            <div id="gh-about-langs" class="gh-langs"></div>
            <div class="gh-about-title">Recent commits</div>
            <div id="gh-about-recent" class="gh-about-recent"></div>
          </aside>
        </div>
      </section>
      <section id="gh-view-issues" class="gh-view" role="tabpanel" aria-label="Issues" hidden>
        <div class="gh-view-head"><strong>Issues</strong><span class="spacer"></span><select id="gh-issue-filter" class="gh-select" aria-label="Filter issues"><option value="open">Open</option><option value="closed">Closed</option><option value="all">All</option></select><button id="gh-new-issue" class="tb-btn primary" type="button">New issue</button></div>
        <div id="gh-issue-list" class="gh-list"></div>
        <div id="gh-issue-detail" class="gh-detail" hidden></div>
      </section>
      <section id="gh-view-prs" class="gh-view" role="tabpanel" aria-label="Pull requests" hidden>
        <div class="gh-view-head"><strong>Pull requests</strong><span class="spacer"></span><select id="gh-pr-filter" class="gh-select" aria-label="Filter pull requests"><option value="open">Open</option><option value="closed">Closed</option><option value="merged">Merged</option><option value="all">All</option></select><button id="gh-new-pr" class="tb-btn primary" type="button">New pull request</button></div>
        <div id="gh-pr-list" class="gh-list"></div>
        <div id="gh-pr-detail" class="gh-detail" hidden></div>
      </section>
      <section id="gh-view-commits" class="gh-view" role="tabpanel" aria-label="Commits" hidden>
        <div class="gh-view-head"><strong>Commits</strong><span class="spacer"></span><span id="gh-commits-branch" class="gh-muted"></span></div>
        <div id="gh-commit-list" class="gh-list"></div>
        <div id="gh-commit-detail" class="gh-detail" hidden></div>
      </section>
      <section id="gh-view-actions" class="gh-view" role="tabpanel" aria-label="Actions" hidden>
        <div class="gh-view-head"><strong>Actions</strong><span class="spacer"></span><button id="gh-run-checks" class="tb-btn primary" type="button">Run workflow: Checks</button></div>
        <div id="gh-run-list" class="gh-list"></div>
        <div id="gh-run-detail" class="gh-detail" hidden></div>
      </section>
      <section id="gh-view-releases" class="gh-view" role="tabpanel" aria-label="Releases" hidden>
        <div class="gh-view-head"><strong>Releases</strong><span class="spacer"></span><button id="gh-new-release" class="tb-btn primary" type="button">New release</button></div>
        <div id="gh-release-list" class="gh-list"></div>
        <div id="gh-release-detail" class="gh-detail" hidden></div>
      </section>
      <section id="gh-view-settings" class="gh-view" role="tabpanel" aria-label="Settings" hidden>
        <div class="gh-view-head"><strong>Repository settings</strong></div>
        <div class="gh-settings">
          <label>Repository name<input id="gh-set-name" class="gh-input" type="text" spellcheck="false" autocomplete="off"></label>
          <label>Description<textarea id="gh-set-desc" class="gh-textarea" rows="3"></textarea></label>
          <label>Visibility<select id="gh-set-visibility" class="gh-select"><option value="private">Private</option><option value="public">Public</option></select></label>
          <label>Topics (comma separated)<input id="gh-set-topics" class="gh-input" type="text" spellcheck="false" autocomplete="off" placeholder="ide, local-first"></label>
          <label>Website<input id="gh-set-website" class="gh-input" type="text" spellcheck="false" autocomplete="off" placeholder="https://..."></label>
          <div class="gh-settings-actions"><button id="gh-set-save" class="tb-btn primary" type="button">Save settings</button><button id="gh-set-duplicate" class="tb-btn" type="button">Duplicate repository</button><span class="spacer"></span><button id="gh-set-delete" class="tb-btn danger" type="button">Delete repository</button></div>
          <div id="gh-settings-msg" class="gh-muted"></div>
        </div>
      </section>
    </div>
  </main>
</div>
<div id="gh-modal" class="gh-modal" hidden>
  <form id="gh-modal-form" class="gh-modal-box" role="dialog" aria-modal="true" aria-labelledby="gh-modal-title" novalidate>
    <div class="gh-modal-head"><strong id="gh-modal-title">Title</strong><button id="gh-modal-x" class="mini" type="button" aria-label="Close dialog">x</button></div>
    <div id="gh-modal-fields" class="gh-modal-fields"></div>
    <div class="gh-modal-foot"><span id="gh-modal-msg" class="gh-modal-msg"></span><span class="spacer"></span><button id="gh-modal-cancel" class="tb-btn" type="button">Cancel</button><button id="gh-modal-ok" class="tb-btn primary" type="submit">OK</button></div>
  </form>
</div>
`;
