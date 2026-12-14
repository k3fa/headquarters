// Headquarters desktop host. The WebKit view and the app's private companion
// share a lifetime. Only fixed, app-bound requests reach the Mac adapters.
#import "platform.h"

#define ROOT @"http://127.0.0.1:4317/"

static BOOL isWorkspace(NSURL *url) {
    return [url.absoluteString hasPrefix:ROOT] && [url.path isEqualToString:@"/"];
}

#import "native.h"

// A boot URL and a one-time external sign-in handoff are distinct capabilities.
// Enforce exact length and alphabet, including the absence of query/fragment.
static BOOL isCapability(NSString *url, NSString *prefix) {
    if (![url hasPrefix:prefix] || url.length != prefix.length + 43) return NO;
    for (NSUInteger i = prefix.length; i < url.length; ++i) {
        unichar c = [url characterAtIndex:i];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
              (c >= '0' && c <= '9') || c == '-' || c == '_')) return NO;
    }
    return YES;
}

static NSString *firstLine(NSFileHandle *pipe) {
    char line[96];
    for (NSUInteger i = 0; i < sizeof line; ++i) {
        if (read(pipe.fileDescriptor, line + i, 1) != 1) return nil;
        if (line[i] == '\n') {
            line[i] = 0;
            return [NSString stringWithUTF8String:line];
        }
        if (line[i] < '!' || line[i] > '~') return nil;
    }
    return nil;
}

static NSAlert *alert(NSString *message, NSString *detail) {
    NSAlert *result = [NSAlert new];
    result.messageText = message;
    result.informativeText = detail;
    return result;
}

static void saveError(void) {
    [alert(@"Couldn’t save this file", @"Choose a different location and try exporting again.") runModal];
}

// The suggested filename originates in web content. Never use it as a path.
static NSString *exportName(NSString *name, NSString *type) {
    NSString *ext = name.pathExtension;
    BOOL allowed = [ext isEqualToString:@"json"] || [ext isEqualToString:@"ics"] || [ext isEqualToString:@"md"];
    if (allowed && name.length <= 128 && ![name hasPrefix:@"."]) {
        for (NSUInteger i = 0; i < name.length; ++i) {
            unichar c = [name characterAtIndex:i];
            if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                  (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.')) {
                allowed = NO;
                break;
            }
        }
        if (allowed) return name;
    }
    if ([type isEqualToString:@"text/calendar"]) return @"Headquarters.ics";
    if ([type isEqualToString:@"text/markdown"]) return @"Headquarters.md";
    return @"Headquarters.json";
}

// WKDownload requires a nonexistent destination. Stage accepted transfers in
// the user's temporary directory, then honor the Save panel's overwrite choice
// only once WebKit has supplied all bytes.
@interface Export : NSObject
@property(strong) NSURL *scratch;
@property(strong) NSURL *destination;
@end
@implementation Export
- (void)dealloc {
    if (_scratch) [[NSFileManager defaultManager] removeItemAtURL:_scratch error:NULL];
}
@end

@interface Headquarters : NSObject <NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate>
@property(strong) NSWindow *window;
@property(strong) WKWebView *page;
@property(strong) HQNativeImports *imports;
@property(strong) NSTask *child;
@property(strong) NSFileHandle *lifetime;
@property(strong) NSTimer *deadline;
@property(copy) NSString *entry;
@property BOOL waiting;
@property BOOL stopping;
@property(strong) NSMapTable<WKDownload *, Export *> *exports;
@end

static NSMenu *submenu(NSMenu *parent, NSString *name) {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:name];
    [parent addItemWithTitle:name action:NULL keyEquivalent:@""].submenu = menu;
    return menu;
}

@implementation Headquarters
- (void)installMenus:(NSApplication *)app {
    NSMenu *bar = [[NSMenu alloc] initWithTitle:@""];
    NSMenu *items = submenu(bar, @"Headquarters");
    [items addItemWithTitle:@"About Headquarters" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [items addItemWithTitle:(hqReleasesURL() ? @"Check for Updates…" : @"Update Headquarters…") action:@selector(showUpdates:) keyEquivalent:@""].target = self;
    [items addItem:NSMenuItem.separatorItem];
    [items addItemWithTitle:@"Settings…" action:@selector(showSettings:) keyEquivalent:@","].target = self;
    [items addItem:NSMenuItem.separatorItem];
    [items addItemWithTitle:@"Hide Headquarters" action:@selector(hide:) keyEquivalent:@"h"];
    [items addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [items addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [items addItem:NSMenuItem.separatorItem];
    [items addItemWithTitle:@"Quit Headquarters" action:@selector(terminate:) keyEquivalent:@"q"];
    NSMenu *file = submenu(bar, @"File");
    [file addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    NSMenu *edit = submenu(bar, @"Edit");
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [edit addItem:NSMenuItem.separatorItem];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    NSMenu *view = submenu(bar, @"View");
    [view addItemWithTitle:@"Enter Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"]
        .keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagControl;
    NSMenu *windows = submenu(bar, @"Window");
    [windows addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [windows addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [windows addItem:NSMenuItem.separatorItem];
    [windows addItemWithTitle:@"Bring All to Front" action:@selector(arrangeInFront:) keyEquivalent:@""];
    app.mainMenu = bar;
    app.windowsMenu = windows;
}

- (void)showUpdates:(id)sender {
    if (!self.imports.document || !self.child.running || !isWorkspace(self.page.URL)) return;
    [self.window makeKeyAndOrderFront:self];
    [self.page evaluateJavaScript:(hqReleasesURL() ? @"window.dispatchEvent(new Event('hq:check-updates'))" :
                                  @"window.dispatchEvent(new Event('hq:updates'))") completionHandler:nil];
}

- (void)showSettings:(id)sender {
    if (!isWorkspace(self.page.URL)) return;
    [self.window makeKeyAndOrderFront:self];
    [self.page evaluateJavaScript:@"window.dispatchEvent(new Event('hq:settings'))" completionHandler:nil];
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSApplication *app = NSApplication.sharedApplication;
    [self installMenus:app];
    NSSize visible = NSScreen.mainScreen.visibleFrame.size;
    CGFloat width = 0.9 * visible.width, height = 0.9 * visible.height;
    NSRect frame = NSMakeRect(0, 0, width < 1280 ? width : 1280, height < 846 ? height : 846);
    self.window = [[NSWindow alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                  NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"Headquarters";
    self.window.releasedWhenClosed = NO;
    self.window.minSize = NSMakeSize(720, 520);
    self.window.collectionBehavior = NSWindowCollectionBehaviorFullScreenPrimary;
    [self.window center];
    [self.window setFrameAutosaveName:@"HeadquartersMain"];
    self.exports = [NSMapTable strongToStrongObjectsMapTable];
    [self.window makeKeyAndOrderFront:self];
    [app activateIgnoringOtherApps:YES];
    [self start];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)application hasVisibleWindows:(BOOL)visible {
    [self.window makeKeyAndOrderFront:self];
    return NO;
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    self.stopping = YES;
    [self stop];
}

- (void)stop {
    [self.deadline invalidate];
    self.deadline = nil;
    self.entry = nil;
    [self.imports reset];
    [self.page.configuration.userContentController removeScriptMessageHandlerForName:@"hqImport"
                                                                        contentWorld:WKContentWorld.pageWorld];
    self.imports = nil;
    self.page.navigationDelegate = nil;
    self.page.UIDelegate = nil;
    [self.page stopLoading];
    self.page = nil;
    [self.exports removeAllObjects];
    NSTask *child = self.child;
    self.child = nil;
    [self.lifetime closeAndReturnError:NULL];
    self.lifetime = nil;
    if (child.running) [child terminate];
}

- (void)startupFailed:(BOOL)busy {
    if (self.stopping || !self.child) return;
    [self stop];
    NSAlert *problem = busy
        ? alert(@"Headquarters can’t open yet", @"Another app is using the local port Headquarters needs. Close any other copy of Headquarters, then try again.")
        : alert(@"Headquarters couldn’t start", @"Quit and reopen Headquarters. If this continues, reinstall the app from the original download.");
    [problem addButtonWithTitle:@"Try Again"];
    [problem addButtonWithTitle:@"Quit"];
    if ([problem runModal] == NSAlertFirstButtonReturn) [self start];
    else [NSApplication.sharedApplication terminate:self];
}

- (void)showOpening {
    NSRect frame = self.window.contentView.bounds;
    NSView *content = [[NSView alloc] initWithFrame:frame];
    self.window.contentView = content;
    NSView *center = [[NSView alloc] initWithFrame:
        NSMakeRect((frame.size.width-280)/2, (frame.size.height-150)/2, 280, 150)];
    center.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
    [content addSubview:center];
    NSImageView *icon = [[NSImageView alloc] initWithFrame:NSMakeRect(108,86,64,64)];
    icon.image = NSApplication.sharedApplication.applicationIconImage;
    [center addSubview:icon];
    NSProgressIndicator *spinner = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(124,37,32,32)];
    spinner.style = NSProgressIndicatorStyleSpinning;
    spinner.indeterminate = YES;
    [center addSubview:spinner];
    [spinner startAnimation:self];
    NSTextField *caption = [NSTextField labelWithString:@"Opening Headquarters…"];
    caption.alignment = NSTextAlignmentCenter;
    caption.frame = NSMakeRect(0,0,280,24);
    [center addSubview:caption];
}

- (void)start {
    [self showOpening];
    NSURL *resources = NSBundle.mainBundle.resourceURL;
    NSTask *task = [NSTask new];
    self.child = task;
    self.waiting = YES;
    task.executableURL = [resources URLByAppendingPathComponent:@"runtime/node"];
    task.arguments = @[[resources URLByAppendingPathComponent:@"companion/desktop.mjs"].path];
    // Do not inherit NODE_OPTIONS, search paths or shell-specific settings.
    task.environment = @{@"HOME": NSHomeDirectory(), @"TMPDIR": NSTemporaryDirectory(),
                         @"PATH": @"/usr/bin:/bin:/usr/sbin:/sbin"};
    NSPipe *input = [NSPipe pipe], *output = [NSPipe pipe];
    self.lifetime = input.fileHandleForWriting;
    task.standardInput = input;
    task.standardOutput = output;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    __weak Headquarters *owner = self;
    task.terminationHandler = ^(NSTask *finished) {
        [NSOperationQueue.mainQueue addOperationWithBlock:^{
            Headquarters *app = owner;
            // On startup the line reader distinguishes a busy port from EOF.
            if (app.child == finished && !app.waiting) [app startupFailed:NO];
        }];
    };
    if (![task launchAndReturnError:NULL]) {
        [self startupFailed:NO];
        return;
    }
    self.deadline = [NSTimer scheduledTimerWithTimeInterval:30 repeats:NO block:^(NSTimer *timer) {
        if (owner.deadline == timer && owner.child == task) [owner startupFailed:NO];
    }];
    NSFileHandle *reader = output.fileHandleForReading;
    [NSThread detachNewThreadWithBlock:^{
        @autoreleasepool {
            NSString *line = firstLine(reader);
            [NSOperationQueue.mainQueue addOperationWithBlock:^{
                if (owner.child == task) [owner attach:line];
            }];
        }
    }];
}

- (void)attach:(NSString *)line {
    self.waiting = NO;
    if (!self.child.running || !isCapability(line, ROOT @"desktop/")) {
        [self startupFailed:[line isEqualToString:@"BUSY"]];
        return;
    }
    self.entry = line;
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.applicationNameForUserAgent = @"HeadquartersMac/1";
    self.imports = [HQNativeImports new];
    self.imports.child = self.child;
    [configuration.userContentController addScriptMessageHandlerWithReply:self.imports
        contentWorld:WKContentWorld.pageWorld name:@"hqImport"];
    self.page = [[WKWebView alloc] initWithFrame:self.window.contentView.bounds configuration:configuration];
    self.imports.view = self.page;
    self.page.UIDelegate = self;
    self.page.navigationDelegate = self;
    [self.page loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:line]]];
}

- (void)webView:(WKWebView *)view didStartProvisionalNavigation:(WKNavigation *)navigation {
    if (self.page == view) [self.imports reset];
}

- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    if (self.page != view || !isWorkspace(view.URL)) return;
    if (!self.imports.document) self.imports.document = [NSObject new];
    if (!self.entry) return;
    [self.deadline invalidate];
    self.deadline = nil;
    self.entry = nil;
    self.window.contentView = view;
    [self.window makeFirstResponder:view];
    if (hqUpdateFailed()) {
        NSAlert *failure = alert(@"Headquarters couldn’t finish updating",
            [NSString stringWithFormat:@"Version %@ reopened. Your saved workspace is still here. Download a fresh update ZIP and try again.",
                hqInfo(@"CFBundleShortVersionString")]);
        [failure addButtonWithTitle:@"OK"];
        [failure beginSheetModalForWindow:self.window completionHandler:nil];
    }
}

- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (view == self.page && self.entry && error.code != NSURLErrorCancelled) [self startupFailed:NO];
}

- (void)webView:(WKWebView *)view didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (view == self.page && self.entry && error.code != NSURLErrorCancelled) [self startupFailed:NO];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    if (view == self.page) [self startupFailed:NO];
}

- (void)openExternal:(WKNavigationAction *)action {
    if (!action.sourceFrame.mainFrame || !isWorkspace(self.page.URL) || !self.child.running) return;
    NSURL *url = action.request.URL;
    if ([url.absoluteString hasPrefix:ROOT]) {
        // Only a narrowly scoped, one-use handoff can leave the local origin.
        if (!isCapability(url.absoluteString, ROOT @"desktop/open/")) return;
    } else {
        if (action.navigationType != WKNavigationTypeLinkActivated ||
            !([url.scheme isEqualToString:@"https"] || [url.scheme isEqualToString:@"http"]) ||
            !url.host.length || url.user || url.password) return;
    }
    if (![NSWorkspace.sharedWorkspace openURL:url]) {
        [alert(@"Couldn’t open the browser", @"Check your default browser and try again.") runModal];
    }
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
        decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    if (view != self.page || !self.child.running) {
        decide(WKNavigationActionPolicyCancel);
    } else if (action.shouldPerformDownload && action.sourceFrame.mainFrame && isWorkspace(view.URL)
               && [url.absoluteString hasPrefix:@"blob:" ROOT]) {
        decide(WKNavigationActionPolicyDownload);
    } else if (action.targetFrame.mainFrame &&
               (isWorkspace(url) || (self.entry && [url.absoluteString isEqualToString:self.entry]))) {
        decide(WKNavigationActionPolicyAllow);
    } else {
        decide(WKNavigationActionPolicyCancel);
        [self openExternal:action];
    }
}

- (WKWebView *)webView:(WKWebView *)view createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
        forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (view == self.page) [self openExternal:action];
    return nil;
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationResponse:(WKNavigationResponse *)navigation
        decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    NSURLResponse *response = navigation.response;
    BOOL accepted = view == self.page && navigation.forMainFrame && isWorkspace(response.URL) &&
        [response isKindOfClass:NSHTTPURLResponse.class] &&
        ((NSHTTPURLResponse *)response).statusCode == 200 && [response.MIMEType isEqualToString:@"text/html"];
    decide(accepted ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
    if (!accepted && view == self.page && self.entry) [self startupFailed:NO];
}

- (void)webView:(WKWebView *)view runJavaScriptConfirmPanelWithMessage:(NSString *)message
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))complete {
    if (view != self.page || !frame.mainFrame || !isWorkspace(view.URL)) {
        complete(NO);
        return;
    }
    NSAlert *question = alert(@"Headquarters", message);
    [question addButtonWithTitle:@"OK"];
    [question addButtonWithTitle:@"Cancel"];
    complete([question runModal] == NSAlertFirstButtonReturn);
}

- (void)webView:(WKWebView *)view runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
        initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))complete {
    if (view != self.page || !frame.mainFrame || !isWorkspace(view.URL)) {
        complete(nil);
        return;
    }
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse code) {
        complete(code == NSModalResponseOK && self.page == view ? panel.URLs : nil);
    }];
}

- (void)webView:(WKWebView *)view navigationAction:(WKNavigationAction *)action
        didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}

- (void)download:(WKDownload *)download willPerformHTTPRedirection:(NSHTTPURLResponse *)response
        newRequest:(NSURLRequest *)request decisionHandler:(void (^)(WKDownloadRedirectPolicy))decide {
    decide(WKDownloadRedirectPolicyCancel);
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
        suggestedFilename:(NSString *)suggestion completionHandler:(void (^)(NSURL *))complete {
    WKWebView *source = self.page;
    if (!source || !isWorkspace(source.URL)) {
        complete(nil);
        return;
    }
    NSSavePanel *panel = [NSSavePanel savePanel];
    panel.nameFieldStringValue = exportName(suggestion, response.MIMEType);
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse code) {
        if (code != NSModalResponseOK || !panel.URL || source != self.page) {
            complete(nil);
            return;
        }
        Export *transfer = [Export new];
        transfer.destination = panel.URL;
        NSURL *temp = [NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES];
        transfer.scratch = [temp URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
        [self.exports setObject:transfer forKey:download];
        complete(transfer.scratch);
    }];
}

- (void)downloadDidFinish:(WKDownload *)download {
    Export *transfer = [self.exports objectForKey:download];
    if (!transfer) return;
    NSData *data = [NSData dataWithContentsOfURL:transfer.scratch];
    if (![data writeToURL:transfer.destination atomically:YES]) saveError();
    [self.exports removeObjectForKey:download];
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
    if (self.stopping || ![self.exports objectForKey:download]) return;
    [self.exports removeObjectForKey:download];
    saveError();
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        __attribute__((objc_precise_lifetime)) Headquarters *host = [Headquarters new];
        app.delegate = host;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        [app run];
    }
    return 0;
}
