const { execFileSync } = require('node:child_process');
const { access, cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } = require('node:fs/promises');
const { join, relative, resolve, sep } = require('node:path');
const { packager } = require('@electron/packager');

const project = resolve(__dirname, '..');
const manifest = require('../package.json');
const lock = require('../package-lock.json');
const release = join(project, 'release');
const archiveName = `dsp408-controller-windows-x64-${manifest.version}`;
const nativePackage = '@koromix/koffi-win32-x64';
const executable = 'DSP408-Controller.exe';
const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';

function npm(args, options) {
  if (process.env.npm_execpath) {
    return execFileSync(process.execPath, [process.env.npm_execpath, ...args], options);
  }
  if (process.platform === 'win32') {
    throw new Error('Run the Windows packager with npm run package:windows.');
  }
  return execFileSync('npm', args, options);
}

async function stageApplication(stage, work) {
  await mkdir(join(stage, 'dist'), { recursive: true });
  await Promise.all([
    cp(join(project, 'dist', 'src'), join(stage, 'dist', 'src'), { recursive: true }),
    cp(join(project, 'console'), join(stage, 'console'), { recursive: true }),
    cp(join(project, 'package.json'), join(stage, 'package.json')),
    cp(join(project, 'LICENSE'), join(stage, 'LICENSE')),
    cp(join(project, 'package-lock.json'), join(stage, 'package-lock.json')),
  ]);

  // Install production JavaScript dependencies without selecting a host Koffi build.
  npm(['ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund'], {
    cwd: stage, stdio: 'inherit',
  });
  const koffi = lock.packages[`node_modules/${nativePackage}`];
  if (!koffi?.resolved || !koffi.integrity) {
    throw new Error(`Missing the locked Windows dependency ${nativePackage}.`);
  }
  const [download] = JSON.parse(npm([
    'pack', koffi.resolved, '--ignore-scripts', '--json', '--pack-destination', work,
  ], { cwd: stage, encoding: 'utf8' }));
  if (download.name !== nativePackage || download.version !== koffi.version || download.integrity !== koffi.integrity) {
    throw new Error(`Unexpected package contents for ${nativePackage}.`);
  }
  const target = join(stage, 'node_modules', nativePackage);
  await mkdir(target, { recursive: true });
  execFileSync(tar, ['-xf', join(work, download.filename), '-C', target, '--strip-components=1']);
  await access(join(target, 'win32_x64', 'koffi.node'));

  // node-hid ships its prebuilds together. Keep just the Windows x64 build.
  const prebuilds = join(stage, 'node_modules', 'node-hid', 'prebuilds');
  await Promise.all((await readdir(prebuilds)).filter(name => name !== 'HID-win32-x64').map(name =>
    rm(join(prebuilds, name), { recursive: true, force: true }),
  ));
}

async function buildInstaller(app, work, output) {
  const uninstall = join(work, 'uninstall.nsh');
  const files = [];
  const directories = [];
  for (const entry of await readdir(app, { recursive: true, withFileTypes: true })) {
    const path = relative(app, join(entry.parentPath, entry.name)).split(sep).join('\\').replaceAll('$', '$$$$');
    if (entry.isDirectory()) directories.push(path);
    else if (path !== executable) files.push(path);
  }
  // Remove the packaged files first and then remove only empty directories.
  directories.sort((a, b) => b.length - a.length);
  await writeFile(uninstall, [
    ...files.sort().map(path => `  Delete "$INSTDIR\\${path}"`),
    ...directories.map(path => `  RMDir "$INSTDIR\\${path}"`),
    '',
  ].join('\n'));
  const define = process.platform === 'win32' ? '/D' : '-D';
  execFileSync(process.env.MAKENSIS || 'makensis', [
    `${define}APP_DIR=${app}`,
    `${define}APP_VERSION=${manifest.version}`,
    `${define}SETUP_PATH=${output}`,
    `${define}UNINSTALL_FILES=${uninstall}`,
    join(__dirname, 'windows-installer.nsi'),
  ], { stdio: 'inherit' });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--installer')) {
    throw new Error('Usage: node scripts/package-windows.cjs [--installer]');
  }
  const resources = join(project, 'resources', 'windows-x64');
  await access(join(resources, 'hidapi.dll'));
  await mkdir(release, { recursive: true });
  const work = await mkdtemp(join(release, '.windows-'));
  try {
    const stage = join(work, 'app');
    await stageApplication(stage, work);
    const [app] = await packager({
      dir: stage,
      out: join(work, 'bundle'),
      name: 'DSP408-Controller',
      platform: 'win32',
      arch: 'x64',
      electronVersion: manifest.devDependencies.electron,
      asar: { unpack: '**/*.node' },
      extraResource: resources,
      prune: false,
    });
    await access(join(app, executable));
    const zip = `${archiveName}.zip`;
    const archive = join(work, zip);
    if (process.platform === 'win32') {
      execFileSync(tar, ['-acf', archive, '-C', app, '.'], { stdio: 'inherit' });
    } else {
      execFileSync('zip', ['-qr', archive, '.'], { cwd: app, stdio: 'inherit' });
    }
    await rename(archive, join(release, zip));
    console.log(join(release, zip));

    if (args.includes('--installer')) {
      const setup = `${archiveName}-setup.exe`;
      await buildInstaller(app, work, join(work, setup));
      await rename(join(work, setup), join(release, setup));
      console.log(join(release, setup));
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
