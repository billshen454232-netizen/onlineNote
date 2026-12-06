'use strict';

const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const distDir = path.join(rootDir, 'dist');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(distDir, { recursive: true, force: true });
copyDir(publicDir, distDir);

const apiBaseUrl = (process.env.API_BASE_URL || '').trim().replace(/\/+$/, '');
const runtimeConfig = {
  apiBaseUrl,
  staticModeHint: true,
  builtAt: new Date().toISOString(),
};

fs.writeFileSync(
  path.join(distDir, 'config.js'),
  `window.SYNCPAD_CONFIG = ${JSON.stringify(runtimeConfig, null, 2)};\n`,
  'utf8'
);

console.log(`[build-static] Built static assets to ${distDir}`);
console.log(`[build-static] API_BASE_URL = ${apiBaseUrl || '(未配置，打开页面将进入本地体验模式，可在网页内配置后端地址)'}`);
