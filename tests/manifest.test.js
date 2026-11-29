import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const extDir = path.resolve('extension');

test('manifest.json satisfies MV3 requirements and every referenced file exists', () => {
  const manifestPath = path.join(extDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  for (const perm of ['tabCapture', 'offscreen', 'storage', 'activeTab']) {
    assert.ok(manifest.permissions.includes(perm), `missing permission ${perm}`);
  }
  assert.ok(manifest.commands['toggle-dubbing'], 'missing toggle-dubbing command');

  const filesToCheck = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((cs) => cs.js),
    'src/offscreen/offscreen.html',
    'src/offscreen/offscreen.js',
    'src/audio/capture-worklet.js',
    'src/audio/playback-worklet.js',
  ];

  for (const rel of filesToCheck) {
    assert.ok(fs.existsSync(path.join(extDir, rel)), `missing extension file ${rel}`);
  }
});

test('package.json version matches extension/manifest.json version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.resolve('extension', 'manifest.json'), 'utf8'));
  assert.equal(pkg.version, manifest.version);
});

test('popup.html has no hardcoded version and provides an app-version element', () => {
  const html = fs.readFileSync(path.resolve('extension', 'src', 'popup', 'popup.html'), 'utf8');
  assert.doesNotMatch(html, /\bv\d+\.\d+/);
  assert.match(html, /id="app-version"/);
});
