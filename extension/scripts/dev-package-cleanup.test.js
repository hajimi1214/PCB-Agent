import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupStaleDevelopmentPackages } from './dev-package-cleanup.mjs';

test('cleanup removes only stale generated extension dev packages', async () => {
  const distDir = await mkdtemp(path.join(os.tmpdir(), 'pcb-agent-dev-cleanup-'));
  const stalePackage = 'pcb-agent_v0.1.75-dev.202612300930.eext';
  const currentPackage = 'pcb-agent_v0.1.75-dev.202612301000.eext';
  const stablePackage = 'pcb-agent_v0.1.75.eext';
  const otherExtensionPackage = 'other_v0.1.75-dev.202612300930.eext';
  const directoryNamedLikePackage = 'pcb-agent_v0.1.75-dev.202612301030.eext';
  try {
    await writeFile(path.join(distDir, stalePackage), 'stale');
    await writeFile(path.join(distDir, currentPackage), 'current');
    await writeFile(path.join(distDir, stablePackage), 'stable');
    await writeFile(path.join(distDir, otherExtensionPackage), 'other');
    await mkdir(path.join(distDir, directoryNamedLikePackage));

    const result = await cleanupStaleDevelopmentPackages(distDir, 'pcb-agent', currentPackage);

    assert.deepEqual(result, { removedCount: 1, freedBytes: 5 });
    assert.deepEqual((await readdir(distDir)).sort(), [
      currentPackage, directoryNamedLikePackage, otherExtensionPackage, stablePackage,
    ].sort());
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
});

test('cleanup treats a missing distribution directory as empty', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'pcb-agent-dev-cleanup-missing-'));
  try {
    const missingDistDir = path.join(parent, 'dist');
    assert.deepEqual(await cleanupStaleDevelopmentPackages(
      missingDistDir, 'pcb-agent', 'pcb-agent_v0.1.75-dev.202612301000.eext'),
    { removedCount: 0, freedBytes: 0 });
    assert.deepEqual(await readdir(parent), []);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
