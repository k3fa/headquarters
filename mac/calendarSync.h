// One EventKit source per connection. A page never expands a missing account
// into an unfiltered predicate or requests permission in the background.
#pragma once
#import "calendar.h"

static NSString *hqSourceID(EKSource *source) {
    NSString *raw = source.sourceIdentifier;
    return raw.length ? hqDigest([@"calendar:" stringByAppendingString:raw]) : nil;
}

static void hqCalendarAccounts(HQImportReply reply) {
    EKEventStore *store = [EKEventStore new];
    if (!store) { reply(nil, @"unavailable"); return; }
    hqRequestCalendarAccess(store, ^(BOOL granted, NSError *error) {
        if (!granted || !hqCanReadCalendars()) { reply(nil, @"denied"); return; }
        [NSThread detachNewThreadWithBlock:^{
            @autoreleasepool {
                NSArray<EKCalendar *> *all = [store calendarsForEntityType:EKEntityTypeEvent];
                if (!all) { reply(nil, @"unavailable"); return; }
                NSMutableDictionary *first = [NSMutableDictionary dictionary];
                NSMutableDictionary *counts = [NSMutableDictionary dictionary];
                NSMutableArray *keys = [NSMutableArray array];
                for (NSUInteger i = 0; i < all.count; ++i) {
                    EKSource *source = all[i].source;
                    NSString *key = hqSourceID(source);
                    if (!key || first[key]) continue;
                    NSString *label = hqCalendarField(source.title, 200);
                    counts[label] = [NSNumber numberWithInteger:[counts[label] integerValue] + 1];
                    first[key] = all[i];
                    [keys addObject:key];
                }
                NSMutableArray *accounts = [NSMutableArray array];
                for (NSUInteger i = 0; i < keys.count; ++i) {
                    NSString *key = keys[i];
                    EKCalendar *calendar = first[key];
                    NSString *label = hqCalendarField(calendar.source.title, 200);
                    NSString *title = hqCalendarField(calendar.title, 200);
                    if (!label.length) label = title;
                    else if ([counts[label] integerValue] > 1 && title.length && ![label isEqualToString:title])
                        label = [NSString stringWithFormat:@"%@ (%@)", label, title];
                    if (!label.length) continue;
                    [accounts addObject:@{@"id": key, @"label": label}];
                }
                if (!hqCanReadCalendars()) { reply(nil, @"denied"); return; }
                reply(@{@"accounts": accounts}, nil);
            }
        }];
    });
}

// Cache only the projected metadata for one window. A scan is valid for the
// original document, account and calendar membership, never across reloads.
@interface HQCalendarScan : NSObject
@property(strong) NSDate *anchor;
@property(strong) NSCalendar *clock;
@property(copy) NSDictionary *members;
@property(copy) NSString *cursor;
@property(copy) NSArray *rows;
@property NSUInteger offset;
@property NSInteger window;
@end
@implementation HQCalendarScan
@end

// A contiguous 50-month interval centered on the day the scan started. Each
// EventKit predicate spans just two local months. Visit the current window
// first, then alternate future and history. Always compute from the original
// anchor, so month-end clamping and DST cannot introduce gaps or overlaps.
static const NSInteger hqCalendarWindows = 25;
static NSArray *hqWindowRows(HQCalendarScan *scan, EKEventStore *store, NSArray *calendars, NSString *account) {
    NSInteger n = scan.window;
    NSInteger delta = n == 0 ? -1 : (n % 2 ? n : -n - 1);
    NSCalendar *clock = scan.clock;
    NSDate *from = [clock dateByAddingUnit:NSCalendarUnitMonth value:delta toDate:scan.anchor options:0];
    NSDate *until = [clock dateByAddingUnit:NSCalendarUnitMonth value:delta + 2 toDate:scan.anchor options:0];
    if (!from || !until || !calendars.count) return nil;
    from = [clock startOfDayForDate:from];
    until = [clock startOfDayForDate:until];
    NSPredicate *predicate = [store predicateForEventsWithStartDate:from endDate:until calendars:calendars];
    if (!predicate) return nil;
    NSArray<EKEvent *> *events = [store eventsMatchingPredicate:predicate];
    if (!events) return nil;
    NSMutableArray *rows = [NSMutableArray array];
    for (NSUInteger i = 0; i < events.count; ++i) {
        @autoreleasepool {
            EKEvent *event = events[i];
            NSDate *start = event.startDate, *end = event.endDate;
            if (!start || !end || event.status == EKEventStatusCanceled ||
                [end compare:start] == NSOrderedAscending ||
                [start compare:from] == NSOrderedAscending || [start compare:until] != NSOrderedAscending) continue;
            NSString *calendar = hqDigest(event.calendar.calendarIdentifier);
            if (!calendar || !scan.members[calendar] || ![hqSourceID(event.calendar.source) isEqualToString:account]) continue;
            NSString *key = hqEventKey(event, calendar, clock);
            if (!key) continue;
            if (event.allDay) {
                start = [clock startOfDayForDate:start];
                end = [clock startOfDayForDate:end];
                if ([start compare:end] != NSOrderedAscending)
                    end = [clock dateByAddingUnit:NSCalendarUnitDay value:1 toDate:start options:0];
            }
            NSString *title = hqCalendarField(event.title, 500);
            [rows addObject:@{@"id": key, @"title": title.length ? title : @"Untitled event",
                @"at": [NSNumber numberWithInteger:(NSInteger)(start.timeIntervalSince1970 * 1000)],
                @"end": [NSNumber numberWithInteger:(NSInteger)(end.timeIntervalSince1970 * 1000)],
                @"allDay": [NSNumber numberWithBool:event.allDay],
                @"location": hqCalendarField(event.location, 500), @"calendar": scan.members[calendar]}];
        }
    }
    NSInteger anchor = (NSInteger)(scan.anchor.timeIntervalSince1970 * 1000);
    return [rows sortedArrayUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        NSInteger x = [a[@"at"] integerValue] - anchor, y = [b[@"at"] integerValue] - anchor;
        if (x < 0) x = -x;
        if (y < 0) y = -y;
        if (x == y) return [a[@"id"] compare:b[@"id"]];
        return x < y ? NSOrderedAscending : NSOrderedDescending;
    }];
}

static void hqCalendarPage(NSMutableDictionary *scans, NSString *account, NSString *cursor, HQImportReply reply) {
    [NSThread detachNewThreadWithBlock:^{
        @autoreleasepool {
            HQCalendarScan *scan = scans[account];
            if (cursor.length && ![scan.cursor isEqualToString:cursor]) { reply(nil, @"staleCursor"); return; }
            [scans removeObjectForKey:account];
            if (!hqCanReadCalendars()) { reply(nil, @"denied"); return; }
            EKEventStore *store = [EKEventStore new];
            NSArray<EKCalendar *> *all = [store calendarsForEntityType:EKEntityTypeEvent];
            if (!all) { reply(nil, @"unavailable"); return; }
            NSMutableArray *selected = [NSMutableArray array];
            NSMutableDictionary *members = [NSMutableDictionary dictionary];
            for (NSUInteger i = 0; i < all.count; ++i) {
                EKCalendar *calendar = all[i];
                if (![hqSourceID(calendar.source) isEqualToString:account]) continue;
                NSString *key = hqDigest(calendar.calendarIdentifier);
                if (!key) continue;
                members[key] = hqCalendarField(calendar.title, 200);
                [selected addObject:calendar];
            }
            if (!selected.count) { reply(nil, @"missing"); return; }
            if (!cursor.length) {
                scan = [HQCalendarScan new];
                scan.clock = [NSCalendar calendarWithIdentifier:NSCalendarIdentifierGregorian];
                scan.clock.timeZone = NSTimeZone.defaultTimeZone;
                scan.anchor = [scan.clock startOfDayForDate:NSDate.date];
                scan.members = members;
            } else if (![scan.members isEqualToDictionary:members]) {
                reply(nil, @"staleCursor");
                return;
            }
            if (!scan.rows) {
                scan.rows = hqWindowRows(scan, store, selected, account);
                if (!scan.rows) { reply(nil, @"unavailable"); return; }
                scan.offset = 0;
                scan.window += 1;
            }
            NSMutableArray *items = [NSMutableArray array];
            while (scan.offset < scan.rows.count && items.count < 200) {
                [items addObject:scan.rows[scan.offset]];
                scan.offset += 1;
            }
            if (scan.offset == scan.rows.count) scan.rows = nil;
            if (!hqCanReadCalendars()) { reply(nil, @"denied"); return; }
            BOOL more = scan.rows || scan.window < hqCalendarWindows;
            scan.cursor = more ? hqDigest(NSUUID.UUID.UUIDString) : @"";
            if (more) scans[account] = scan;
            reply(@{@"items": items, @"next": scan.cursor}, nil);
        }
    }];
}
