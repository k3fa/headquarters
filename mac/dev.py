"""Build a distinct development app on a Mac with its installed Node runtime."""
from pathlib import Path
import json
import os
import subprocess
import tempfile
from .bundle import make_app
from scripts.release import ROOT, built_files, reviewed_sources

def main():
    if os.uname().sysname != 'Darwin':
        raise SystemExit('Native development requires macOS.')
    node = subprocess.check_output(['node','-p','process.execPath'], text=True).strip()
    arch = subprocess.check_output(['node','-p','process.arch'], text=True).strip()
    if arch not in ('arm64', 'x64'):
        raise SystemExit('Use an Apple silicon or Intel Node.js installation.')
    files = reviewed_sources(ROOT)
    files.update(built_files(ROOT,ROOT/'dist',files))
    output = ROOT / '.mac-build'
    output.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as scratch:
        work = Path(scratch)
        make_app(work / 'Headquarters.zip', 'arm64' if arch == 'arm64' else 'x86_64',
                 json.loads(files['package.json'])['version'], {'runtime/node':Path(node).read_bytes()},
                 files, ROOT/'dist/Headquarters.zip', ROOT, development=True)
        target = output/'Headquarters.app'
        if target.exists():
            target.rename(work/'previous.app')
        try:
            (work/'Headquarters.app').rename(target)
        except OSError:
            if (work/'previous.app').exists():
                (work/'previous.app').rename(target)
            raise

if __name__ == '__main__':
    main()
