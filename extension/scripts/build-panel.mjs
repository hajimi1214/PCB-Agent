import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import esbuild from 'esbuild';

const extensionRoot = path.resolve(import.meta.dirname, '..');

function replaceExactlyOnce(source, pattern, replacement, label) {
  const matches = source.match(pattern) ?? [];
  if (matches.length !== 1) throw new Error('Expected one ' + label + ' in iframe/index.html.');
  return source.replace(pattern, replacement);
}

export async function buildPanelHtml() {
  let html = await readFile(path.join(extensionRoot, 'iframe', 'index.html'), 'utf8');
  const css = await readFile(path.join(extensionRoot, 'iframe', 'panel.css'), 'utf8');
  const panelBundle = await esbuild.build({
    entryPoints: [path.join(extensionRoot, 'iframe', 'panel.js')],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: 'es2020',
    sourcemap: false,
    logLevel: 'silent',
  });
  const script = panelBundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const scriptHash = createHash('sha256').update(script).digest('base64');
  const styleHash = createHash('sha256').update(css).digest('base64');
  const contentSecurityPolicy = "default-src 'self'; script-src 'sha256-" + scriptHash + "'; style-src 'sha256-" + styleHash + "'; img-src 'self' data:; connect-src 'none';";

  html = replaceExactlyOnce(html, /<meta http-equiv="Content-Security-Policy" content="[^"]*">/,
    '<meta http-equiv="Content-Security-Policy" content="' + contentSecurityPolicy + '">', 'content security policy');
  html = replaceExactlyOnce(html, /<link rel="stylesheet" href="\.\/panel\.css">/,
    '<style>' + css + '</style>', 'panel stylesheet link');
  html = html.replace(/<script>[\s\S]*?<\/script>\s*(?=<script type="module" src="\.\/panel\.js"><\/script>)/, '');
  html = replaceExactlyOnce(html, /<script type="module" src="\.\/panel\.js"><\/script>/,
    '<script>' + script + '</script>', 'panel module script');
  return html;
}

if (process.argv[2]) {
  await writeFile(process.argv[2], await buildPanelHtml(), 'utf8');
}
