import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { boot, importFiles, run, runOut } from './helpers';

function elf32WithCode(code: Uint8Array): Buffer {
  const codeOff = 0x80;
  const buf = Buffer.alloc(codeOff + code.length);
  buf.write('\x7fELF', 0, 'binary');
  buf[4] = 1; // ELF32
  buf[5] = 1; // little-endian
  buf[6] = 1;
  buf.writeUInt16LE(2, 16); // executable
  buf.writeUInt16LE(3, 18); // x86
  buf.writeUInt32LE(1, 20);
  buf.writeUInt32LE(0x08048000, 24); // entry
  buf.writeUInt32LE(52, 28); // phoff
  buf.writeUInt16LE(52, 40);
  buf.writeUInt16LE(32, 42);
  buf.writeUInt16LE(1, 44); // one program header
  buf.writeUInt16LE(40, 46);
  buf.writeUInt16LE(0, 48);
  buf.writeUInt16LE(0, 50);
  const ph = 52;
  buf.writeUInt32LE(1, ph); // PT_LOAD
  buf.writeUInt32LE(codeOff, ph + 4);
  buf.writeUInt32LE(0x08048000, ph + 8);
  buf.writeUInt32LE(0x08048000, ph + 12);
  buf.writeUInt32LE(code.length, ph + 16);
  buf.writeUInt32LE(code.length, ph + 20);
  buf.writeUInt32LE(5, ph + 24); // R+X
  buf.writeUInt32LE(0x1000, ph + 28);
  Buffer.from(code).copy(buf, codeOff);
  return buf;
}

function configSample(): Buffer {
  const b = Buffer.alloc(64);
  b[0] = 0xde;
  b[1] = 0xad;
  b[2] = 2; // version
  b.writeUInt16LE(0x1234, 3); // flags
  b.writeUInt32LE(0x1010, 5); // pointer with base 0x1000 -> 0x10
  b.writeUInt16LE(0x34, 9); // pair[0].id
  b[11] = 0xaa; // pair[0].tag
  b.writeUInt16LE(0x67, 12); // pair[1].id
  b[14] = 0xbb; // pair[1].tag
  b.writeUInt32LE(0x11223344, 15); // conditional extra
  b.write('OK', 19, 'ascii'); // 4-byte label
  b.write('https://example.test/ioc', 40, 'ascii'); // IOC for case-wide strings
  return b;
}

test('Info and Containers tabs inspect formats, list firmware and extract archive entries', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  const wasm = Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0]);
  const tar = readFileSync(resolve('tests/fixtures/hex/tar.bin'));
  const android = readFileSync(resolve('tests/fixtures/hex/android.bin'));
  await importFiles(page, [
    { name: 'wasm.bin', mimeType: 'application/octet-stream', buffer: wasm },
    { name: 'archive.tar', mimeType: 'application/x-tar', buffer: tar },
    { name: 'android.bin', mimeType: 'application/octet-stream', buffer: android },
  ]);
  await run(page, 'hex wasm.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="info"]');
  await expect(page.locator('#hx-info-status')).toContainText('WebAssembly module', { timeout: 20_000 });
  await expect(page.locator('#hx-info-body')).toContainText('Sections (1)');
  await expect(page.locator('#hx-info-body')).toContainText('type');
  const jsonWait = page.waitForEvent('download');
  await page.click('#hx-info-export');
  const jsonDl = await jsonWait;
  expect(jsonDl.suggestedFilename()).toBe('wasm.structure.json');
  const report = JSON.parse(readFileSync((await jsonDl.path())!, 'utf8'));
  expect(report.format).toBe('WASM');
  expect(report.summary.some((f: { name: string }) => f.name === 'Sections')).toBe(true);

  // Container tab: TAR listing and bounded extraction to a new VFS file.
  await page.click('.hx-tools-tab[data-ttab="containers"]');
  await page.locator('#hx-file-input').setInputFiles({ name: 'archive.tar', mimeType: 'application/x-tar', buffer: tar });
  await expect(page.locator('#hx-file')).toHaveText('archive.tar');
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="containers"]');
  await expect(page.locator('#hx-cont-status')).toContainText('TAR archive', { timeout: 20_000 });
  await expect(page.locator('#hx-cont-summary')).toContainText('TAR archive');
  const row = page.locator('#hx-cont-list-wrap tr.hx-cont-row', { hasText: 'hello.txt' });
  await expect(row).toBeVisible();
  await expect(row).toContainText('3');
  await row.locator('input[type="radio"]').check();
  await expect(page.locator('#hx-cont-name')).toHaveValue('hello.txt');
  await page.click('#hx-cont-extract');
  await expect(page.locator('#hx-cont-status')).toContainText('Extracted 3 bytes');
  await expect(page.locator('#hx-cont-status')).toContainText('/home/user/hello.txt');

  // Android boot image listing.
  await page.locator('#hx-file-input').setInputFiles({ name: 'android.bin', mimeType: 'application/octet-stream', buffer: android });
  await expect(page.locator('#hx-file')).toHaveText('android.bin');
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="containers"]');
  await expect(page.locator('#hx-cont-status')).toContainText('Android boot image', { timeout: 20_000 });
  const kernelRow = page.locator('#hx-cont-list-wrap tr.hx-cont-row', { hasText: 'kernel' });
  await expect(kernelRow).toBeVisible();
  await expect(kernelRow).toContainText('256');

  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'type hello.txt')).toContain('hi');
});

test('Templates v2, Custom signature v2 and the Case workspace recipe/report flow work together', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  await importFiles(page, [{ name: 'config.bin', mimeType: 'application/octet-stream', buffer: configSample() }]);
  await run(page, 'hex config.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await page.click('#hx-tools-btn');

  // Templates v2: nested repeated struct, enum, pointer base, conditional and string encoding.
  await page.click('.hx-tools-tab[data-ttab="templates"]');
  const template = {
    name: 'v2 config',
    endian: 'little',
    fields: [
      { name: 'magic', type: 'bytes', length: 2 },
      { name: 'version', type: 'u8', enum: { basic: 1, extended: 2 } },
      { name: 'flags', type: 'u16' },
      { name: 'ptr', type: 'pointer', length: 4, base: 4096 },
      { name: 'pair', type: 'struct', count: 2, fields: [{ name: 'id', type: 'u16' }, { name: 'tag', type: 'u8' }] },
      { name: 'extra', type: 'u32', when: { field: 'version', min: 2 } },
      { name: 'label', type: 'string', length: 4, encoding: 'ascii' },
    ],
  };
  await page.fill('#hx-tpl-json', JSON.stringify(template));
  await page.click('#hx-tpl-import');
  await expect(page.locator('#hx-tpl-status')).toContainText('Added template "v2 config"');
  await page.fill('#hx-tpl-offset', '0');
  await page.locator('#hx-tpl-list .hx-tpl-row', { hasText: 'v2 config' }).locator('button[data-act="apply"]').click();
  await expect(page.locator('#hx-tpl-status')).toContainText('Applied "v2 config"');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'version' })).toContainText('[extended]');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'pair[0].id' })).toContainText('0x0034');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'pair[1].tag' })).toContainText('0xBB');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'ptr' })).toContainText('0x00001010');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'ptr' })).toContainText('-> 0x10');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'extra' })).toContainText('0x11223344');
  await expect(page.locator('#hx-tpl-out tr', { hasText: 'label' })).toContainText('OK');

  // Custom signature v2 saved from Analyze and consumed by the scan command.
  await page.click('.hx-tools-tab[data-ttab="analyze"]');
  await expect(page.locator('#hx-analyze-root .hx-an')).toBeVisible({ timeout: 20_000 });
  const custom = {
    format: 'xzvac-hex-signatures',
    version: 2,
    signatures: [
      {
        name: 'V2 config',
        magic: 'DE AD ?? ??',
        confidence: 'high',
        values: [{ offset: 2, size: 1, value: 2 }],
        strings: [{ offset: 19, text: 'OK', encoding: 'ascii' }],
      },
    ],
  };
  await page.fill('#hx-an-sig-json', JSON.stringify(custom));
  await page.click('#hx-an-sig-save');
  await expect(page.locator('#hx-an-sig-status')).toContainText('Saved 1 custom signature');

  // Case workspace: add file with annotations/findings, recipe, save, report and reload.
  await page.click('.hx-tools-tab[data-ttab="case"]');
  await expect(page.locator('#hx-case-root .hx-case')).toBeVisible({ timeout: 20_000 });
  await page.fill('#hx-case-name', 'Audit');
  await page.fill('#hx-case-notes', 'Triage notes for config.bin');
  await page.click('#hx-case-add');
  await expect(page.locator('#hx-case-status')).toContainText('Added config.bin to case', { timeout: 20_000 });
  await expect(page.locator('#hx-case-files')).toContainText('config.bin');
  await page.fill('#hx-case-file-notes', 'Primary sample under review');
  await page.click('#hx-case-file-notes-save');
  await expect(page.locator('#hx-case-status')).toContainText('Saved notes for config.bin');
  await page.fill('#hx-case-recipe', JSON.stringify([{ op: 'hash' }, { op: 'info' }, { op: 'scan' }]));
  await page.click('#hx-case-recipe-run');
  await expect(page.locator('#hx-case-recipe-status')).toContainText('Recipe finished (3 steps)', { timeout: 30_000 });
  await expect(page.locator('#hx-case-recipe-out')).toContainText('SHA-256');
  await expect(page.locator('#hx-case-files')).toContainText('evidence 3');

  // Case-wide analysis scans every case file, dedupes findings and maps IOCs.
  await page.click('#hx-case-analyze-all');
  await expect(page.locator('#hx-case-status')).toContainText('Case-wide analysis finished', { timeout: 30_000 });
  await expect(page.locator('#hx-case-iocs')).toContainText('https://example.test/ioc');
  await expect(page.locator('#hx-case-files')).toContainText('findings');

  await page.click('#hx-case-save');
  await expect(page.locator('#hx-case-status')).toContainText('Saved case Audit.hexcase.json to /home/user.');
  await expect(page.locator('#hx-case-load option', { hasText: 'Audit.hexcase.json' })).not.toHaveCount(0);

  const htmlWait = page.waitForEvent('download');
  await page.click('#hx-case-export-html');
  const htmlDl = await htmlWait;
  expect(htmlDl.suggestedFilename()).toBe('Audit.report.html');
  const html = readFileSync((await htmlDl.path())!, 'utf8');
  expect(html).toContain('<!doctype html>');
  expect(html).toContain('config.bin');
  expect(html).toContain('Primary sample under review');
  expect(html).toContain('https://example.test/ioc');
  expect(html).toContain('Indicators of compromise');
  expect(html).not.toContain('<script');

  await page.fill('#hx-case-name', 'Temporary');
  await page.click('#hx-case-new');
  await expect(page.locator('#hx-case-status')).toContainText('Started a new case');
  await expect(page.locator('#hx-case-files')).toContainText('No files in this case yet');
  const opt = page.locator('#hx-case-load option', { hasText: 'Audit.hexcase.json' });
  const path = await opt.getAttribute('value');
  await page.selectOption('#hx-case-load', path!);
  await page.click('#hx-case-load-btn');
  await expect(page.locator('#hx-case-status')).toContainText("Loaded case 'Audit' (1 file)");
  await expect(page.locator('#hx-case-files')).toContainText('config.bin');
  await expect(page.locator('#hx-case-name')).toHaveValue('Audit');

  await page.click('#tab-btn-cmd');
  const scan = await runOut(page, 'scan config.bin');
  expect(scan).toContain('V2 config');
});

test('Disasm analysis panel, annotations export and selectable-range instruction diff', async ({ page }) => {
  test.setTimeout(240_000);
  await boot(page);
  const codeA = Uint8Array.from([
    0x55, 0x89, 0xe5,
    0xe8, 0x08, 0x00, 0x00, 0x00, // call 0x08048010
    0x85, 0xc0,                   // test eax, eax
    0x74, 0x02,                   // je +2 -> 0x0804800e
    0x31, 0xc0,                   // xor eax, eax
    0x5d, 0xc3,                   // pop rbp; ret
    0xb8, 0x2a, 0x00, 0x00, 0x00, 0xc3, // helper at 0x08048010: mov eax, 0x2a; ret
  ]);
  const codeB = codeA.slice();
  codeB[17] = 0x63; // mov eax, 0x63 vs 0x2a
  await importFiles(page, [
    { name: 'dis-a.bin', mimeType: 'application/octet-stream', buffer: elf32WithCode(codeA) },
    { name: 'dis-b.bin', mimeType: 'application/octet-stream', buffer: elf32WithCode(codeB) },
  ]);
  await run(page, 'hex dis-a.bin');
  await expect(page.locator('#tab-hex')).toBeVisible();
  await page.fill('#hx-goto', '0x80');
  await page.press('#hx-goto', 'Enter');
  await page.click('#hx-tools-btn');
  await page.click('.hx-tools-tab[data-ttab="disasm"]');
  const rows = page.locator('#hx-dis-rows tr.hx-dis-row');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#hx-dis-arch')).toHaveValue('x86');
  await expect(rows.first()).toContainText('0x08048000');

  await page.click('#hx-dis-analyze');
  await expect(page.locator('#hx-dis-status')).toContainText('2 function(s)', { timeout: 30_000 });
  await expect(page.locator('#hx-dis-side')).toBeVisible();
  await expect(page.locator('#hx-dis-funcs .hx-dis-func')).toHaveCount(2);
  await expect(page.locator('#hx-dis-funcs')).toContainText('0x08048010');
  await expect(page.locator('#hx-dis-cfg')).toContainText('CFG:');
  await expect(page.locator('#hx-dis-cfg')).toContainText('call');
  await expect(page.locator('#hx-dis-cfg .hx-dis-gnode').first()).toBeVisible();
  await expect(page.locator('#hx-dis-cfg .hx-dis-gedge').first()).toBeAttached();
  await expect(page.locator('#hx-dis-pseudo')).toContainText('Pseudocode / IR');
  await expect(page.locator('#hx-dis-pseudo')).toContainText('return;');

  // Recursive disassembly follows call/branch targets and refills the listing.
  await page.click('#hx-dis-recursive');
  await expect(page.locator('#hx-dis-status')).toContainText('Recursive disassembly from', { timeout: 30_000 });
  await expect(page.locator('#hx-dis-side')).toBeVisible();
  await expect(page.locator('#hx-dis-funcs .hx-dis-func').first()).toBeVisible();

  // Select the called function and check its call-graph/xref line, then rename it.
  const helper = page.locator('#hx-dis-funcs .hx-dis-func', { hasText: '0x08048010' });
  await helper.click();
  await expect(page.locator('#hx-dis-xrefs')).toContainText('call');
  await expect(page.locator('#hx-dis-xrefs')).toContainText('0x08048010');
  await page.fill('#hx-dis-ann-label', 'helper');
  await page.click('#hx-dis-ann-set');
  await expect(page.locator('#hx-dis-status')).toContainText('Label set at 0x08048010: helper');
  await expect(page.locator('#hx-dis-funcs')).toContainText('helper');

  const pyWait = page.waitForEvent('download');
  await page.click('#hx-dis-export-ida');
  const pyDl = await pyWait;
  expect(pyDl.suggestedFilename()).toBe('dis-a.ida.py');
  const py = readFileSync((await pyDl.path())!, 'utf8');
  expect(py).toContain('idc.set_name(0x8048010, "helper", idc.SN_CHECK)');

  // Binary diff with explicit instruction ranges (manual offsets in both ELF files).
  await page.click('.hx-tools-tab[data-ttab="diff"]');
  await expect(page.locator('#hx-diff-a-label')).toContainText('dis-a.bin');
  await expect(page.locator('#hx-diff-file option', { hasText: 'dis-b.bin' })).not.toHaveCount(0, { timeout: 15_000 });
  const bPath = await page.locator('#hx-diff-file option', { hasText: 'dis-b.bin' }).getAttribute('value');
  await page.selectOption('#hx-diff-file', bPath!);
  await expect(page.locator('#hx-diff-b-label')).toContainText('dis-b.bin');
  await page.click('#hx-diff-run');
  await expect(page.locator('#hx-diff-stats')).toContainText('Aligned diff', { timeout: 30_000 });

  await page.fill('#hx-diff-instr-aoff', 'zz');
  await page.click('#hx-diff-instr-run');
  await expect(page.locator('#hx-diff-instr-status')).toContainText('Offsets must be decimal');
  await page.fill('#hx-diff-instr-aoff', '0x80');
  await page.fill('#hx-diff-instr-boff', '0x80');
  await page.fill('#hx-diff-instr-len', '24');
  await page.click('#hx-diff-instr-run');
  await expect(page.locator('#hx-diff-instr-status')).toContainText('x86 instruction diff', { timeout: 30_000 });
  await expect(page.locator('#hx-diff-instr-status')).toContainText('changed');
  await expect(page.locator('#hx-diff-instr-list tr.hx-diff-instr-row').first()).toBeVisible();
  await expect(page.locator('#hx-diff-instr-list tr.hx-diff-instr-row:not(.hx-diff-instr-same)').first()).toBeVisible();

  // Binary patch export and apply (verifies old bytes and saves as a new VFS file).
  const patchWait = page.waitForEvent('download');
  await page.click('#hx-diff-export-patch');
  const patchDl = await patchWait;
  expect(patchDl.suggestedFilename()).toBe('dis-a.bin.to.dis-b.bin.hexpatch.json');
  const patchText = readFileSync((await patchDl.path())!, 'utf8');
  const patch = JSON.parse(patchText);
  expect(patch.format).toBe('xzvac-hex-patch');
  expect(patch.version).toBe(1);
  expect(patch.fileSize).toBe(0x80 + 22);
  expect(patch.hunks.length).toBeGreaterThanOrEqual(1);
  await page.locator('#hx-diff-patch-file').setInputFiles({ name: 'dis.patch.json', mimeType: 'application/json', buffer: Buffer.from(patchText) });
  await expect(page.locator('#hx-diff-status')).toContainText('Applied', { timeout: 20_000 });
  await expect(page.locator('#hx-diff-status')).toContainText('/home/user/dis-a.patched');
  await page.click('#tab-btn-cmd');
  expect(await runOut(page, 'dir dis-a.patched')).toContain('dis-a.patched');
});
