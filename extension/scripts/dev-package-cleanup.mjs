import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

const DEV_PACKAGE_SUFFIX = /-dev\.[0-9]{12}\.eext$/;

async function removePackage(distDir, extensionName, fileName) {
  const prefix = extensionName + '_v';
  if (typeof fileName !== 'string' || !fileName.startsWith(prefix) ||
      !DEV_PACKAGE_SUFFIX.test(fileName.slice(prefix.length))) return 0;
  const packagePath = path.resolve(distDir, fileName);
  if (path.dirname(packagePath) !== path.resolve(distDir)) return 0;
  let info;
  try {
    info = await lstat(packagePath);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return 0;
    throw error;
  }
  if (!info.isFile()) return 0;
  await unlink(packagePath);
  return info.size;
}

export async function removeDevelopmentPackage(distDir, extensionName, fileName) {
  const freedBytes = await removePackage(distDir, extensionName, fileName);
  return { removedCount: freedBytes > 0 ? 1 : 0, freedBytes };
}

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
    const freed = await removePackage(distDir, extensionName, entry.name);
    if (freed <= 0) continue;
    removedCount += 1;
    freedBytes += freed;
  }

  return { removedCount, freedBytes };
}
