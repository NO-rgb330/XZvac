import { expect, test } from '@playwright/test';
import { boot, run } from './helpers';

test('IDE Review scans issues, suppresses findings, links an issue to a fix commit and verifies the fix', async ({ page }) => {
  test.setTimeout(300_000);
  page.on('dialog', (d) => void d.accept());
  await boot(page);
  await run(page, 'launch newtab ide');
  await page.click('#gh-new-repo');
  await page.fill('#gh-dlg-name', 'review-app');
  await page.check('#gh-dlg-readme');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-repo-name')).toHaveText('review-app');

  // Add a file with a debug-leftover finding and commit it as the baseline.
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('app.ts');
  await page.locator('#nt-text').click();
  await page.keyboard.type('console.log("debug");\n', { delay: 1 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved app.ts');
  await page.fill('#gh-commit-msg', 'Add app.ts');
  await page.click('#gh-commit-btn');
  await expect(page.locator('#nt-msg')).toContainText('Committed');

  // Scan in Review: the debug finding is reported in the working tree baseline diff.
  await page.click('.gh-nav-btn[data-gh-tab="review"]');
  await expect(page.locator('#gh-review-summary')).toContainText('Working tree');
  await expect(page.locator('#gh-review-summary')).toContainText('new');
  const debugCard = page.locator('#gh-review-list .gh-review-card', { hasText: 'Leftover debug output' });
  await expect(debugCard).toBeVisible();
  await expect(debugCard).toContainText('app.ts');
  await expect(debugCard.locator('.gh-review-evidence')).toContainText('console.log');
  await expect(page.locator('#gh-review-count')).toHaveText('1');

  // Create an issue from the finding (stores its fingerprint as origin).
  await debugCard.locator('button', { hasText: 'Create issue' }).click();
  await page.waitForSelector('#gh-modal:not([hidden])');
  await expect(page.locator('#gh-dlg-title')).toHaveValue(/debug-leftover/);
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#gh-status')).toContainText('Opened issue #1');

  // Add a TODO file, suppress the finding, verify hidden/suppressed/unsuppressed states.
  await page.click('.gh-nav-btn[data-gh-tab="code"]');
  await page.click('#gh-new-folder');
  await page.fill('#gh-dlg-name', 'tmp');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await page.click('#gh-tree-path');
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('noisy.ts');
  await page.locator('#nt-text').click();
  await page.keyboard.type('// TODO: later\n', { delay: 1 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved noisy.ts');

  await page.click('.gh-nav-btn[data-gh-tab="review"]');
  const todoCard = page.locator('#gh-review-list .gh-review-card', { hasText: 'TODO/FIXME marker' });
  await expect(todoCard).toBeVisible();
  await todoCard.locator('button', { hasText: 'Suppress' }).click();
  await page.waitForSelector('#gh-modal:not([hidden])');
  await page.fill('#gh-dlg-reason', 'Temporary note');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#gh-review-summary')).toContainText('1 suppressed');
  await expect(page.locator('#gh-review-list .gh-review-card', { hasText: 'TODO/FIXME marker' })).toHaveCount(0);
  await page.check('#gh-review-show-suppressed');
  const suppressedCard = page.locator('#gh-review-list .gh-review-card', { hasText: 'TODO/FIXME marker' });
  await expect(suppressedCard).toBeVisible();
  await expect(suppressedCard).toContainText('suppressed');
  await suppressedCard.locator('button', { hasText: 'Unsuppress' }).click();
  await expect(page.locator('#gh-review-summary')).toContainText('0 suppressed');
  await expect(page.locator('#gh-review-list .gh-review-card', { hasText: 'TODO/FIXME marker' }).locator('button', { hasText: 'Suppress' })).toBeVisible();

  // Fix app.ts, delete noisy.ts, add a regression test, and commit with a fix link.
  await page.click('.gh-nav-btn[data-gh-tab="code"]');
  await page.locator('#nt-files .tool-item[title="noisy.ts"]').click();
  await page.click('#gh-delete');
  await expect(page.locator('#nt-msg')).toContainText("Deleted 'noisy.ts'");
  await page.locator('#nt-files .tool-item[title="app.ts"]').click();
  await page.locator('#nt-text').fill('export const answer = 42;\n');
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved app.ts');
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('app.test.ts');
  await page.locator('#nt-text').click();
  await page.keyboard.type('export const ok = true;\n', { delay: 1 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved app.test.ts');
  await page.fill('#gh-commit-msg', 'Fix debug output (#1)');
  await page.click('#gh-commit-btn');
  await expect(page.locator('#nt-msg')).toContainText('Committed');

  // Run the local Checks workflow so the fix has check evidence too.
  await page.click('.gh-nav-btn[data-gh-tab="actions"]');
  await page.click('#gh-run-checks');
  await expect(page.locator('#gh-run-list')).toContainText('Checks #1');
  await expect(page.locator('#gh-run-detail')).toContainText('success');

  // Close issue #1: evidence is verified (origin finding gone, test changed, checks passed).
  await page.click('.gh-nav-btn[data-gh-tab="issues"]');
  await expect(page.locator('#gh-issue-list .gh-item')).toHaveCount(1);
  await page.locator('#gh-issue-list .gh-item').first().click();
  await page.click('#gh-issue-toggle');
  await expect(page.locator('#gh-issue-detail')).toContainText('Closed');
  const evidence = page.locator('#gh-issue-detail .gh-evidence');
  await expect(evidence).toBeVisible();
  await expect(evidence).toContainText('verified');
  await expect(evidence).toContainText('Verified fix');
  await expect(evidence).toContainText('tests changed');
  await expect(evidence).toContainText('Checks passed');
  await expect(evidence).toContainText('commits:');

  // Commit detail shows the review brief and linked issue fix evidence.
  await page.click('.gh-nav-btn[data-gh-tab="commits"]');
  await page.locator('#gh-commit-list .gh-item', { hasText: 'Fix debug output (#1)' }).click();
  const brief = page.locator('#gh-commit-detail .gh-review-brief');
  await expect(brief).toBeVisible();
  await expect(brief).toContainText('Review: Commit');
  await expect(brief).toContainText('1 fixed');
  await expect(brief).toContainText('#1');
  await expect(brief).toContainText('verified');
  await expect(brief).toContainText('Fix evidence');

  // Scan scopes: file scan and branch/latest commit work from the same review panel.
  await page.click('.gh-nav-btn[data-gh-tab="code"]');
  await page.locator('#nt-files .tool-item[title="app.ts"]').click();
  await page.click('.gh-nav-btn[data-gh-tab="review"]');
  await page.selectOption('#gh-review-scope', 'file');
  await expect(page.locator('#gh-review-summary')).toContainText('File app.ts');
  await page.selectOption('#gh-review-scope', 'commit');
  await expect(page.locator('#gh-review-summary')).toContainText('Commit');
  await page.selectOption('#gh-review-scope', 'range');
  await expect(page.locator('#gh-review-from')).toBeVisible();
  await expect(page.locator('#gh-review-to')).toBeVisible();
  await expect(page.locator('#gh-review-summary')).toContainText('Range');
  await page.selectOption('#gh-review-scope', 'working');
  await expect(page.locator('#gh-review-summary')).toContainText('Working tree');
});
