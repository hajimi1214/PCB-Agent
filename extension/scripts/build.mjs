import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import esbuild from 'esbuild';
import JSZip from 'jszip';
import { buildPanelHtml } from './build-panel.mjs';

const root = path.resolve(import.meta.dirname, '..');
const manifestPath = path.join(root, 'extension.json');
const bundlePath = path.join(root, 'dist', 'index.js');
const outputDir = path.join(root, 'build', 'dist');
// ZIP stores an entry timestamp; pin it so identical inputs and tool versions
// produce the same package bytes instead of hashing differently on every run.
const packageTimestamp = new Date('1980-01-01T00:00:00.000Z');

async function main() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const buildVersion = process.env.PCB_AGENT_BUILD_VERSION;
  if (buildVersion !== undefined) {
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(buildVersion)) {
      throw new Error('PCB_AGENT_BUILD_VERSION must be a semver-like extension version.');
    }
    manifest.version = buildVersion;
  }
  if (!/^[a-z0-9]{32}$/.test(manifest.uuid)) {
    throw new Error('extension.json must contain a stable 32-character lowercase extension UUID.');
  }
  if (Object.hasOwn(manifest, 'license')) {
    throw new Error('Do not infer the PCB-Agent project license in extension.json.');
  }
  if (manifest.activationEvents?.onStartupFinished !== true) {
    throw new Error('extension.json must activate its entry onStartupFinished so menu actions can register.');
  }

  await mkdir(path.join(root, 'dist'), { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'index.ts')],
    outfile: bundlePath,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'edaEsbuildExportName',
    target: 'es2020',
    sourcemap: false,
    treeShaking: true,
    logLevel: 'info',
  });

  const entryBundle = await readFile(bundlePath, 'utf8');
  const entryExports = entryBundle.match(/__export\(index_exports,\s*\{([\s\S]*?)\}\);/)?.[1] ?? '';
  const externalApiNamespace = `pcbAgent_${manifest.uuid}`;
  if (!entryBundle.includes('sys_ExternalApi.register') || !entryBundle.includes(externalApiNamespace) ||
      !entryBundle.includes('openDashboard')) {
    throw new Error('Extension entry must register the fixed PCB-Agent dashboard external API.');
  }
  const registeredFunctions = Object.values(manifest.headerMenus ?? {})
    .flat()
    .flatMap(menu => menu.menuItems ?? [])
    .map(item => item.registerFn)
    .filter(Boolean);
  for (const registerFn of registeredFunctions) {
    if (!new RegExp(`\\b${registerFn.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\s*:`).test(entryExports)) {
      throw new Error(`Menu registerFn is not exported by the extension entry: ${registerFn}`);
    }
  }

  const zip = new JSZip();
  zip.file('dist/', '', { dir: true, createFolders: false, date: packageTimestamp });
  zip.file('iframe/', '', { dir: true, createFolders: false, date: packageTimestamp });
  const panelHtml = await buildPanelHtml();
  const packageFiles = [
    'extension.json',
    'iframe/index.html',
    'iframe/panel.css',
    'iframe/panel.js',
    'iframe/capture.js',
    'iframe/preview.js',
    'iframe/autodesign-review.js',
    'iframe/autodesign-preview.js',
    'iframe/board-outline-preview.js',
    'iframe/board-outline-area.js',
    'iframe/ipc.js',
    'iframe/pcb-ir.js',
    'iframe/tasks.js',
    'iframe/design-apply.js',
    'iframe/native-writeback-guard.js',
    'iframe/isolated-copy.js',
    'iframe/import-source.js',
    'iframe/import-recovery.js',
    'iframe/design-input-preflight.js',
    'iframe/design-workflow-summary.js',
    'iframe/schematic-layout.js',
    'iframe/netlist-gate.js',
    'iframe/native-netlist-compare.js',
    'iframe/production-gate.js',
    'iframe/independent-reopen.js',
    'iframe/drc.js',
    'iframe/ratlines.js',
    'iframe/native-routing.js',
    'iframe/freerouting-candidate.js',
    'iframe/ratline-endpoint-selection.js',
    'iframe/geometry-preview.js',
    'iframe/inventory-filter.js',
    'iframe/net-name-compare.js',
    'iframe/net-name-compare-csv.js',
    'iframe/component-inventory-csv.js',
    'iframe/component-snapshot-diff.js',
    'iframe/component-snapshot-diff-csv.js',
    'iframe/bom-export.js',
    'iframe/bom-capture-coverage.js',
    'iframe/bom-footprint-compare.js',
    'iframe/bom-cost-csv.js',
    'iframe/bom-cost-input-csv.js',
    'iframe/stackup-layer-crosswalk.js',
    'iframe/stackup-layer-crosswalk-csv.js',
    'iframe/board-inventory-csv.js',
    'iframe/task-inventory-csv.js',
    'iframe/footprint-pad-csv.js',
    'iframe/footprint-pad-match.js',
    'iframe/footprint-pad-match-csv.js',
    'iframe/footprint-preview.js',
    'iframe/schematic-pin-net-csv.js',
    'iframe/schematic-nc-csv.js',
    'iframe/component-rollup.js',
    'iframe/component-rollup-csv.js',
    'iframe/pin-pad-candidates.js',
    'iframe/pin-pad-candidate-csv.js',
    'dist/index.js',
  ];
  for (const menu of Object.values(manifest.headerMenus ?? {}).flat()) {
    if (typeof menu.htmlFileName === 'string') packageFiles.push(menu.htmlFileName.replace(/^\//, ''));
  }
  for (const relativePath of packageFiles) {
    const absolutePath = path.join(root, relativePath);
    const contents = relativePath === 'iframe/index.html'
      ? Buffer.from(panelHtml, 'utf8')
      : await readFile(absolutePath);
    zip.file(relativePath, contents, { createFolders: false, date: packageTimestamp });
  }
  const archive = await zip.generateAsync({
    type: 'nodebuffer',
    platform: 'DOS',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
  await mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `${manifest.name}_v${manifest.version}.eext`);
  await writeFile(outputPath, archive, { flag: 'w' });
  const digest = createHash('sha256').update(archive).digest('hex');
  console.log(JSON.stringify({
    package: path.relative(root, outputPath).replaceAll(path.sep, '/'),
    bytes: archive.length,
    sha256: digest,
    uuid: manifest.uuid,
    fileCount: Object.keys(zip.files).length,
  }, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Build failed with an unknown error.');
  process.exitCode = 1;
});
