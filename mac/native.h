// Only the authenticated local document can request native previews or
// updates. No command, URL, script or local path comes from web content.
#pragma once
#import "calendar.h"
#import "calendarSync.h"
#import "driveSync.h"
#import "mail.h"
#import "mailSync.h"
#import "update.h"

@interface HQNativeImports : NSObject <WKScriptMessageHandlerWithReply>
@property(weak) WKWebView *view;
@property(weak) NSTask *child;
@property(strong) NSObject *document;
@property(strong) EKEventStore *calendarStore;
@property(strong) HQUpdate *updater;
@property(copy) HQImportReply updateReply;
@property(copy) NSArray *listed;
@property(strong) NSMutableDictionary *calendarPages, *drivePages;
@property(strong) NSObject *request;
@property(copy) HQImportReply sourceReply;
@property(strong) NSTimer *pageDeadline;
@property BOOL readingPage;
@property(readonly) BOOL busy;
@end

@implementation HQNativeImports
- (BOOL)busy {
    return self.updateReply || self.sourceReply;
}

- (void)reset {
    self.document = nil;
    HQImportReply pendingUpdate = self.updateReply;
    HQImportReply pendingSource = self.sourceReply;
    self.updateReply = nil;
    self.sourceReply = nil;
    self.request = nil;
    [self.pageDeadline invalidate];
    self.pageDeadline = nil;
    self.calendarPages = nil;
    self.drivePages = nil;
    hqResetMail();
    [self.updater cancel];
    self.updater = nil;
    self.calendarStore = nil;
    self.listed = nil;
    self.readingPage = NO;
    // Both an account read and an update can be in flight on teardown.
    // Settle each original promise once and ignore subsequent callbacks.
    if (pendingUpdate) pendingUpdate(nil, @"unavailable");
    if (pendingSource) pendingSource(nil, @"unavailable");
}

- (BOOL)authorized:(WKScriptMessage *)message controller:(WKUserContentController *)controller {
    WKWebView *view = self.view;
    WKFrameInfo *frame = message.frameInfo;
    // A WKFrameInfo request can describe an earlier request in the redirect
    // chain. Check the frame’s committed security origin and current document
    // instead, after this host accepted the response and finished loading it.
    WKSecurityOrigin *origin = frame.securityOrigin;
    return self.document && self.child.running && view.window.visible &&
        view == message.webView && controller == view.configuration.userContentController &&
        message.world == WKContentWorld.pageWorld && [message.name isEqualToString:@"hqImport"] &&
        frame.mainFrame && [origin.protocol isEqualToString:@"http"] &&
        [origin.host isEqualToString:@"127.0.0.1"] && origin.port == 4317 &&
        isWorkspace(view.URL);
}

- (void)userContentController:(WKUserContentController *)controller
       didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(HQImportReply)reply {
    if (![self authorized:message controller:controller]) { reply(nil, @"unavailable"); return; }
    if (![message.body isKindOfClass:NSDictionary.class]) { reply(nil, @"invalid"); return; }
    NSDictionary *input = message.body;
    NSString *action = input[@"action"];
    if (![action isKindOfClass:NSString.class]) { reply(nil, @"invalid"); return; }
    if ([action isEqualToString:@"updateInfo"] && input.count == 1) {
        reply(hqUpdateInfo(), nil);
        return;
    }
    if ([action isEqualToString:@"cancelUpdate"] && input.count == 1) {
        BOOL cancelled = [self.updater cancelDownload];
        if (cancelled) {
            HQImportReply pending = self.updateReply;
            self.updateReply = nil;
            self.updater = nil;
            if (pending) pending(nil, @"cancelled");
        }
        reply(@{@"cancelled": [NSNumber numberWithBool:cancelled]}, nil);
        return;
    }
    // Revoking a bookmark must also work while a page read is in flight.
    // Detach its cursor map without mutating a worker's dictionary. Finishing
    // workers cannot restore the bookmark or deliver a page to a removed ID.
    if (self.busy && [action isEqualToString:@"forgetFolder"] && input.count == 2 &&
        hqValidToken(input[@"accountId"])) {
        self.drivePages = nil;
        hqForgetFolder(nil, input[@"accountId"], reply);
        return;
    }
    BOOL choose = [action isEqualToString:@"chooseUpdate"] && input.count == 1;
    BOOL download = [action isEqualToString:@"downloadUpdate"] && input.count == 1;
    BOOL releases = [action isEqualToString:@"releases"] && input.count == 1;
    BOOL install = [action isEqualToString:@"installUpdate"] && input.count == 2 &&
        hqValidVersion(input[@"version"]);
    // An existing background page may finish independently. Wait for any
    // manual picker or permission flow before opening the update sheet.
    BOOL update = choose || download || install || releases;
    if (self.updateReply || (self.sourceReply && !(self.readingPage && update))) {
        reply(nil, @"busy");
        return;
    }
    if ([action isEqualToString:@"internetAccounts"] && input.count == 1) {
        // Only this fixed pane can be opened. Account login takes place in
        // System Settings, and no account credentials are returned to us.
        NSURL *pane = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.Internet-Accounts-Settings.extension"];
        if ([NSWorkspace.sharedWorkspace openURL:pane]) reply(@{@"opened": [NSNumber numberWithBool:YES]}, nil);
        else reply(nil, @"unavailable");
        return;
    }
    if (releases) {
        NSURL *url = hqReleasesURL();
        if (url && [NSWorkspace.sharedWorkspace openURL:url]) {
            reply(@{@"opened": [NSNumber numberWithBool:YES]}, nil);
        } else {
            reply(nil, @"unavailable");
        }
        return;
    }
    if (choose || download || install) {
        if (choose || download) {
            [self.updater cancel];
            self.updater = [HQUpdate new];
        }
        HQUpdate *updater = self.updater;
        if (!updater) { reply(nil, @"invalid"); return; }
        self.updateReply = reply;
        NSObject *origin = self.document;
        HQCurrentDocument current = ^BOOL{
            return updater == self.updater && origin == self.document && [self authorized:message controller:controller];
        };
        // All updater replies (including helper completion) run on the main
        // thread. Quit only once the consented installer has reported ready.
        HQImportReply completed = ^(id result, NSString *error) {
            if (updater != self.updater || origin != self.document || !self.updateReply) return;
            HQImportReply pending = self.updateReply;
            self.updateReply = nil;
            if (error || install) self.updater = nil;
            pending(result, error);
            if (install && result && !error) [NSApplication.sharedApplication terminate:nil];
        };
        if (download) [updater download:current reply:completed];
        else if (choose) [updater choose:self.view.window current:current reply:completed];
        else [updater install:input[@"version"] window:self.view.window current:current reply:completed];
        return;
    }

    BOOL mail = [action isEqualToString:@"mail"] && input.count == 1;
    BOOL calendars = [action isEqualToString:@"calendars"] && input.count == 1;
    BOOL events = [action isEqualToString:@"events"] && input.count == 2;
    NSString *key = input[@"calendarId"];
    BOOL calendarAccounts = [action isEqualToString:@"calendarAccounts"] && input.count == 1;
    BOOL mailAccounts = [action isEqualToString:@"mailAccounts"] && input.count == 1;
    BOOL driveFolder = [action isEqualToString:@"driveFolder"] && input.count == 1;
    NSString *account = input[@"accountId"], *cursor = input[@"cursor"];
    BOOL page = input.count == 3 && hqValidToken(account) &&
        [cursor isKindOfClass:NSString.class] && cursor.length <= 256;
    BOOL mailPage = page && [action isEqualToString:@"mailPage"];
    BOOL calendarPage = page && [action isEqualToString:@"calendarPage"];
    BOOL drivePage = page && [action isEqualToString:@"drivePage"];
    BOOL forgetFolder = [action isEqualToString:@"forgetFolder"] && input.count == 2 && hqValidToken(account);
    if (!(mail || calendars || events || calendarAccounts || mailAccounts || driveFolder || mailPage ||
          calendarPage || drivePage || forgetFolder) || (events &&
          (!hqValidToken(key) || ![self.listed containsObject:key]))) {
        reply(nil, @"invalid");
        return;
    }

    // WebKit replies belong to the requesting document. Do not deliver an
    // asynchronous result into a replacement page or restore stale choices.
    self.readingPage = mailPage || drivePage || calendarPage;
    NSObject *requestingDocument = self.document;
    NSObject *request = [NSObject new];
    self.request = request;
    self.sourceReply = reply;
    HQImportReply finish = ^(id result, NSString *error) {
        [NSOperationQueue.mainQueue addOperationWithBlock:^{
            if (requestingDocument != self.document || request != self.request) return;
            [self.pageDeadline invalidate];
            self.pageDeadline = nil;
            self.request = nil;
            HQImportReply pending = self.sourceReply;
            self.sourceReply = nil;
            self.readingPage = NO;
            if (![self authorized:message controller:controller]) { pending(nil, @"unavailable"); return; }
            if (calendars && result) {
                NSArray *rows = result[@"calendars"];
                NSMutableArray *ids = [NSMutableArray arrayWithCapacity:rows.count];
                for (NSUInteger i = 0; i < rows.count; ++i) [ids addObject:rows[i][@"id"]];
                self.listed = ids;
            }
            pending(result, error);
        }];
    };
    if (drivePage || calendarPage) {
        // A disconnected file provider or EventKit service must not block
        // the bridge. Detach the old worker's cursor map before retrying.
        self.pageDeadline = [NSTimer scheduledTimerWithTimeInterval:60 repeats:NO block:^(NSTimer *timer) {
            if (request != self.request || timer != self.pageDeadline) return;
            if (drivePage) self.drivePages = nil;
            else self.calendarPages = nil;
            finish(nil, @"timeout");
        }];
    }
    if (mailAccounts) {
        hqMailAccounts(finish);
    } else if (mailPage) {
        hqMailPage(account, cursor, finish);
    } else if (calendarAccounts) {
        hqCalendarAccounts(finish);
    } else if (calendarPage) {
        if (!self.calendarPages) self.calendarPages = [NSMutableDictionary dictionary];
        hqCalendarPage(self.calendarPages, account, cursor, finish);
    } else if (driveFolder) {
        hqDriveFolder(self.view.window, ^BOOL{
            return request == self.request && [self authorized:message controller:controller];
        }, finish);
    } else if (drivePage) {
        if (!self.drivePages) self.drivePages = [NSMutableDictionary dictionary];
        hqDrivePage(self.drivePages, account, cursor, finish);
    } else if (forgetFolder) {
        hqForgetFolder(self.drivePages, account, finish);
    } else if (mail) {
        hqReadMail(finish);
    } else if (calendars) {
        self.listed = nil;
        if (!self.calendarStore) self.calendarStore = [EKEventStore new];
        if (self.calendarStore) hqListCalendars(self.calendarStore, finish);
        else finish(nil, @"unavailable");
    } else {
        hqReadEvents(self.calendarStore, key, finish);
    }
}
@end
