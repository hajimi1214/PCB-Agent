import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import WebSocket, { WebSocketServer } from 'ws';
import { cleanupStaleDevelopmentPackages, removeDevelopmentPackage } from './dev-package-cleanup.mjs';

const root = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(await readFile(path.join(root, 'extension.json'), 'utf8'));
const devVersion = `${manifest.version}-dev.${new Date().toISOString()
  .replace(/[-:TZ.]/g, '').slice(0, 12)}`;
const fileName = `${manifest.name}_v${devVersion}.eext`;
const packagePath = path.join(root, 'build', 'dist', fileName);
const port = 59394;
const server = new WebSocketServer({ host: '127.0.0.1', port });
let latestPackage = null;
let fileWatcher;
let rebuildTimer;
let rebuilding = false;
let rebuildRequested = false;

function updateMessage() {
  return JSON.stringify({
    type: 'file',
    topic: 'Dev Mode Extension Package Update',
    content: latestPackage.toString('base64'),
    fileName,
    fileMimeType: 'application/octet-stream',
  });
}

function sendLatest(client) {
  if (latestPackage && client.readyState === WebSocket.OPEN) {
    client.send(updateMessage());
  }
}

function broadcastLatest() {
  const message = updateMessage();
  let clientCount = 0;
  for (const client of server.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
      clientCount += 1;
    }
  }
  console.log(`[dev] Updated ${clientCount} connected EDA development client(s): ${fileName}`);
  if (clientCount === 0) {
    console.log('[dev] No EDA debug client connected; open the editor with cll=debug. A cll=warn session will not subscribe to hot reload.');
  }
}

function runBuild() {
  return new Promise((resolve, reject) => {
    const npmExecPath = process.env.npm_execpath;
    const env = { ...process.env, PCB_AGENT_BUILD_VERSION: devVersion };
    const child = npmExecPath
      ? spawn(process.execPath, [npmExecPath, 'run', 'build'], { cwd: root, stdio: 'inherit', env })
      : spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
        cwd: root,
        stdio: 'inherit',
        shell: process.platform === 'win32',
        env,
      });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Build exited with ${signal ?? `code ${code ?? 'unknown'}`}.`));
      }
    });
  });
}

async function rebuildAndPush() {
  await runBuild();
  latestPackage = await readFile(packagePath);
  broadcastLatest();
}

async function processChanges() {
  if (rebuilding) {
    rebuildRequested = true;
    return;
  }
  rebuilding = true;
  do {
    rebuildRequested = false;
    try {
      await rebuildAndPush();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown build error';
      console.error(`[dev] Update skipped; the previous package remains active. ${reason}`);
    }
  } while (rebuildRequested);
  rebuilding = false;
}

function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    void processChanges();
  }, 300);
}

function isWatchedFile(fileNameValue) {
  const relativePath = fileNameValue.toString().replaceAll('\\', '/');
  return relativePath === 'extension.json' ||
    relativePath.startsWith('src/') ||
    relativePath.startsWith('iframe/') ||
    relativePath === 'scripts/build.mjs' ||
    relativePath === 'scripts/build-panel.mjs';
}

server.on('connection', client => {
  console.log(`[dev] EDA debug client connected (${server.clients.size} active).`);
  client.on('close', () => {
    console.log(`[dev] EDA debug client disconnected (${server.clients.size} active).`);
  });
  client.on('error', () => console.error('[dev] EDA development connection error.'));
  sendLatest(client);
});

const serverReady = new Promise((resolve, reject) => {
  server.once('listening', resolve);
  server.once('error', reject);
});

try {
  await serverReady;
} catch (error) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  console.error(code === 'EADDRINUSE'
    ? `[dev] Port ${port} is already in use; stop the other development session first.`
    : '[dev] Could not start the local development channel.');
  process.exit(1);
}

server.on('error', () => console.error('[dev] Local development channel error.'));
console.log(`[dev] Listening on ws://127.0.0.1:${port}`);
try {
  const cleanup = await cleanupStaleDevelopmentPackages(path.dirname(packagePath), manifest.name, fileName);
  if (cleanup.removedCount > 0) {
    console.log('[dev] Removed ' + cleanup.removedCount + ' stale development package(s) (' + cleanup.freedBytes + ' bytes).');
  }
} catch {
  console.error('[dev] Could not clean stale development packages; continuing without deleting other files.');
}
await processChanges();

fileWatcher = watch(root, { recursive: true }, (_eventType, fileNameValue) => {
  if (fileNameValue && isWatchedFile(fileNameValue)) {
    scheduleRebuild();
  }
});
fileWatcher.on('error', () => console.error('[dev] Source file watcher error.'));
console.log('[dev] Watching extension source; Ctrl+C stops development updates.');

async function stop() {
  clearTimeout(rebuildTimer);
  fileWatcher?.close();
  for (const client of server.clients) {
    client.close(1001, 'Development server stopped');
  }
  await new Promise(resolve => server.close(resolve));
  try {
    const cleanup = await removeDevelopmentPackage(path.dirname(packagePath), manifest.name, fileName);
    if (cleanup.removedCount > 0) {
      console.log('[dev] Removed the current development package (' + cleanup.freedBytes + ' bytes).');
    }
  } catch {
    console.error('[dev] Could not remove the current development package.');
  }
}

process.once('SIGINT', () => {
  void stop();
});
process.once('SIGTERM', () => {
  void stop();
});
