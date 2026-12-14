"""Build and verify a standalone, ad-hoc signed Headquarters.app for private testing."""
import hashlib
import os
from pathlib import Path
import plistlib
import re
import struct
import subprocess
import sys
import tempfile
import zipfile

from .cross import compile_host

CPUS = {'arm64': 0x100000C, 'x86_64': 0x1000007}
BUNDLE = 'app.headquarters.daybook'
CALENDAR_USAGE = 'Headquarters reads the calendars you choose for previews or automatic sync on this Mac. It won’t change your calendars.'
MAIL_USAGE = 'Headquarters reads selected messages or syncs all mailboxes in the Mail account you connect. It won’t change or send mail.'


def check_arch(data, arch):
    magic, cpu, _, kind, ncmd, _, flags, _ = struct.unpack_from('<8I', data)
    if (magic, cpu, kind) != (0xfeedfacf, CPUS[arch], 2) or flags & 0x200001 != 0x200001:
        raise ValueError('Unexpected executable type or architecture')
    at = 32
    commands = []
    for _ in range(ncmd):
        code, size = struct.unpack_from('<II', data, at)
        commands.append((code, at))
        at += size
    return commands


def check_mail_reader(data):
    # The SDK-free compiler trusts our declarations. Check the actual selector
    # shipped in both architectures, independently of the JavaScript fixtures.
    if (b'readDataToEndOfFileAndReturnError:\0' not in data or
            b'readToEndReturningError:\0' in data):
        raise ValueError('Unsupported NSFileHandle selector in the Mail worker')


def check_host(data, arch, info, resources):
    libraries = set()
    signature = None
    for code, at in check_arch(data, arch):
        if code == 12:
            start = at + struct.unpack_from('<I', data, at + 8)[0]
            lib = data[start:data.index(b'\0', start)].decode()
            if not lib.startswith(('/System/Library/Frameworks/', '/usr/lib/')):
                raise ValueError('Non-system dependency in executable')
            libraries.add(lib.split('/')[-1])
        elif code == 29:
            signature = struct.unpack_from('<I', data, at + 8)[0]
    if not signature or not {'AppKit', 'WebKit', 'Foundation', 'EventKit'}.issubset(libraries):
        raise ValueError('Missing system frameworks or signature')
    check_mail_reader(data)
    magic, _, count = struct.unpack_from('>3I', data, signature)
    if magic != 0xfade0cc0:
        raise ValueError('Invalid superblob')
    slots = dict(struct.unpack_from('>II', data, signature + 12 + 8*i) for i in range(count))
    cd = signature + slots[0]
    magic, _, _, _, offset, _, special, pages, limit, size, alg, _, power = struct.unpack_from('>9I4B', data, cd)
    step = 1 << power
    if (magic, size, alg) != (0xfade0c02, 32, 2) or special < 3 or limit != signature or pages != (limit + step - 1)//step:
        raise ValueError('Invalid SHA-256 code directory')
    def check(i, payload):
        start = cd + offset + i * size
        if hashlib.sha256(payload).digest() != data[start:start+size]:
            raise ValueError(f'Incorrect code directory digest at slot {i}')
    check(-1, info)
    check(-3, resources)
    for i in range(pages):
        check(i, data[i*step:min(limit,(i+1)*step)])


def validate_zip(archive, arch, version, files):
    with zipfile.ZipFile(archive) as z:
        prefix = 'Headquarters.app/Contents/'
        names = z.namelist()
        if len(set(x.casefold() for x in names)) != len(names) or not all(x.startswith(prefix) for x in names):
            raise ValueError('Unexpected app layout')
        def read(name):
            return z.read(prefix + name)
        info = read('Info.plist')
        config = plistlib.loads(info)
        if config['CFBundleShortVersionString'] != version or config['CFBundleIdentifier'] != BUNDLE:
            raise ValueError('Bundle identity mismatch')
        if (config.get('CFBundleVersion') != '501' or
                config.get('NSCalendarsUsageDescription') != CALENDAR_USAGE or
                config.get('NSCalendarsFullAccessUsageDescription') != CALENDAR_USAGE or
                config.get('NSAppleEventsUsageDescription') != MAIL_USAGE):
            raise ValueError('Invalid native import configuration')
        for path in ['MacOS/Headquarters', 'Resources/runtime/node']:
            if (z.getinfo(prefix + path).external_attr >> 16) != 0o100755:
                raise ValueError('Missing executable mode')
        check_arch(files['runtime/node'], arch)
        resource_bytes = read('_CodeSignature/CodeResources')
        check_host(read('MacOS/Headquarters'), arch, info, resource_bytes)
        sealed = plistlib.loads(resource_bytes)['files2']
        if {prefix + p for p in sealed} != {name for name in names if name.startswith(prefix+'Resources/')}:
            raise ValueError('Incomplete resource seal')
        for name, record in sealed.items():
            content = read(name)
            if record.get('hash2') != hashlib.sha256(content).digest():
                raise ValueError(f'Incorrect resource hash for {name}')
            if name.startswith('Resources/') and files.get(name[10:]) != content:
                raise ValueError('Resource differs from verified input: '+name)
        if len(sealed) != len(files):
            raise ValueError('Lost resource')


def make_app(output, arch, version, runtime, files, portable, root, development=False):
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        work = Path(temp)
        app = work / 'Headquarters.app'
        contents = app / 'Contents'
        exe = contents / 'MacOS' / 'Headquarters'
        exe.parent.mkdir(parents=True)
        config = dict(CFBundleDevelopmentRegion='en', CFBundleDisplayName='Headquarters',
                      CFBundleExecutable='Headquarters', CFBundleIconFile='Headquarters.icns',
                      CFBundleIdentifier=BUNDLE, CFBundleInfoDictionaryVersion='6.0',
                      CFBundleName='Headquarters', CFBundlePackageType='APPL',
                      CFBundleShortVersionString=version, CFBundleVersion='501',
                      NSCalendarsUsageDescription=CALENDAR_USAGE,
                      NSCalendarsFullAccessUsageDescription=CALENDAR_USAGE,
                      NSAppleEventsUsageDescription=MAIL_USAGE,
                      LSMinimumSystemVersion='13.5', LSApplicationCategoryType='public.app-category.productivity',
                      NSHighResolutionCapable=True, NSPrincipalClass='NSApplication',
                      NSAppTransportSecurity=dict(NSAllowsLocalNetworking=True))
        releases = os.environ.get('HQ_RELEASES_URL')
        if releases and not development:
            if not re.fullmatch(r'https://github[.]com/[A-Za-z0-9-]+/[A-Za-z0-9._-]+/releases', releases):
                raise ValueError('Use the private GitHub releases page without credentials or query parameters')
            config['HQReleasesURL'] = releases
        if development:
            config['CFBundleIdentifier'] += '.dev'
        (contents / 'Info.plist').write_bytes(plistlib.dumps(config))
        if sys.platform == 'darwin':
            subprocess.run(['xcrun','clang','-arch',arch,'-mmacosx-version-min=13.5','-Os','-fobjc-arc',
                            '-fblocks','-framework','AppKit','-framework','WebKit',
                            '-framework','EventKit','-framework','UniformTypeIdentifiers','-framework','Foundation',root/'mac/main.m','-o',exe],check=True)
        else:
            compile_host(arch, work / 'Headquarters')
            (work / 'Headquarters').rename(exe)
        icon = work / 'Headquarters.icns'
        subprocess.run(['node',root / 'mac/icon.mjs',icon], cwd=root, check=True)
        resources = {name:content for name,content in files.items() if name.startswith(('dist/','licenses/'))
                     or (name.startswith('companion/') and name.count('/') == 1 and name.endswith('.mjs'))}
        # The app uses its own icon. WebKit's credentialless PWA manifest
        # request is inappropriate for the private window's session.
        resources['dist/index.html'] = b'\n'.join(line for line in resources['dist/index.html'].split(b'\n')
                                               if b'<link rel="manifest"' not in line)
        resources.update(runtime)
        resources['updater/update.mjs'] = files['mac/update.mjs']
        resources['updater/public.pem'] = files['mac/public.pem']
        resources['Headquarters.icns'] = icon.read_bytes()
        resources['Source/Headquarters.zip'] = portable.read_bytes()
        for name, content in resources.items():
            target = contents / 'Resources' / name
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(content)
            target.chmod(0o755 if name=='runtime/node' else 0o644)
        # Preserve the upstream Node binary including its own signature.
        if development:
            subprocess.run(['/usr/bin/codesign','--force','--sign','-',app],check=True)
            # Keep the app in the caller's scratch directory after cleanup.
            app.rename(output.parent / app.name)
            return
        subprocess.run([os.environ.get('RCODESIGN','rcodesign'),'sign','--shallow',app],check=True)
        with zipfile.ZipFile(output,'w') as z:
            for file in sorted(app.rglob('*')):
                if file.is_dir():
                    continue
                info = zipfile.ZipInfo(file.relative_to(work).as_posix(), date_time=(2026,12,14,0,0,0))
                info.create_system = 3
                info.external_attr = (0o100755 if file in (exe, contents/'Resources/runtime/node') else 0o100644) << 16
                z.writestr(info, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=5)
        validate_zip(output,arch,version,resources)
        if os.environ.get('HQ_UPDATE_KEY'):
            subprocess.run(['node', root / 'mac/sign.mjs', output, version, arch], cwd=root, check=True)
            validate_zip(output, arch, version, resources)
        print(output.name, output.stat().st_size, 'verified', arch, flush=True)
        return hashlib.sha256(output.read_bytes()).hexdigest() + '  ' + output.name
