import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

const DEV_PACKAGE_SUFFIX = /-dev\.[0-9]{12}\.eext$/;

export async function cleanupStaleDevelopmentPackages(distDir, extensionName, currentFileName) {
  const entries = await readdir(distDir, { withFileTypes: true }).catch(error => {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return [];
    throw error;
  });
  const prefix = extensionName + '_v';
  let removedCount = 0;
  let freedBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile() || entry.name === currentFileName || !entry.name.startsWith(prefix) ||
        !DEV_PACKAGE_SUFFIX.test(entry.name.slice(prefix.length))) continue;
    const packagePath = path.resolve(distDir, entry.name);
    if (path.dirname(packagePath) !== path.resolve(distDir)) continue;
    let info;
    try {
      info = await lstat(packagePath);
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') continue;
      throw error;
    }
    if (!info.isFile()) continue;
    await unlink(packagePath);
    removedCount += 1;
    freedBytes += info.size;
  }

  return { removedCount, freedBytes };
}
