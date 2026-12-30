import { expect, test } from '@playwright/test';
import { boot, run } from './helpers';

test('IDE v1.0.15: inline diagnostics, review filters/bulk actions, pre-commit scan and PR merge gate', async ({ page }) => {
  test.setTimeout(300_000);
  await boot(page);
  await run(page, 'launch newtab ide');
  await page.click('#gh-new-repo');
  await page.fill('#gh-dlg-name', 'v15');
  await page.check('#gh-dlg-readme');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-repo-name')).toHaveText('v15');

  // Inline diagnostics scan the buffer while typing/saving.
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('app.ts');
  await page.locator('#nt-text').click();
  await page.keyboard.type(
    "export function add(a: number, b: number) {\n  return a + b;\n}\nimport { missing } from './missing-module';\nfetch('/api/data');\n",
    { delay: 1 },
  );
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved app.ts');
  await expect(page.locator('#nt-diagnostics')).toBeVisible();
  await expect(page.locator('#nt-diag-text')).toContainText('broken-import');
  await expect(page.locator('#nt-gutter .nt-ln-error')).toHaveCount(1);
  await page.click('#nt-diag-next');
  await expect(page.locator('#nt-diag-text')).toContainText('floating-promise');
  await page.click('#nt-diag-prev');
  await expect(page.locator('#nt-diag-text')).toContainText('broken-import');
  // Gutter marker click selects the finding on that line.
  await page.locator('#nt-gutter .nt-ln-warn').click();
  await expect(page.locator('#nt-diag-text')).toContainText('floating-promise');

  // Review tab: insights, filters, select-all and bulk suppress/unsuppress.
  await page.click('#nt-diag-review');
  await expect(page.locator('#gh-review-summary')).toContainText('Working tree');
  await expect(page.locator('#gh-review-summary')).toContainText('Change insights:');
  await expect(page.locator('#gh-review-summary')).toContainText('API changes');
  await expect(page.locator('#gh-review-list .gh-review-card')).toHaveCount(2);
  await expect(page.locator('#gh-review-summary')).toContainText('History (');

  await page.selectOption('#gh-review-sev', 'error');
  await expect(page.locator('#gh-review-list .gh-review-card')).toHaveCount(1);
  await expect(page.locator('#gh-review-list .gh-review-card')).toContainText('broken-import');
  await page.selectOption('#gh-review-sev', 'all');
  await page.fill('#gh-review-filter', 'floating');
  await expect(page.locator('#gh-review-list .gh-review-card')).toHaveCount(1);
  await expect(page.locator('#gh-review-list .gh-review-card')).toContainText('floating-promise');
  await page.fill('#gh-review-filter', '');
  await expect(page.locator('#gh-review-list .gh-review-card')).toHaveCount(2);

  await page.click('#gh-review-select-all');
  await expect(page.locator('#gh-review-bulk')).toContainText('2 selected');
  await page.click('#gh-review-bulk-suppress');
  await page.waitForSelector('#gh-modal:not([hidden])');
  await page.fill('#gh-dlg-reason', 'Bulk test reason');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-modal')).toBeHidden();
  await expect(page.locator('#gh-review-summary')).toContainText('2 suppressed');
  await expect(page.locator('#gh-review-list .gh-review-card')).toHaveCount(0);
  await page.check('#gh-review-show-suppressed');
  await expect(page.locator('#gh-review-list .gh-review-card')).toHaveCount(2);
  await page.locator('#gh-review-list .gh-review-card button', { hasText: 'Unsuppress' }).first().click();
  await expect(page.locator('#gh-review-summary')).toContainText('1 suppressed');
  await page.locator('#gh-review-list .gh-review-card button', { hasText: 'Unsuppress' }).first().click();
  await expect(page.locator('#gh-review-summary')).toContainText('0 suppressed');
  await page.uncheck('#gh-review-show-suppressed');

  // Pre-commit review blocks a commit with a new error unless confirmed.
  await page.click('.gh-nav-btn[data-gh-tab="code"]');
  await page.fill('#gh-commit-msg', 'Add app');
  let preCommitMessage = '';
  page.once('dialog', (d) => {
    preCommitMessage = d.message();
    void d.dismiss();
  });
  await page.click('#gh-commit-btn');
  await expect.poll(() => preCommitMessage).toContain('Pre-commit review found');
  expect(preCommitMessage).toContain('broken-import');
  await expect(page.locator('#nt-msg')).toContainText('Commit cancelled');
  await expect(page.locator('.gh-nav-btn[data-gh-tab="commits"] .gh-pill')).toHaveText('1');

  // Fix the file, inline diagnostics clear, then commit normally.
  await page.locator('#nt-text').fill('export function add(a: number, b: number) {\n  return a + b;\n}\n');
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved app.ts');
  await expect(page.locator('#nt-diagnostics')).toBeHidden();
  await page.fill('#gh-commit-msg', 'Add clean app');
  await page.click('#gh-commit-btn');
  await expect(page.locator('#nt-msg')).toContainText('Committed');
  await expect(page.locator('.gh-nav-btn[data-gh-tab="commits"] .gh-pill')).toHaveText('2');

  // PR merge gate: a branch that introduces an error is blocked from merging.
  await page.click('#gh-new-branch');
  await page.fill('#gh-dlg-name', 'feature/risky');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-branch')).toHaveValue('feature/risky');
  await page.click('#nt-new');
  await page.locator('#nt-name').fill('danger.ts');
  await page.locator('#nt-text').click();
  await page.keyboard.type('export const value = eval("2 + 2");\n', { delay: 1 });
  await page.click('#nt-save');
  await expect(page.locator('#nt-msg')).toContainText('Saved danger.ts');
  await page.fill('#gh-commit-msg', 'Add unsafe eval');
  page.once('dialog', (d) => void d.accept());
  await page.click('#gh-commit-btn');
  await expect(page.locator('#nt-msg')).toContainText('Committed');

  await page.click('.gh-nav-btn[data-gh-tab="prs"]');
  await page.click('#gh-new-pr');
  await page.fill('#gh-dlg-title', 'Risky change');
  await page.fill('#gh-dlg-body', 'Adds eval code');
  await page.click('#gh-modal-ok');
  await expect(page.locator('#gh-pr-detail')).toContainText('#1 Risky change');
  const gate = page.locator('#gh-pr-detail .gh-merge-gate');
  await expect(gate).toBeVisible();
  await expect(gate).toContainText('Merge gate: blocked');
  await expect(gate).toContainText('eval');
  await expect(page.locator('#gh-pr-merge')).toBeDisabled();
  await expect(page.locator('#gh-pr-detail .gh-review-brief')).toContainText('1 new');
});
