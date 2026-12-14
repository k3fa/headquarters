"""Create source-inclusive Headquarters downloads using reviewed inputs only."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
LIST = 'scripts/release-files.txt'
MODULES = ('react', 'react-dom', 'scheduler', 'lucide-react', 'ical.js', 'zod')
LAUNCHERS = ('cmd', 'command', 'sh')
RUNTIME = 'v24.24.0'
# SHA-256 of the actual executables and licenses extracted from Node's
# verified release archives. Refresh these together when updating Node.
PLATFORMS = {
    'Mac-Apple-Silicon': ('darwin-arm64', 'command', '83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37'),
    'Mac-Intel': ('darwin-x64', 'command', '2e7ddcf69ddc3c213d7bf1e9d01cfa979e8b2d55473968f74c3f2f8d7de987b1'),
    'Windows-x64': ('win-x64', 'cmd', '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'),
    'Linux-x64': ('linux-x64', 'sh', '33a44002e9325102d5c6b62ded489d780fa5de598991538bc3c83187718ce48f'),
}
UNIX_LICENSE = '0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b'
WINDOWS_LICENSE = '64baf6633cdbe45fcb8c0cabcb9c278b325b1ff1f828b51481d4e4e2b4c8c7c6'
OUTPUTS = {'Headquarters.zip', 'SHA256SUMS.txt'} | {f'Headquarters-{p}.zip' for p in PLATFORMS}


def digest(content):
    return hashlib.sha256(content).hexdigest()


def read_input(root, name):
    path = root / name
    if not path.is_file() or path.resolve() != path:
        raise ValueError(f'Missing or linked release input: {name}')
    return path.read_bytes()


def source_names(root):
    names = read_input(root, LIST).decode('utf-8').splitlines()
    if LIST not in names or names != sorted(names) or len(set(n.casefold() for n in names)) != len(names):
        raise ValueError('The source list must be sorted, complete and free of duplicate paths.')
    for name in names:
        path = PurePosixPath(name)
        if (not name or path.is_absolute() or path.as_posix() != name or '..' in path.parts
                or '\\' in name or ':' in name or name.startswith(('dist/', 'runtime/', 'node_modules/', '.openai/'))
                or name == 'release.json' or any(part.startswith('.') for part in path.parts)
                and name not in {'.codex/environments/environment.toml', '.gitattributes', '.gitignore', '.prettierrc.json'}):
            raise ValueError(f'Invalid release path: {name}')
    return names


def tree_files(folder):
    names = set()
    for path in folder.rglob('*'):
        if path.is_symlink():
            raise ValueError(f'Unexpected link in {folder.name}')
        if path.is_file():
            names.add(path.relative_to(folder).as_posix())
    return names


def reviewed_sources(root):
    files = {name: read_input(root, name) for name in source_names(root)}
    # Vite copies all public files. Stop before building if there is local debris.
    public = {name[7:] for name in files if name.startswith('public/')}
    if tree_files(root / 'public') != public:
        raise ValueError('Unexpected public files. Review public/ against the release list.')
    for module in MODULES:
        files[f'licenses/{module}.txt'] = read_input(root, f'node_modules/{module}/LICENSE')
    return files


def built_files(root, dist, sources):
    # Exactly one entry script, stylesheet and calendar worker in this static build.
    public = {name[7:] for name in sources if name.startswith('public/')}
    expected = public | {'index.html', 'sw.js'}
    actual = tree_files(dist) - OUTPUTS
    for pattern in (r'assets/index-[\w-]+\.js', r'assets/index-[\w-]+\.css',
                    r'assets/calendar\.worker-[\w-]+\.js'):
        matching = [name for name in actual if re.fullmatch(pattern, name, re.ASCII)]
        if len(matching) != 1:
            raise ValueError('Missing or ambiguous generated assets. Rebuild the app.')
        expected.add(matching[0])
    if actual != expected:
        raise ValueError('Unexpected or missing build output. Rebuild the app.')
    files = {f'dist/{name}': read_input(dist, name) for name in expected}
    if any(files[f'dist/{name}'] != sources[f'public/{name}'] for name in public):
        raise ValueError('Static files do not match public/. Rebuild the app.')
    subprocess.run(['node', root / 'scripts/build-sw.mjs', '--check'], cwd=dist.parent, check=True)
    return files


def runtime_files(directory, platform):
    target, launcher, checksum = PLATFORMS[platform]
    windows = launcher == 'cmd'
    folder = directory / (target if windows else f'node-{RUNTIME}-{target}')
    node = read_input(folder, 'node.exe' if windows else 'bin/node')
    license_text = read_input(folder, 'LICENSE')
    if digest(node) != checksum or digest(license_text) != (WINDOWS_LICENSE if windows else UNIX_LICENSE):
        raise ValueError(f'Runtime or license mismatch for {platform}. Expected Node.js {RUNTIME}.')
    return {'runtime/node.exe' if windows else 'runtime/node': node, 'runtime/LICENSE': license_text}


def make_zip(output, base, runtimes=None, platform=None):
    files = base.copy()
    extensions = LAUNCHERS
    if platform:
        files.update(runtime_files(runtimes, platform))
        extensions = [PLATFORMS[platform][1]]
    for ext in extensions:
        name = 'Start Headquarters.' + ext
        content = base['launchers/' + name].replace(b'\r\n', b'\n')
        files[name] = content.replace(b'\n', b'\r\n') if ext == 'cmd' else content

    manifest = {
        'format': 1,
        'version': json.loads(files['package.json'])['version'],
        'files': {name: digest(content) for name, content in files.items()},
    }
    files['release.json'] = (json.dumps(manifest, sort_keys=True, indent=2) + '\n').encode()
    with zipfile.ZipFile(output, 'w') as archive:
        for name in sorted(files):
            executable = name.endswith(('.command', '.sh')) or name == 'runtime/node'
            info = zipfile.ZipInfo('Headquarters/' + name, date_time=(2026, 12, 14, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100755 if executable else 0o100644) << 16
            archive.writestr(info, files[name], compress_type=zipfile.ZIP_DEFLATED, compresslevel=5)
    with zipfile.ZipFile(output) as archive:
        if archive.testzip() is not None:
            raise ValueError('Failed ZIP integrity check for ' + output.name)
    print(output.name, output.stat().st_size, flush=True)
    return digest(output.read_bytes()) + '  ' + output.name


def package(folder, files, runtimes):
    lines = [make_zip(folder / 'Headquarters.zip', files)]
    if runtimes:
        for label in PLATFORMS:
            if label.startswith('Mac-'):
                runtime = runtime_files(runtimes, label)
                sys.path.insert(0, str(ROOT))
                from mac.bundle import make_app
                arch = 'arm64' if label == 'Mac-Apple-Silicon' else 'x86_64'
                lines.append(make_app(folder / f'Headquarters-{label}.zip', arch,
                                     json.loads(files['package.json'])['version'], runtime,
                                     files, folder / 'Headquarters.zip', ROOT))
                continue
            lines.append(make_zip(folder / f'Headquarters-{label}.zip', files, runtimes, label))
    (folder / 'SHA256SUMS.txt').write_bytes(('\n'.join(lines) + '\n').encode())


def build(root, files):
    # Build beside the old dist. Never wipe a working download on a failed build.
    with tempfile.TemporaryDirectory(dir=root, prefix='.hq-build-') as scratch:
        parent = Path(scratch)
        dist = parent / 'dist'
        subprocess.run(['node', root / 'node_modules/vite/bin/vite.js', 'build', '--outDir', dist],
                       cwd=root, check=True)
        subprocess.run(['node', root / 'scripts/build-sw.mjs'], cwd=parent, check=True)
        files.update(built_files(root, dist, files))
        package(dist, files, None)
        previous = parent / 'previous'
        current = root / 'dist'
        if current.is_symlink():
            raise ValueError('Cannot replace a linked dist directory.')
        if current.exists():
            current.rename(previous)
        try:
            dist.rename(current)
        except OSError:
            if previous.exists():
                previous.rename(current)
            raise


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build', action='store_true', help='Stage a fresh Vite build and portable ZIP')
    parser.add_argument('--runtimes', type=Path, help='Verified Node.js distributions')
    parser.add_argument('--out', type=Path, help='Directory for downloads and checksums')
    args = parser.parse_args()
    if args.build and (args.out or args.runtimes):
        parser.error('Run --build before preparing platform editions.')
    sys.dont_write_bytecode = True
    files = reviewed_sources(ROOT)
    if args.build:
        build(ROOT, files)
        return

    files.update(built_files(ROOT, ROOT / 'dist', files))
    out = (args.out or ROOT / 'dist').resolve()
    out.mkdir(parents=True, exist_ok=True)
    # Complete every requested ZIP before replacing any file. Publish checksums last.
    with tempfile.TemporaryDirectory(dir=out, prefix='.hq-zips-') as scratch:
        stage = Path(scratch)
        package(stage, files, args.runtimes.resolve() if args.runtimes else None)
        for archive in sorted(stage.glob('*.zip')):
            os.replace(archive, out / archive.name)
        os.replace(stage / 'SHA256SUMS.txt', out / 'SHA256SUMS.txt')


if __name__ == '__main__':
    try:
        run()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        raise SystemExit(f'Could not package Headquarters. {error}') from error
