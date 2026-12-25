#!/usr/bin/env node
/**
 * Synchronizes the release version across all monorepo manifests (package.json,
 * tauri.conf.json, Cargo.toml, and WXT extension config) from a Git tag or version string.
 *
 * Supports:
 *   - 3-part SemVer tags: v0.2.3 -> semver 0.2.3, extension 0.2.3, display 0.2.3
 *   - 4-part numeric tags: v0.2.2.5 -> semver 0.2.2, extension 0.2.2.5, display 0.2.2.5
 *   - Prerelease tags: v0.3.0-rc.1 -> semver 0.3.0, extension 0.3.0, display 0.3.0-rc.1
 *
 * Usage:
 *   node scripts/sync-version.mjs <version-or-tag>
 *   node scripts/sync-version.mjs --normalize-dir <version-or-tag> <dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseReleaseVersion(rawInput) {
  const cleaned = String(rawInput || '')
    .trim()
    .replace(/^refs\/tags\//, '')
    .replace(/^[vV]/, '');

  if (!cleaned || !/^\d+(\.\d+){1,3}(-[0-9A-Za-z.-]+)?$/.test(cleaned)) {
    throw new Error(`Invalid version/tag: "${rawInput}" (expected e.g. v0.2.3 or v0.2.2.5)`);
  }

  const [numericPart, prerelease] = cleaned.split('-', 2);
  const nums = numericPart.split('.').map((n) => Number.parseInt(n, 10));
  const major = nums[0] ?? 0;
  const minor = nums[1] ?? 0;
  const patch = nums[2] ?? 0;

  // Cargo, Tauri v2, and Windows WiX MSI require strict 3-part numeric SemVer.
  const semverVersion = `${major}.${minor}.${patch}`;

  // Chrome & Firefox manifest.json allow 1..4 dot-separated integers (no prerelease text).
  const extVersion =
    nums.length >= 4 ? `${major}.${minor}.${patch}.${nums[3]}` : `${major}.${minor}.${patch}`;

  const displayVersion = prerelease ? `${extVersion}-${prerelease}` : extVersion;

  return { displayVersion, semverVersion, extVersion };
}

function updateJsonVersion(relPath, nextVersion) {
  const abs = path.join(ROOT, relPath);
  const raw = fs.readFileSync(abs, 'utf8');
  const parsed = JSON.parse(raw);
  parsed.version = nextVersion;
  fs.writeFileSync(abs, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
}

function updateCargoTomlVersion(relPath, nextVersion) {
  const abs = path.join(ROOT, relPath);
  const raw = fs.readFileSync(abs, 'utf8');
  // Replace only the first `version = "..."` inside [package]
  const updated = raw.replace(
    /(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
    `$1${nextVersion}$2`,
  );
  if (updated === raw && !raw.includes(`version = "${nextVersion}"`)) {
    throw new Error(`Failed to update version in ${relPath}`);
  }
  fs.writeFileSync(abs, updated, 'utf8');
}

function updateWxtConfigVersion(relPath, extVersion) {
  const abs = path.join(ROOT, relPath);
  const raw = fs.readFileSync(abs, 'utf8');
  const updated = raw.replace(
    /(version:\s*process\.env\.NOTECATCHER_EXT_VERSION\s*\|\|\s*')[^']+(')/,
    `$1${extVersion}$2`,
  );
  if (updated !== raw) {
    fs.writeFileSync(abs, updated, 'utf8');
    return;
  }
  const fallback = raw.replace(/(^\s*version:\s*')[^']+(')/m, `$1${extVersion}$2`);
  if (fallback === raw && !raw.includes(`'${extVersion}'`)) {
    throw new Error(`Failed to update version in ${relPath}`);
  }
  fs.writeFileSync(abs, fallback, 'utf8');
}

function normalizeArtifactNamesInDir(dirPath, { displayVersion, semverVersion, extVersion }) {
  const absDir = path.resolve(dirPath);
  if (!fs.existsSync(absDir)) return;
  for (const name of fs.readdirSync(absDir)) {
    let nextName = name;
    if (semverVersion !== displayVersion) {
      nextName = nextName.replaceAll(`_${semverVersion}_`, `_${displayVersion}_`);
      nextName = nextName.replaceAll(`-${semverVersion}-`, `-${displayVersion}-`);
    }
    if (extVersion !== displayVersion) {
      nextName = nextName.replaceAll(`-${extVersion}-`, `-${displayVersion}-`);
    }
    if (nextName !== name) {
      fs.renameSync(path.join(absDir, name), path.join(absDir, nextName));
      console.log(`Renamed artifact: ${name} -> ${nextName}`);
    }
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const args = process.argv.slice(2);
  if (args[0] === '--normalize-dir') {
    if (!args[1] || !args[2]) {
      console.error('Usage: node scripts/sync-version.mjs --normalize-dir <version> <dir>');
      process.exit(1);
    }
    const parsed = parseReleaseVersion(args[1]);
    normalizeArtifactNamesInDir(args[2], parsed);
  } else if (args[0]) {
    const parsed = parseReleaseVersion(args[0]);
    updateJsonVersion('package.json', parsed.semverVersion);
    updateJsonVersion('apps/app/package.json', parsed.semverVersion);
    updateJsonVersion('apps/app/src-tauri/tauri.conf.json', parsed.semverVersion);
    updateCargoTomlVersion('apps/app/src-tauri/Cargo.toml', parsed.semverVersion);
    updateJsonVersion('apps/extension/package.json', parsed.semverVersion);
    updateWxtConfigVersion('apps/extension/wxt.config.ts', parsed.extVersion);
    console.log(
      `Synced version: display=${parsed.displayVersion} semver=${parsed.semverVersion} ext=${parsed.extVersion}`,
    );
  } else {
    console.error('Usage: node scripts/sync-version.mjs <version-or-tag>');
    process.exit(1);
  }
}
