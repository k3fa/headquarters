// Only the native single-folder picker can create a grant. The page receives
// an opaque ID, never a bookmark or absolute path. This unsandboxed host uses
// bookmarks without implicit security scope: no additional read/write access
// is granted, and macOS privacy controls continue to apply on every scan.
#pragma once
#import "calendar.h"

static NSString *hqFolderKey(NSString *account) {
    return [@"HQ.SelectedFolder." stringByAppendingString:account];
}

static BOOL hqFlag(NSDictionary *values, NSString *key) {
    NSNumber *flag = values[key];
    return [flag isKindOfClass:NSNumber.class] && flag.boolValue;
}

static BOOL hqDirectory(NSURL *url) {
    if (!url.fileURL || ![url.path hasPrefix:@"/"] || !url.lastPathComponent.length) return NO;
    NSDictionary *values = [url resourceValuesForKeys:@[NSURLIsDirectoryKey, NSURLIsSymbolicLinkKey,
                                                        NSURLIsAliasFileKey, NSURLIsPackageKey] error:NULL];
    return hqFlag(values, NSURLIsDirectoryKey) && [values[NSURLIsSymbolicLinkKey] isKindOfClass:NSNumber.class] &&
        !hqFlag(values, NSURLIsSymbolicLinkKey) && !hqFlag(values, NSURLIsAliasFileKey) && !hqFlag(values, NSURLIsPackageKey);
}

static void hqDriveFolder(NSWindow *window, BOOL (^current)(void), HQImportReply reply) {
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.canChooseDirectories = YES;
    panel.canChooseFiles = NO;
    panel.canCreateDirectories = NO;
    panel.allowsMultipleSelection = NO;
    panel.resolvesAliases = NO;
    [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse code) {
        if (code != NSModalResponseOK || !current()) { reply(nil, @"cancelled"); return; }
        NSURL *url = panel.URL;
        [NSThread detachNewThreadWithBlock:^{
            @autoreleasepool {
                if (!hqDirectory(url)) { reply(nil, @"invalid"); return; }
                NSData *bookmark = [url bookmarkDataWithOptions:NSURLBookmarkCreationWithoutImplicitSecurityScope
                    includingResourceValuesForKeys:nil relativeToURL:nil error:NULL];
                if (!bookmark.length) { reply(nil, @"denied"); return; }
                NSString *label = hqCalendarField(url.lastPathComponent, 240);
                [NSOperationQueue.mainQueue addOperationWithBlock:^{
                    if (!current()) { reply(nil, @"cancelled"); return; }
                    // A second selection can be cancelled or forgotten without
                    // revoking an earlier connection to this same folder.
                    NSString *account = hqDigest(NSUUID.UUID.UUIDString);
                    [NSUserDefaults.standardUserDefaults setObject:bookmark forKey:hqFolderKey(account)];
                    reply(@{@"id": account, @"label": label}, nil);
                }];
            }
        }];
    }];
}

@interface HQDriveScan : NSObject
@property(strong) NSDirectoryEnumerator *entries;
@property(copy) NSString *cursor, *root;
@property BOOL failed;
@end
@implementation HQDriveScan
@end

static void hqForgetFolder(NSMutableDictionary *scans, NSString *account, HQImportReply reply) {
    [scans removeObjectForKey:account];
    [NSUserDefaults.standardUserDefaults removeObjectForKey:hqFolderKey(account)];
    reply(@{@"forgotten": [NSNumber numberWithBool:YES]}, nil);
}

static NSURL *hqFolderURL(NSString *account) {
    NSData *bookmark = [NSUserDefaults.standardUserDefaults dataForKey:hqFolderKey(account)];
    if (!bookmark.length) return nil;
    BOOL stale = NO;
    NSURL *folder = [NSURL URLByResolvingBookmarkData:bookmark
        options:NSURLBookmarkResolutionWithoutUI | NSURLBookmarkResolutionWithoutMounting |
                NSURLBookmarkResolutionWithoutImplicitStartAccessing
        relativeToURL:nil bookmarkDataIsStale:&stale error:NULL];
    return !stale && hqDirectory(folder) ? folder : nil;
}

static void hqDrivePage(NSMutableDictionary *scans, NSString *account, NSString *cursor, HQImportReply reply) {
    [NSThread detachNewThreadWithBlock:^{
        @autoreleasepool {
            HQDriveScan *scan = scans[account];
            if (cursor.length && ![scan.cursor isEqualToString:cursor]) { reply(nil, @"staleCursor"); return; }
            [scans removeObjectForKey:account];
            NSURL *folder = hqFolderURL(account);
            if (!folder) { reply(nil, @"missing"); return; }
            NSArray *keys = @[NSURLIsDirectoryKey, NSURLIsRegularFileKey, NSURLIsSymbolicLinkKey,
                              NSURLIsAliasFileKey, NSURLIsPackageKey, NSURLIsVolumeKey, NSURLContentModificationDateKey];
            if (!cursor.length) {
                scan = [HQDriveScan new];
                scan.root = folder.path;
                __weak HQDriveScan *weakScan = scan;
                scan.entries = [NSFileManager.defaultManager enumeratorAtURL:folder includingPropertiesForKeys:keys
                    options:NSDirectoryEnumerationSkipsHiddenFiles | NSDirectoryEnumerationSkipsPackageDescendants
                    errorHandler:^BOOL(NSURL *failed, NSError *error) {
                        // Never report an incomplete scan as complete: that
                        // could remove previously indexed files on refresh.
                        weakScan.failed = YES;
                        return NO;
                    }];
                if (!scan.entries) { reply(nil, @"denied"); return; }
            } else if (![scan.root isEqualToString:folder.path]) {
                reply(nil, @"staleCursor");
                return;
            }
            NSString *prefix = [scan.root isEqualToString:@"/"] ? @"/" : [scan.root stringByAppendingString:@"/"];
            NSMutableArray *items = [NSMutableArray array];
            BOOL done = NO;
            // Bound the work even for trees containing only directories.
            // NSDirectoryEnumerator does not follow symbolic links. Also
            // explicitly prune aliases, volumes and package descendants.
            for (NSUInteger step = 0; step < 512 && items.count < 200; ++step) {
                @autoreleasepool {
                    NSURL *entry = [scan.entries nextObject];
                    if (!entry) { done = YES; break; }
                    if (!entry.fileURL || ![entry.path hasPrefix:prefix]) { reply(nil, @"invalid"); return; }
                    NSDictionary *meta = [entry resourceValuesForKeys:keys error:NULL];
                    if (![meta[NSURLIsSymbolicLinkKey] isKindOfClass:NSNumber.class]) {
                        reply(nil, @"unavailable");
                        return;
                    }
                    if (hqFlag(meta, NSURLIsSymbolicLinkKey) || hqFlag(meta, NSURLIsAliasFileKey) ||
                        hqFlag(meta, NSURLIsPackageKey) || hqFlag(meta, NSURLIsVolumeKey)) {
                        if (hqFlag(meta, NSURLIsDirectoryKey)) [scan.entries skipDescendants];
                        continue;
                    }
                    if (!hqFlag(meta, NSURLIsRegularFileKey)) continue;
                    NSDate *modified = meta[NSURLContentModificationDateKey];
                    if (![modified isKindOfClass:NSDate.class]) continue;
                    NSString *relative = [entry.path substringFromIndex:prefix.length];
                    NSString *parent = relative.stringByDeletingLastPathComponent;
                    NSString *key = hqDigest([@"drive:" stringByAppendingString:entry.path]);
                    if (!key || !entry.lastPathComponent.length) continue;
                    [items addObject:@{@"id": key, @"title": hqCalendarField(entry.lastPathComponent, 500),
                        @"at": [NSNumber numberWithInteger:(NSInteger)(modified.timeIntervalSince1970 * 1000)],
                        @"folder": hqCalendarField(parent.length ? parent : folder.lastPathComponent, 500)}];
                }
            }
            if (scan.failed) { reply(nil, @"denied"); return; }
            scan.cursor = done ? @"" : hqDigest(NSUUID.UUID.UUIDString);
            if (!done) scans[account] = scan;
            reply(@{@"items": items, @"next": scan.cursor}, nil);
        }
    }];
}
