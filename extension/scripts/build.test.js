import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('extension menu actions are exported by the bundled entry', async () => {
  const manifest = JSON.parse(await readFile(new URL('../extension.json', import.meta.url), 'utf8'));
  const bundle = await readFile(new URL('../dist/index.js', import.meta.url), 'utf8');
  const exports = bundle.match(/__export\(index_exports,\s*\{([\s\S]*?)\}\);/)?.[1] ?? '';
  const registeredFunctions = Object.values(manifest.headerMenus ?? {})
    .flat()
    .flatMap(menu => menu.menuItems ?? [])
    .map(item => item.registerFn)
    .filter(Boolean);

  assert.equal(manifest.activationEvents?.onStartupFinished, true);
  assert.ok(registeredFunctions.length > 0, 'At least one menu action should be registered.');
  for (const name of registeredFunctions) {
    assert.match(exports, new RegExp(`\\b${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\s*:`));
  }
});
