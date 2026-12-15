// Native-only update channel. The page can request the bundled release
// source or a file chooser, then confirm a verified version. No URLs, paths,
// or verification tokens are accepted from or returned to the page.
#pragma once
#import "platform.h"
#import "calendar.h"

#if defined(__arm64__)
#define HQ_ARCH @"arm64"
#elif defined(__x86_64__)
#define HQ_ARCH @"x86_64"
#else
#error Unsupported Headquarters architecture
#endif

static NSString *hqInfo(NSString *key) {
    id value = [NSBundle.mainBundle objectForInfoDictionaryKey:key];
    return [value isKindOfClass:NSString.class] ? value : nil;
}

static BOOL hqUpdateFailed(void) {
    return [NSProcessInfo.processInfo.arguments containsObject:@"--hq-update-failed"];
}

static NSURL *hqReleasesURL(void) {
    NSString *value = hqInfo(@"HQReleasesURL");
    if (![value hasPrefix:@"https://github.com/"] || value.length > 256) return nil;
    NSArray<NSString *> *parts = [value componentsSeparatedByString:@"/"];
    if (parts.count != 6 || ![parts[5] isEqualToString:@"releases"]) return nil;
    for (NSUInteger i = 3; i <= 4; ++i) {
        NSString *part = parts[i];
        if (!part.length || [part isEqualToString:@"."] || [part isEqualToString:@".."]) return nil;
        for (NSUInteger j = 0; j < part.length; ++j) {
            unichar c = [part characterAtIndex:j];
            if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                  c == '-' || (i == 4 && (c == '.' || c == '_')))) return nil;
        }
    }
    NSURL *url = [NSURL URLWithString:value];
    if (![url.scheme isEqualToString:@"https"] || ![url.host isEqualToString:@"github.com"] ||
        url.user || url.password) return nil;
    return url;
}

static BOOL hqValidVersion(NSString *value) {
    if (![value isKindOfClass:NSString.class] || value.length > 32) return NO;
    NSArray<NSString *> *parts = [value componentsSeparatedByString:@"."];
    if (parts.count != 3) return NO;
    for (NSUInteger i = 0; i < 3; ++i) {
        NSString *part = parts[i];
        if (!part.length || part.length > 9 || (part.length > 1 && [part hasPrefix:@"0"])) return NO;
        for (NSUInteger j = 0; j < part.length; ++j) {
            unichar c = [part characterAtIndex:j];
            if (c < '0' || c > '9') return NO;
        }
    }
    return YES;
}

static BOOL hqValidToken(NSString *value) {
    if (![value isKindOfClass:NSString.class] || value.length != 64) return NO;
    for (NSUInteger i = 0; i < value.length; ++i) {
        unichar c = [value characterAtIndex:i];
        if (!((c >= 'a' && c <= 'f') || (c >= '0' && c <= '9'))) return NO;
    }
    return YES;
}

static NSDictionary *hqUpdateInfo(void) {
    NSNumber *hasReleases = [NSNumber numberWithBool:hqReleasesURL() != nil];
    return @{@"version": hqInfo(@"CFBundleShortVersionString") ?: @"",
             @"build": hqInfo(@"CFBundleVersion") ?: @"", @"arch": HQ_ARCH,
             @"releases": hasReleases, @"autoUpdate": hasReleases};
}

// Read exactly one bounded JSON line, off the main thread. The installer
// remains alive after its ready message to wait for the original PID to exit.
static NSDictionary *hqUpdateResponse(NSFileHandle *pipe) {
    char buffer[512];
    for (NSUInteger i = 0; i < sizeof buffer; ++i) {
        if (read(pipe.fileDescriptor, buffer + i, 1) != 1) return nil;
        if (buffer[i] == '\n') {
            NSData *data = [NSData dataWithBytes:buffer length:i];
            id result = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
            return [result isKindOfClass:NSDictionary.class] ? result : nil;
        }
        if (buffer[i] < ' ' || buffer[i] > '~') return nil;
    }
    return nil;
}

typedef BOOL (^HQCurrentDocument)(void);
@interface HQUpdate : NSObject
@property(copy) NSString *path;
@property(copy) NSString *token;
@property(copy) NSString *version;
@property(strong) NSTask *helper;
@property(strong) NSTimer *deadline;
@property(strong) NSURL *downloadDirectory;
@property BOOL confirming;
- (void)cancel;
- (BOOL)cancelDownload;
- (void)download:(HQCurrentDocument)current reply:(HQImportReply)reply;
- (void)choose:(NSWindow *)window current:(HQCurrentDocument)current reply:(HQImportReply)reply;
- (void)install:(NSString *)version window:(NSWindow *)window current:(HQCurrentDocument)current reply:(HQImportReply)reply;
@end

@implementation HQUpdate
- (void)cancel {
    [self.deadline invalidate];
    self.deadline = nil;
    if (self.helper.running) [self.helper terminate];
    self.helper = nil;
    // This directory is set only after our own exclusive mkdir succeeds.
    // Never remove a ZIP or parent directory selected through NSOpenPanel.
    if (self.downloadDirectory) {
        [NSFileManager.defaultManager removeItemAtURL:self.downloadDirectory error:NULL];
        self.downloadDirectory = nil;
    }
    self.confirming = NO;
    self.path = nil;
    self.version = nil;
    self.token = nil;
}

- (BOOL)cancelDownload {
    if (!self.downloadDirectory || self.confirming) return NO;
    [self cancel];
    return YES;
}

- (void)run:(BOOL)install releases:(NSURL *)releases current:(HQCurrentDocument)current reply:(HQImportReply)reply {
    NSBundle *bundle = NSBundle.mainBundle;
    NSURL *resources = bundle.resourceURL;
    NSString *script = [resources URLByAppendingPathComponent:@"updater/update.mjs"].path;
    NSString *version = hqInfo(@"CFBundleShortVersionString");
    NSString *app = bundle.bundleURL.path;
    if (!script || !app || !self.path || !hqValidVersion(version) || !current()) {
        [self cancel];
        reply(nil, @"unavailable");
        return;
    }
    NSTask *task = [NSTask new];
    task.executableURL = [resources URLByAppendingPathComponent:@"runtime/node"];
    if (install) {
        task.arguments = @[script, @"install", self.path, app, version, HQ_ARCH, self.token, self.version,
                           [NSString stringWithFormat:@"%d", getpid()]];
    } else if (releases) {
        task.arguments = @[script, @"download", self.path, app, version, HQ_ARCH, releases.absoluteString];
    } else {
        task.arguments = @[script, @"check", self.path, app, version, HQ_ARCH];
    }
    task.environment = @{@"HOME": NSHomeDirectory(), @"TMPDIR": NSTemporaryDirectory(),
                         @"PATH": @"/usr/bin:/bin:/usr/sbin:/sbin"};
    NSPipe *output = [NSPipe pipe];
    task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    task.standardOutput = output;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:NULL]) {
        [self cancel];
        reply(nil, @"unavailable");
        return;
    }
    self.helper = task;
    self.deadline = [NSTimer scheduledTimerWithTimeInterval:(releases ? 180 : 90) repeats:NO block:^(NSTimer *timer) {
        if (self.helper != task || self.deadline != timer) return;
        [self cancel];
        reply(nil, releases ? @"network" : @"unavailable");
    }];
    NSFileHandle *reader = output.fileHandleForReading;
    [NSThread detachNewThreadWithBlock:^{
        @autoreleasepool {
            NSDictionary *result = hqUpdateResponse(reader);
            [NSOperationQueue.mainQueue addOperationWithBlock:^{
                if (self.helper != task) return; // cancelled, timed out or old document
                [self.deadline invalidate];
                self.deadline = nil;
                NSString *error = result[@"error"];
                if (!current() || !result || error) {
                    [self cancel];
                    NSArray *known = @[@"current", @"older", @"invalid", @"architecture", @"location",
                                       @"unavailable", @"busy", @"network", @"installed", @"replace",
                                       @"readonly", @"mounted", @"temporaryApp", @"outside", @"name", @"temporary"];
                    reply(nil, [error isKindOfClass:NSString.class] && [known containsObject:error]
                               ? error : @"unavailable");
                    return;
                }
                if (install) {
                    NSNumber *ready = result[@"ready"];
                    if (result.count != 1 || ![ready isKindOfClass:NSNumber.class] ||
                        !ready.boolValue || !task.running) {
                        [self cancel];
                        reply(nil, @"unavailable");
                        return;
                    }
                    // Consent and a second full verification both succeeded.
                    // Detach the installer before applicationWillTerminate
                    // tears down the companion and the page's import bridge.
                    self.helper = nil;
                    [self cancel];
                    reply(@{@"installing": [NSNumber numberWithBool:YES]}, nil);
                    return;
                }
                NSString *candidate = result[@"version"];
                NSString *token = result[@"token"];
                if (result.count != 2 || !hqValidVersion(candidate) || !hqValidToken(token) ||
                    [candidate compare:version options:NSNumericSearch] != NSOrderedDescending) {
                    [self cancel];
                    reply(nil, @"invalid");
                    return;
                }
                self.helper = nil;
                self.version = candidate;
                self.token = token;
                reply(@{@"version": candidate}, nil);
            }];
        }
    }];
}

- (void)download:(HQCurrentDocument)current reply:(HQImportReply)reply {
    [self cancel];
    NSURL *releases = hqReleasesURL();
    NSString *base = NSTemporaryDirectory();
    if (!releases || !current()) { reply(nil, @"unavailable"); return; }
    if (![base hasPrefix:@"/"]) { reply(nil, @"temporary"); return; }
    NSURL *temp = [NSURL fileURLWithPath:base isDirectory:YES];
    NSString *name = [@"HeadquartersUpdate-" stringByAppendingString:NSUUID.UUID.UUIDString];
    NSURL *directory = [temp URLByAppendingPathComponent:name];
    const char *path = directory.fileSystemRepresentation;
    if (!path || mkdir(path, 0700) != 0) { reply(nil, @"temporary"); return; }
    self.downloadDirectory = directory;
    self.path = [directory URLByAppendingPathComponent:@"Update.zip"].path;
    [self run:NO releases:releases current:current reply:reply];
}

- (void)choose:(NSWindow *)window current:(HQCurrentDocument)current reply:(HQImportReply)reply {
    [self cancel];
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.title = @"Choose a Headquarters update";
    panel.prompt = @"Verify";
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = NO;
    panel.resolvesAliases = NO;
    UTType *zipType = [UTType typeWithFilenameExtension:@"zip"];
    if (!zipType) { reply(nil, @"unavailable"); return; }
    panel.allowedContentTypes = @[zipType];
    panel.directoryURL = [NSFileManager.defaultManager URLsForDirectory:NSDownloadsDirectory
                                                              inDomains:NSUserDomainMask].firstObject;
    [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse code) {
        if (code != NSModalResponseOK || !current()) { reply(nil, @"cancelled"); return; }
        NSURL *zip = panel.URL;
        if (!zip.fileURL || ![zip.path hasPrefix:@"/"] || ![zip.pathExtension.lowercaseString isEqualToString:@"zip"]) {
            reply(nil, @"invalid");
            return;
        }
        self.path = zip.path;
        [self run:NO releases:nil current:current reply:reply];
    }];
}

- (void)install:(NSString *)version window:(NSWindow *)window current:(HQCurrentDocument)current reply:(HQImportReply)reply {
    if (!self.path || !self.token || ![self.version isEqualToString:version]) {
        [self cancel];
        reply(nil, @"invalid");
        return;
    }
    self.confirming = YES;
    NSAlert *confirm = [NSAlert new];
    confirm.messageText = [NSString stringWithFormat:@"Install Headquarters %@?", self.version];
    confirm.informativeText = [NSString stringWithFormat:
        @"Verified update from %@ to %@. Headquarters will quit and reopen. Your saved workspace will stay on this Mac. Save any unfinished work before continuing.",
        hqInfo(@"CFBundleShortVersionString"), self.version];
    [confirm addButtonWithTitle:@"Install and Reopen"];
    [confirm addButtonWithTitle:@"Cancel"].keyEquivalent = @"\033";
    [confirm beginSheetModalForWindow:window completionHandler:^(NSModalResponse code) {
        if (code != NSAlertFirstButtonReturn || !current()) {
            [self cancel];
            reply(nil, @"cancelled");
            return;
        }
        [self run:YES releases:nil current:current reply:reply];
    }];
}
@end
