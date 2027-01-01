import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareReleaseAssets } from './prepare-release-assets.mjs';
import { readPin } from './proxy-core.mjs';
import { checksumFor } from '../www/scripts/sync-release.mjs';

const version = (await readFile(new URL('../VERSION', import.meta.url), 'utf8')).trim();
const dependencies = JSON.parse(await readFile(new URL('../packaging/windows/dependencies.json', import.meta.url), 'utf8'));
const macCore = readPin().version;
const names = {
  mac: `Cage-${version}-macos-arm64.dmg`,
  windows: `Cage-${version}-windows-amd64-setup.exe`,
  macSource: `mihomo-${macCore}-source.tar.gz`,
  windowsSource: `mihomo-${dependencies.mihomo.version}-source.tar.gz`,
  qemu: `qemu-${dependencies.qemu.version}-windows-full-source.zip`,
};
const digest = data => createHash('sha256').update(data).digest('hex');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cage-release-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, mac: join(root, 'mac'), windows: join(root, 'windows'), output: join(root, 'publish') };
}

async function platform(directory, assets) {
  await mkdir(directory, { recursive: true });
  for (const [name, data] of Object.entries(assets)) await writeFile(join(directory, name), data);
  await writeFile(join(directory, 'SHA256SUMS'), Object.entries(assets).map(([name, data]) => `${digest(data)}  ${name}\n`).join(''));
}

const macAssets = () => ({ [names.mac]: 'mac package fixture', [names.macSource]: 'Mihomo source fixture' });
const windowsAssets = () => ({ [names.windows]: 'Windows package fixture', [names.windowsSource]: 'Mihomo source fixture', [names.qemu]: 'complete QEMU source fixture' });

test('includes Linux deb only with its verified corresponding source and merges common sources', async t => {
  const f = await fixture(t);
  const linux = join(f.root, 'linux');
  const dependencies = JSON.parse(await readFile(new URL('../packaging/linux/dependencies.json', import.meta.url), 'utf8'));
  const deb = `Cage-${version}-linux-amd64.deb`;
  await platform(linux, { [deb]: 'Linux package fixture' });
  await assert.rejects(prepareReleaseAssets({ inputs: [linux], output: f.output }), /Missing Linux Mihomo source/);
  await platform(linux, { [deb]: 'Linux package fixture', [dependencies.mihomoSource.file]: 'Mihomo source fixture' });
  await platform(f.mac, macAssets());
  const prepared = await prepareReleaseAssets({ inputs: [f.mac, linux], output: f.output });
  assert.ok(prepared.assets.includes(deb));
  assert.equal(await readFile(join(f.output, deb), 'utf8'), 'Linux package fixture');
  assert.equal(prepared.assets.filter(name => name === dependencies.mihomoSource.file).length, 1);
});

test('Intel Mac DMG shares the Apple Silicon Mihomo source', async t => {
  const f = await fixture(t);
  const intel = join(f.root, 'macos-intel');
  const dmg = `Cage-${version}-macos-amd64.dmg`;
  await platform(intel, { [dmg]: 'Intel Mac package fixture' });
  // Without the Apple Silicon output, the Intel package has no source beside it.
  await assert.rejects(prepareReleaseAssets({ inputs: [intel], output: f.output }), /Intel macOS release requires/);
  await platform(f.mac, macAssets());
  const prepared = await prepareReleaseAssets({ inputs: [f.mac, intel], output: f.output });
  assert.ok(prepared.assets.includes(dmg) && prepared.assets.includes(names.mac));
  assert.equal(prepared.assets.filter(name => name === names.macSource).length, 1);
  assert.equal(await readFile(join(f.output, dmg), 'utf8'), 'Intel Mac package fixture');
});

test('combines both platforms, deduplicates identical sources and keeps website checksum lookup valid', async t => {
  const f = await fixture(t);
  const extraSource = `${dependencies.qemuSource.file}.gz`;
  const packagedSources = {
    [extraSource]: 'QEMU repository source fixture',
    [`qemu-keycodemapdb-${dependencies.qemuKeycodemap.version}-source.tar.gz`]: 'keymap source fixture',
    [`qemu-${dependencies.qemu.version}-cage-changes-source.tar.gz`]: 'Cage QEMU patch fixture',
  };
  await platform(f.mac, macAssets());
  await platform(f.windows, { ...windowsAssets(), ...packagedSources });
  const result = await prepareReleaseAssets({ inputs: [f.mac, f.windows], output: f.output });
  const expected = new Map(Object.entries({ ...macAssets(), ...windowsAssets(), ...packagedSources }));
  assert.deepEqual(new Set(await readdir(f.output)), new Set([...expected.keys(), 'SHA256SUMS']));
  assert.equal(result.version, version);
  const sums = await readFile(join(f.output, 'SHA256SUMS'), 'utf8');
  for (const [name, data] of expected) {
    assert.equal(await readFile(join(f.output, name), 'utf8'), data);
    assert.equal(checksumFor(sums, { name }), digest(data));
  }
  assert.equal(sums.trimEnd().split('\n').length, expected.size);
});

test('supports a single Windows or macOS platform with its corresponding sources', async t => {
  const f = await fixture(t);
  await platform(f.mac, macAssets());
  await platform(f.windows, windowsAssets());
  assert.equal((await prepareReleaseAssets({ inputs: [f.mac], output: f.output })).assets.length, 2);
  assert.equal((await prepareReleaseAssets({ inputs: [f.windows], output: join(f.root, 'windows-only') })).assets.length, 3);
});

test('rejects corrupted bytes before creating the output', async t => {
  const f = await fixture(t);
  await platform(f.mac, macAssets());
  await writeFile(join(f.mac, names.mac), 'changed after packaging');
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac], output: f.output }), /SHA-256 mismatch/);
  await assert.rejects(lstat(f.output), { code: 'ENOENT' });
});

test('rejects conflicting contents under the same asset name', async t => {
  const f = await fixture(t);
  const second = join(f.root, 'second-mac');
  await platform(f.mac, macAssets());
  await platform(second, { ...macAssets(), [names.macSource]: 'different source archive' });
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac, second], output: f.output }), /Conflicting same-name/);
});

test('checks duplicate input bytes even when their manifests claim identical digests', async t => {
  const f = await fixture(t);
  const second = join(f.root, 'second-mac');
  await platform(f.mac, macAssets());
  await platform(second, macAssets());
  await writeFile(join(second, names.macSource), 'corrupted duplicate');
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac, second], output: f.output }), /SHA-256 mismatch/);
});

test('rejects unsigned development installers including unlisted leftovers', async t => {
  const f = await fixture(t);
  const unsigned = names.windows.replace(/\.exe$/, '-unsigned.exe');
  const assets = windowsAssets();
  assets[unsigned] = assets[names.windows];
  delete assets[names.windows];
  await platform(f.windows, assets);
  await assert.rejects(prepareReleaseAssets({ inputs: [f.windows], output: f.output }), /Unsigned Windows development/);
  await platform(f.windows, windowsAssets());
  await assert.rejects(prepareReleaseAssets({ inputs: [f.windows], output: f.output }), /Unsigned Windows development/);
});

test('requires Windows complete QEMU source in the same verified manifest', async t => {
  const f = await fixture(t);
  const assets = windowsAssets();
  delete assets[names.qemu];
  await platform(f.windows, assets);
  await writeFile(join(f.windows, names.qemu), 'unlisted source is not verified');
  await assert.rejects(prepareReleaseAssets({ inputs: [f.windows], output: f.output }), /complete QEMU source/);
});

test('rejects the source archive of the removed macOS guest', async t => {
  const f = await fixture(t);
  await platform(f.mac, { ...macAssets(), [`cage-macos-guest-${version}-source.tar.gz`]: 'macOS guest source fixture' });
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac], output: f.output }), /Unsupported asset/);
});

test('rejects wrong versions and manifest paths outside the release directory', async t => {
  const f = await fixture(t);
  await platform(f.mac, { ...macAssets(), 'Cage-99.0.0-macos-arm64.dmg': 'wrong version' });
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac], output: f.output }), /Unsupported asset or version/);
  await writeFile(join(f.mac, 'SHA256SUMS'), `${digest('outside')}  ../escape.dmg\n`);
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac], output: f.output }), /Invalid or duplicate/);
});

test('never overwrites an existing output, including an empty one', async t => {
  const f = await fixture(t);
  await platform(f.mac, macAssets());
  await mkdir(f.output);
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac], output: f.output }), /Output must be a new directory/);
  await writeFile(join(f.output, 'published-asset'), 'keep');
  await assert.rejects(prepareReleaseAssets({ inputs: [f.mac], output: f.output }), /Output must be a new directory/);
  assert.equal(await readFile(join(f.output, 'published-asset'), 'utf8'), 'keep');
});

async function packageFixture(t, scripts) {
  const { root } = await fixture(t);
  const bin = join(root, 'bin');
  await mkdir(bin);
  await mkdir(join(root, 'scripts'));
  for (const script of scripts) {
    await copyFile(new URL(script, import.meta.url), join(root, 'scripts', script));
  }
  await writeFile(join(root, 'VERSION'), '1.2.3-rc\n');
  const stub = (name, body) => writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const run = (args, env = {}) => spawnSync('bash', args, {
    cwd: root, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
  });
  return { root, stub, run };
}

test('Linux build and packaging reject an older backend even with a current VERSION file', {
  skip: process.platform === 'win32',
}, async t => {
  const { root, stub, run } = await packageFixture(t, ['build-linux.sh', 'package-linux.sh', 'linux-desktop-env.sh']);
  await stub('uname', 'if [ "$1" = -s ]; then echo Linux; else echo x86_64; fi');
  await stub('pkg-config', 'exit 0');
  await stub('cc', 'echo compiling; exit 77');
  await stub('install', 'echo packaging; exit 77');
  await writeFile(join(root, 'scripts/fetch-linux-proxy-core.sh'), 'exit 0\n');
  for (const [dir, args, marker] of [
    ['bin', ['scripts/build-linux.sh', '--prebuilt-backend'], 'compiling'],
    ['linux-amd64/app', ['scripts/package-linux.sh', '--skip-build'], 'packaging'],
  ]) {
    const app = join(root, '_output', dir);
    await mkdir(app, { recursive: true });
    await writeFile(join(app, 'VERSION'), '1.2.3-rc\n');
    await writeFile(join(app, 'cage'), '#!/bin/sh\nif [ "$1" = version ]; then echo "$ACTUAL"; fi\n', { mode: 0o755 });
    const stale = run(args, { ACTUAL: '1.2.2' });
    assert.equal(stale.status, 1, stale.stdout + stale.stderr);
    assert.match(stale.stderr, /backend version/i);
    const matching = run(args, { ACTUAL: '1.2.3-rc' });
    assert.equal(matching.status, 77, matching.stderr);
    assert.equal(matching.stdout.trim(), marker);
  }
});

test('macOS submits the freshly built application, including a custom output path', {
  skip: process.platform === 'win32',
}, async t => {
  const { root, stub, run } = await packageFixture(t, ['package-macos.sh']);
  await stub('uname', 'if [ "$1" = -s ]; then echo Darwin; else echo arm64; fi');
  await stub('ditto', 'cat "$4/build"; exit 77');
  await stub('xcrun', 'exit 88');
  await writeFile(join(root, 'scripts/build-app.sh'), [
    'set -eu',
    'app="${CAGE_BUILD_OUTPUT:-$PWD/_output/Cage.app}"',
    'mkdir -p "$app"',
    'echo current > "$app/build"',
  ].join('\n'));
  const previous = join(root, '_output/Cage.app');
  await mkdir(previous, { recursive: true });
  await writeFile(join(previous, 'build'), 'stale\n');
  for (const output of [join(root, 'local build/Cage.app'), '']) {
    const result = run(['scripts/package-macos.sh'], {
      CAGE_BUILD_OUTPUT: output, CAGE_SIGNING_IDENTITY: 'fixture', CAGE_NOTARY_PROFILE: 'fixture',
    });
    assert.equal(result.status, 77, result.stderr);
    assert.equal(result.stdout.trim(), 'current');
  }
});
