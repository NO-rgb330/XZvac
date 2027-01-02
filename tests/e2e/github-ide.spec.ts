import { expect, test } from '@playwright/test';
import { boot, bufferText, run, runOut, textFile } from './helpers';

test('GitHub-style IDE: repositories, folders, file copy/paste/move/delete, commits, branches, PRs, issues, actions and releases', async ({ page }) => {
  test.setTimeout(240_000);
  page.on('dialog', (d) => void d.accept());
  await boot(page);
  await run(page, 'launch newtab ide');
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await expect(page.locator('.tab[data-tab="notepad"] .tab-main')).toHaveText('IDE');
  await expect(page.locator('#gh-repo-list .gh-repo-item')).toHaveCount(1);
  await expect(page.locator('#gh-repo-count')).toHaveText('1 / 1000');
  await expect(page.locator('#gh-repo-name')).toHaveText('home');
  await expect(page.locator('#gh-view-code')).toBeVisible();

  // Local-only IDE: the Settings section and visibility controls are gone.
  await expect(page.locator('.gh-nav-btn[data-gh-tab="settings"]')).toHaveCount(0);
  await expect(page.locator('#gh-view-settings')).toHaveCount(0);
  await expect(page.locator('#gh-visibility')).toHaveCount(0);

  // Create a repository with a README.
  await page.click('#gh-new-repo');
  await expect(page.locator('#gh-modal')).toBeVisible();
  await page.fill('#gh-dlg-name', 'my-app');
  await page.fill('#gh-dlg-description', 'First repo');
  await expect(page.locator('#gh-dlg-visibility')).toHaveCount(0);
  await page.check('#gh-dlg-readme');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#gh-repo-name')).toHaveText('my-app');
  await expect(page.locator('#gh-repo-count')).toHaveText('2 / 1000');
  await expect(page.locator('#gh-repo-list')).toContainText('my-app');
  await expect(page.locator('#nt-files')).toContainText('README.md');
  // The README rendered on the repository home.
  await expect(page.locator('#gh-readme h1')).toHaveText('my-app');
  await expect(page.locator('#gh-home-desc')).toHaveText('First repo');

  // Opening a file shows the editor.
  await page.locator('#nt-files .tool-item', { hasText: 'README.md' }).click();
  await expect(page.locator('#nt-name')).toHaveValue('README.md');
  await expect(page.locator('#nt-state')).toHaveText('Saved');
  await page.click('#gh-editor-close');
  await expect(page.locator('#gh-repo-home')).toBeVisible();

  // Make a folder and create a Python file inside it.
  await page.click('#gh-new-folder');
  await page.fill('#gh-dlg-name', 'src');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#nt-files .gh-dir')).toContainText(['src']);
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('main.py');
  await page.locator('#nt-text').click();
  await page.keyboard.type('def run():\n    print("hello")\n', { delay: 1 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved main.py');
  await expect(page.locator('#nt-state')).toHaveText('Saved');
  await expect(page.locator('#gh-crumb')).toContainText('my-app / src/main.py');
  await expect(page.locator('#nt-files .tool-item', { hasText: 'main.py' }).locator('.nt-file-lang')).toHaveText('Python');

  // Upload a file into the selected folder.
  await page.locator('#gh-upload-input').setInputFiles([textFile('helper.txt', 'x = 1\n')]);
  await expect(page.locator('#nt-msg')).toContainText('Imported 1 file');
  await expect(page.locator('#nt-files .tool-item', { hasText: 'helper.txt' })).toBeVisible();

  // Commit the working tree.
  await page.selectOption('#gh-branch', 'main');
  await page.fill('#gh-commit-msg', 'Add main.py');
  await page.click('#gh-commit-btn');
  await expect(page.locator('#nt-msg')).toContainText('Committed');
  await expect(page.locator('.gh-nav-btn[data-gh-tab="commits"] .gh-pill')).toHaveText('2');

  // Commits tab lists commits and opens a commit detail with files and stats.
  await page.click('.gh-nav-btn[data-gh-tab="commits"]');
  await expect(page.locator('#gh-commit-list')).toContainText('Initial commit');
  await expect(page.locator('#gh-commit-list')).toContainText('Add main.py');
  await page.locator('#gh-commit-list .gh-item', { hasText: 'Add main.py' }).click();
  await expect(page.locator('#gh-commit-detail')).toContainText('src/main.py');
  await expect(page.locator('#gh-commit-detail')).toContainText('+ def run():');
  await expect(page.locator('#gh-commit-detail')).toContainText('src/helper.txt');
  await page.click('.gh-nav-btn[data-gh-tab="code"]');

  // Copy/paste a file in the same folder gets a unique "copy" name.
  await page.locator('#nt-files .tool-item', { hasText: 'main.py' }).click();
  await expect(page.locator('#nt-name')).toHaveValue('main.py');
  await page.click('#gh-copy');
  await expect(page.locator('#nt-msg')).toContainText("Copied 'src/main.py'");
  await page.click('#gh-paste');
  await expect(page.locator('#nt-msg')).toContainText("Copied 'src/main.py' to 'src/main copy.py'");
  await expect(page.locator('#nt-files .tool-item', { hasText: 'main copy.py' })).toBeVisible();

  // Move the copy to the repository root.
  await page.click('#gh-move');
  await page.fill('#gh-dlg-dest', '');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#nt-msg')).toContainText("Moved 'src/main copy.py' to 'main copy.py'");
  await expect(page.locator('#nt-files .tool-item', { hasText: 'main copy.py' })).toBeVisible();

  // Delete it from the root.
  await page.click('#gh-delete');
  await expect(page.locator('#nt-msg')).toContainText("Deleted 'main copy.py'");
  await expect(page.locator('#nt-files .tool-item', { hasText: 'main copy.py' })).toHaveCount(0);

  // Copy an entire folder and delete the copy.
  await page.locator('#nt-files .gh-dir', { hasText: /^\s*v?\s*src\s*$/ }).click();
  await page.click('#gh-copy');
  await page.click('#gh-tree-path');
  await page.click('#gh-paste');
  await expect(page.locator('#nt-msg')).toContainText("Copied 'src' to 'src copy'");
  await expect(page.locator('#nt-files .gh-dir', { hasText: 'src copy' })).toBeVisible();
  await page.locator('#nt-files .gh-dir', { hasText: 'src copy' }).click();
  await page.click('#gh-delete');
  await expect(page.locator('#nt-msg')).toContainText("Deleted 'src copy'");
  await expect(page.locator('#nt-files .gh-dir', { hasText: 'src copy' })).toHaveCount(0);

  // Create a branch, change the file, commit and open a pull request.
  await page.click('#gh-new-branch');
  await page.fill('#gh-dlg-name', 'feature/greet');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-branch')).toHaveValue('feature/greet');
  await page.locator('#nt-files .tool-item', { hasText: 'main.py' }).click();
  await page.locator('#nt-text').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('print("branch")\n', { delay: 1 });
  await page.fill('#gh-commit-msg', 'Branch change');
  await page.click('#gh-commit-btn');
  await expect(page.locator('#nt-msg')).toContainText('Committed');
  await expect(page.locator('#nt-msg')).toContainText('feature/greet');

  await page.click('.gh-nav-btn[data-gh-tab="prs"]');
  await page.click('#gh-new-pr');
  await page.fill('#gh-dlg-title', 'Ship feature');
  await page.fill('#gh-dlg-body', 'Adds branch output');
  // The modal defaults to the current branch as head and main as base.
  await expect(page.locator('#gh-dlg-head')).toHaveValue('feature/greet');
  await expect(page.locator('#gh-dlg-base')).toHaveValue('main');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-pr-detail')).toContainText('#1 Ship feature');
  await expect(page.locator('#gh-pr-detail')).toContainText('feature/greet into main');
  await expect(page.locator('#gh-pr-detail')).toContainText('src/main.py');
  await expect(page.locator('#gh-pr-detail')).toContainText('+1');
  await page.click('#gh-pr-merge');
  await expect(page.locator('#gh-pr-detail')).toContainText('Merged');
  await page.selectOption('#gh-pr-filter', 'merged');
  await expect(page.locator('#gh-pr-list')).toContainText('Merged');
  await page.click('.gh-nav-btn[data-gh-tab="commits"]');
  await expect(page.locator('#gh-commit-list')).toContainText('Merge pull request #1 from feature/greet into main');

  // Issues: create, comment, close and filter.
  await page.click('.gh-nav-btn[data-gh-tab="issues"]');
  await page.click('#gh-new-issue');
  await page.fill('#gh-dlg-title', 'Bug in run()');
  await page.fill('#gh-dlg-body', 'It prints hello');
  await page.fill('#gh-dlg-labels', 'bug');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-issue-detail')).toContainText('#1 Bug in run()');
  await expect(page.locator('#gh-issue-detail')).toContainText('labels: bug');
  await page.fill('#gh-issue-comment', 'Fixed soon');
  await page.click('#gh-issue-comment-btn');
  await expect(page.locator('#gh-issue-detail')).toContainText('Fixed soon');
  await page.click('#gh-issue-toggle');
  await expect(page.locator('#gh-issue-detail')).toContainText('Closed');
  await page.selectOption('#gh-issue-filter', 'closed');
  await expect(page.locator('#gh-issue-list')).toContainText('#1 Bug in run()');
  await expect(page.locator('#gh-issues-count')).toHaveText('0');

  // Actions: run the local Checks workflow.
  await page.click('.gh-nav-btn[data-gh-tab="actions"]');
  await page.click('#gh-run-checks');
  await expect(page.locator('#gh-run-list')).toContainText('Checks #1');
  await expect(page.locator('#gh-run-detail')).toContainText('README present');
  await expect(page.locator('#gh-run-detail')).toContainText('No obvious secrets');
  await expect(page.locator('#gh-run-detail')).toContainText('PASS');

  // Releases.
  await page.click('.gh-nav-btn[data-gh-tab="releases"]');
  await page.click('#gh-new-release');
  await page.fill('#gh-dlg-tag', 'v0.1.0');
  await page.fill('#gh-dlg-title', 'First release');
  await page.fill('#gh-dlg-body', 'Initial version');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-release-list')).toContainText('v0.1.0');
  await expect(page.locator('#gh-release-detail')).toContainText('First release');
  await expect(page.locator('#gh-release-detail')).toContainText('Initial version');

  // Duplicate and delete repositories from the header (no Settings tab needed).
  await page.click('#gh-duplicate-repo');
  await page.fill('#gh-dlg-name', 'my-app-copy');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#gh-repo-name')).toHaveText('my-app-copy');
  await expect(page.locator('#gh-repo-count')).toHaveText('3 / 1000');
  await page.click('#gh-delete-repo');
  await expect(page.locator('#gh-repo-name')).toHaveText('home');
  await expect(page.locator('#gh-repo-count')).toHaveText('2 / 1000');
  await expect(page.locator('#gh-delete-repo')).toBeDisabled();

  // The repository's files still live in the normal VFS.
  await page.click('#tab-btn-cmd');
  await page.locator('#term').click({ position: { x: 200, y: 200 } });
  const out = await runOut(page, 'type repos/my-app/src/main.py');
  expect(out).toContain('def run():');
  expect(out).toContain('print("branch")');

  // Folders created in /home/user/repos through the command line are adopted as repositories.
  await run(page, 'md repos/adopted');
  await page.click('.tab[data-tab="notepad"] .tab-main');
  await page.waitForSelector('#tab-notepad:not([hidden])');
  await page.click('#gh-refresh');
  await expect(page.locator('#gh-repo-list')).toContainText('adopted');
  await expect(page.locator('#gh-repo-count')).toHaveText('3 / 1000');
});

test('IDE: a binary file can be selected and deleted from the tree', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('dialog', (d) => void d.accept());
  await boot(page);
  await run(page, 'launch newtab ide');
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  await page.locator('#gh-upload-input').setInputFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }]);
  await expect(page.locator('#nt-msg')).toContainText('Imported 1 file');
  const row = page.locator('#nt-files .tool-item', { hasText: 'pixel.png' });
  await expect(row).toBeVisible();

  // Clicking a non-text file selects it even though the editor cannot open it.
  await row.click();
  await expect(page.locator('#nt-msg')).toContainText("isn't a text file");
  await expect(page.locator('#nt-msg')).toContainText('Open in Hex Analyser');
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#gh-delete')).toBeEnabled();
  await expect(page.locator('#gh-open-hex')).toBeEnabled();

  // The selected binary can be opened in the Hex Analyser tab.
  await page.click('#gh-open-hex');
  await expect(page.locator('#tab-hex')).toBeVisible();
  expect(await page.evaluate(() => window.__xzvac!.activeTab())).toBe('hex');
  await expect(page.locator('#hx-file')).toHaveText('pixel.png');
  await expect.poll(() => page.locator('#hx-grid .hx-row').first().textContent()).toContain('89 50 4E 47');
  await page.click('.tab[data-tab="notepad"] .tab-main');
  await expect(page.locator('#tab-notepad')).toBeVisible();
  await expect(page.locator('#gh-delete')).toBeEnabled();

  await page.click('#gh-delete');
  await expect(page.locator('#nt-msg')).toContainText("Deleted 'pixel.png'");
  await expect(page.locator('#nt-files .tool-item', { hasText: 'pixel.png' })).toHaveCount(0);
});

test('saved builds and change version switch between v1.0.2 and v1.1.0', async ({ page }) => {
  test.setTimeout(150_000);
  await boot(page);
  const version = await runOut(page, 'version');
  expect(version).toContain('XZvac [Version 1.1.0]');
  expect(version).toContain('saved build v1.1.0');
  const builds = await runOut(page, 'builds');
  expect(builds).toContain('Saved builds (6):');
  expect(builds).toContain('v1.0.2');
  expect(builds).toContain('v1.0.6');
  expect(builds).toContain('v1.0.8');
  expect(builds).toContain('v1.0.15');
  expect(builds).toContain('v1.0.16');
  expect(builds).toContain('v1.1.0');
  expect(builds).toContain('Active build: v1.1.0');

  const bad = await runOut(page, 'change version v9.9.9');
  expect(bad).toContain('v9.9.9 is not a saved build');
  expect(bad).toContain('v1.0.2, v1.0.6, v1.0.8, v1.0.15, v1.0.16, v1.1.0');
  const wrong = await runOut(page, 'change something');
  expect(wrong).toContain("Unknown change setting 'something'");

  const changed = await runOut(page, 'change version v1.0.2');
  expect(changed).toContain('Version changed to v1.0.2 (saved build).');
  expect(await runOut(page, 'version')).toContain('XZvac [Version 1.0.2]');
  expect(await runOut(page, 'env')).toContain('XZVAC_VERSION=1.0.2');
  expect(await runOut(page, 'sysinfo')).toContain('1.0.2');
  expect(await runOut(page, 'bios --quick')).toContain('XZvac BIOS v1.0.2');
  const already = await runOut(page, 'change version 1.0.2');
  expect(already).toContain('Version is already v1.0.2');
  expect(await runOut(page, 'builds')).toContain('Active build: v1.0.2');
  expect(await runOut(page, 'builds')).toContain('Bundled code: v1.1.0 (showing saved build identity only)');

  // The choice survives a reload: boot banner and version report the saved build.
  await page.reload();
  await page.waitForFunction(() => window.__xzvac?.ready?.() === true, undefined, { timeout: 45_000 });
  await expect.poll(async () => bufferText(page), { timeout: 10_000 }).toContain('XZvac [Version 1.0.2]');
  expect(await runOut(page, 'version')).toContain('XZvac [Version 1.0.2]');

  const back = await runOut(page, 'change version v1.1.0');
  expect(back).toContain('Version changed to v1.1.0 (saved build).');
  expect(await runOut(page, 'version')).toContain('XZvac [Version 1.1.0]');
  const usage = await runOut(page, 'change');
  expect(usage).toContain('Active build: v1.1.0');
  expect(await runOut(page, 'change version v1.0.6')).toContain('Version changed to v1.0.6');
  expect(await runOut(page, 'change version v1.0.15')).toContain('Version changed to v1.0.15');
  expect(await runOut(page, 'change version v1.0.16')).toContain('Version changed to v1.0.16');
  expect(await runOut(page, 'change version v1.1.0')).toContain('Version changed to v1.1.0');
  expect(usage).toContain('Use: change version vx.x.x');
});
