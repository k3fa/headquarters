// Only the authenticated local document can request native previews or
// updates. No command, URL, script or local path comes from web content.
#pragma once
#import "calendar.h"
#import "mail.h"
#import "update.h"

@interface HQNativeImports : NSObject <WKScriptMessageHandlerWithReply>
@property(weak) WKWebView *view;
@property(weak) NSTask *child;
@property(strong) NSObject *document;
@property(strong) EKEventStore *calendarStore;
@property(strong) HQUpdate *updater;
@property(copy) HQImportReply updateReply;
@property(copy) NSArray *listed;
@property BOOL busy;
@end

@implementation HQNativeImports
- (void)reset {
    self.document = nil;
    HQImportReply pending = self.updateReply;
    self.updateReply = nil;
    [self.updater cancel];
    self.updater = nil;
    self.calendarStore = nil;
    self.listed = nil;
    self.busy = NO;
    // A cancelled helper may never complete. Settle its original WebKit
    // promise once and ignore any later panel or helper callbacks.
    if (pending) pending(nil, @"unavailable");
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
    if (self.busy) { reply(nil, @"busy"); return; }
    if ([action isEqualToString:@"releases"] && input.count == 1) {
        NSURL *url = hqReleasesURL();
        if (url && [NSWorkspace.sharedWorkspace openURL:url]) {
            reply(@{@"opened": [NSNumber numberWithBool:YES]}, nil);
        } else {
            reply(nil, @"unavailable");
        }
        return;
    }
    BOOL choose = [action isEqualToString:@"chooseUpdate"] && input.count == 1;
    BOOL install = [action isEqualToString:@"installUpdate"] && input.count == 2 &&
        hqValidVersion(input[@"version"]);
    if (choose || install) {
        if (choose) {
            [self.updater cancel];
            self.updater = [HQUpdate new];
        }
        if (!self.updater) { reply(nil, @"invalid"); return; }
        self.busy = YES;
        self.updateReply = reply;
        NSObject *origin = self.document;
        HQCurrentDocument current = ^BOOL{
            return origin == self.document && [self authorized:message controller:controller];
        };
        // All updater replies (including helper completion) run on the main
        // thread. Quit only once the consented installer has reported ready.
        HQImportReply completed = ^(id result, NSString *error) {
            if (origin != self.document || !self.updateReply) return;
            HQImportReply pending = self.updateReply;
            self.updateReply = nil;
            self.busy = NO;
            if (error || install) self.updater = nil;
            pending(result, error);
            if (install && result && !error) [NSApplication.sharedApplication terminate:nil];
        };
        if (choose) [self.updater choose:self.view.window current:current reply:completed];
        else [self.updater install:input[@"version"] window:self.view.window current:current reply:completed];
        return;
    }

    BOOL mail = [action isEqualToString:@"mail"] && input.count == 1;
    BOOL calendars = [action isEqualToString:@"calendars"] && input.count == 1;
    BOOL events = [action isEqualToString:@"events"] && input.count == 2;
    NSString *key = input[@"calendarId"];
    if (!(mail || calendars || events) || (events &&
        (![key isKindOfClass:NSString.class] || key.length != 64 || ![self.listed containsObject:key]))) {
        reply(nil, @"invalid");
        return;
    }

    // WebKit replies belong to the requesting document. Do not deliver an
    // asynchronous result into a replacement page or restore stale choices.
    self.busy = YES;
    NSObject *requestingDocument = self.document;
    HQImportReply finish = ^(id result, NSString *error) {
        [NSOperationQueue.mainQueue addOperationWithBlock:^{
            if (requestingDocument != self.document) { reply(nil, @"unavailable"); return; }
            self.busy = NO;
            if (![self authorized:message controller:controller]) { reply(nil, @"unavailable"); return; }
            if (calendars && result) {
                NSArray *rows = result[@"calendars"];
                NSMutableArray *ids = [NSMutableArray arrayWithCapacity:rows.count];
                for (NSUInteger i = 0; i < rows.count; ++i) [ids addObject:rows[i][@"id"]];
                self.listed = ids;
            }
            reply(result, error);
        }];
    };
    if (mail) {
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
