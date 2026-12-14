"""Cross-link the Objective-C host using Zig Clang and LLVM's Mach-O linker.

The import lists describe public system symbols only. They are used to build
linker metadata, never shipped as libraries. No Apple SDK is redistributed.
"""
from pathlib import Path
import os
import subprocess

FRAMEWORKS = {
    "Foundation": ("C", """NSAppleScript NSArray NSBundle NSCalendar NSData NSDate NSDictionary NSFileHandle NSFileManager
        NSHTTPURLResponse NSJSONSerialization NSMapTable NSMutableArray NSMutableDictionary NSNumber NSOperationQueue
        NSPipe NSProcessInfo NSString NSTask NSThread
        NSTimer NSTimeZone NSURL NSURLRequest NSUUID NSUserDefaults""", ["_NSHomeDirectory", "_NSTemporaryDirectory",
            "_NSAppleScriptErrorNumber", "_NSCalendarIdentifierGregorian", "_NSURLIsDirectoryKey",
            "_NSURLIsRegularFileKey", "_NSURLIsSymbolicLinkKey", "_NSURLIsPackageKey",
            "_NSURLIsAliasFileKey", "_NSURLContentModificationDateKey", "_NSURLIsVolumeKey"]),
    "AppKit": ("C", """NSAlert NSApplication NSImageView NSMenu NSMenuItem NSOpenPanel
        NSProgressIndicator NSSavePanel NSScreen NSTextField NSView NSWindow NSWorkspace""", []),
    "WebKit": ("A", "WKContentWorld WKWebView WKWebViewConfiguration", []),
    "EventKit": ("A", "EKEventStore", []),
    "UniformTypeIdentifiers": ("A", "UTType", []),
    "CoreFoundation": ("A", "", ["___CFConstantStringClassReference"]),
}
OBJC = """_OBJC_CLASS_$_NSObject _OBJC_METACLASS_$_NSObject ___objc_personality_v0
    __objc_empty_cache _objc_alloc _objc_autoreleasePoolPop _objc_autoreleasePoolPush
    _objc_autoreleaseReturnValue _objc_copyWeak _objc_destroyWeak _objc_getProperty
    _objc_initWeak _objc_loadWeakRetained _objc_msgSend _objc_msgSendSuper2 _objc_msgSend_stret
    _objc_release _objc_retain _objc_retainAutoreleasedReturnValue _objc_setProperty_atomic
    _objc_setProperty_atomic_copy _objc_storeStrong _objc_unsafeClaimAutoreleasedReturnValue
    _objc_retainBlock _objc_retainAutoreleaseReturnValue _objc_storeWeak""".split()


def stub(file, install_name, symbols):
    targets = '[ arm64-macos, x86_64-macos ]'
    file.write_text(f"""--- !tapi-tbd
tbd-version: 4
targets: {targets}
install-name: '{install_name}'
exports:
  - targets: {targets}
    symbols: [ {', '.join(symbols)} ]
...
""")


def compile_host(arch, output):
    assert arch in ('arm64','x86_64')
    zig = Path(os.environ['ZIG']).resolve(strict=True)
    linker = os.environ['LD64']
    sdk = zig.parent / 'lib' / 'libc' / 'darwin'
    root = Path(__file__).resolve().parent
    work = output.parent
    obj = work / 'main.o'
    subprocess.run([zig, 'clang', '-target', f'{arch}-apple-macos13.5', '-fobjc-arc', '-fblocks',
                    '-std=gnu11', '-Os', '-fstack-protector-strong', '-Wall', '-Wextra',
                    '-Wno-unused-parameter', '-Werror', '-c', root / 'main.m', '-o', obj], check=True)
    libs = [sdk / 'libSystem.tbd', work / 'libobjc.tbd']
    stub(libs[-1], '/usr/lib/libobjc.A.dylib', OBJC)
    for name, (version, classes, extra) in FRAMEWORKS.items():
        libs.append(work / (name + '.tbd'))
        stub(libs[-1], f'/System/Library/Frameworks/{name}.framework/Versions/{version}/{name}',
             ['_OBJC_CLASS_$_' + cls for cls in classes.split()] + extra)
    subprocess.run([linker, '-arch', arch, '-platform_version', 'macos', '13.5', '14.5',
                    '-pie', '-dead_strip', '-adhoc_codesign', '-o', output, obj, *libs], check=True)
