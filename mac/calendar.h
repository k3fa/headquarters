// Read-only EventKit adapter. No access request at startup. Only the user's
// explicit calendar-list request may prompt for system permission.
#pragma once
#import "platform.h"

typedef void (^HQImportReply)(id, NSString *);

static NSString *hqCalendarField(NSString *value, NSUInteger max) {
    if (!value) return @"";
    if (value.length <= max) return value;
    unichar last = [value characterAtIndex:max - 1];
    if (last >= 0xD800 && last <= 0xDBFF) --max;
    return [value substringToIndex:max];
}

// Calendar and item identifiers can contain provider-specific information.
// Return opaque keys for deduplication without passing raw IDs to the page.
static NSString *hqDigest(NSString *value) {
    if (!value.length || value.length > 8192) return nil;
    NSData *bytes = [value dataUsingEncoding:NSUTF8StringEncoding];
    if (!bytes.length) return nil;
    unsigned char sum[32];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, sum);
    static const char digits[] = "0123456789abcdef";
    char hex[65] = {0};
    for (unsigned i = 0; i < sizeof sum; ++i) {
        hex[i * 2] = digits[sum[i] >> 4];
        hex[i * 2 + 1] = digits[sum[i] & 15];
    }
    return [NSString stringWithUTF8String:hex];
}

static BOOL hqCanReadCalendars(void) {
    // The legacy Authorized status became FullAccess in macOS 14. The
    // distinct new WriteOnly status never permits a read.
#if __has_include(<EventKit/EventKit.h>)
    if (@available(macOS 14.0, *)) {
        return [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent] == EKAuthorizationStatusFullAccess;
    }
    return [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent] == EKAuthorizationStatusAuthorized;
#else
    return [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent] == EKAuthorizationStatusFullAccess;
#endif
}

// Only explicit account or calendar discovery may request access. Automated
// pages check existing consent and never raise a system permission dialog.
static void hqRequestCalendarAccess(EKEventStore *store, void (^access)(BOOL, NSError *)) {
#if __has_include(<EventKit/EventKit.h>)
    if (@available(macOS 14.0, *)) {
#else
    if ([store respondsToSelector:@selector(requestFullAccessToEventsWithCompletion:)]) {
#endif
        [store requestFullAccessToEventsWithCompletion:access];
    } else {
        [store requestAccessToEntityType:EKEntityTypeEvent completion:access];
    }
}

static void hqListCalendars(EKEventStore *store, HQImportReply reply) {
    void (^access)(BOOL, NSError *) = ^(BOOL granted, NSError *error) {
        if (!granted || !hqCanReadCalendars()) {
            reply(nil, @"denied");
            return;
        }
        [NSThread detachNewThreadWithBlock:^{
            @autoreleasepool {
                NSArray<EKCalendar *> *all = [store calendarsForEntityType:EKEntityTypeEvent];
                if (!all) { reply(nil, @"unavailable"); return; }
                NSMutableArray *list = [NSMutableArray array];
                for (NSUInteger i = 0; i < all.count && i < 200; ++i) {
                    EKCalendar *calendar = all[i];
                    NSString *key = hqDigest(calendar.calendarIdentifier);
                    if (!key) continue;
                    [list addObject:@{@"id": key, @"title": hqCalendarField(calendar.title, 200),
                                      @"source": hqCalendarField(calendar.source.title, 200)}];
                }
                reply(@{@"calendars": list, @"truncated": [NSNumber numberWithBool:all.count > 200]}, nil);
            }
        }];
    };
    hqRequestCalendarAccess(store, access);
}

static NSString *hqDate(NSDateComponents *parts) {
    return [NSString stringWithFormat:@"%04ld-%02ld-%02ld", (long)parts.year, (long)parts.month, (long)parts.day];
}

static const NSCalendarUnit hqDateUnits = NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay;
static NSString *hqEventKey(EKEvent *event, NSString *calendarKey, NSCalendar *clock) {
    if (!calendarKey || !event.startDate) return nil;
    NSString *item = hqDigest(event.calendarItemExternalIdentifier) ?: hqDigest(event.calendarItemIdentifier);
    if (!item) return nil;
    // A reschedule of a single event keeps the same key. For repeating items
    // prefer the original occurrence, even if this instance has been moved.
    NSString *instance = @"single";
    if (event.hasRecurrenceRules || event.isDetached) {
        NSDate *original = event.occurrenceDate ?: event.startDate;
        instance = event.allDay
            ? hqDate([clock components:hqDateUnits fromDate:original])
            : [NSString stringWithFormat:@"%.0f", original.timeIntervalSince1970];
    }
    return hqDigest([NSString stringWithFormat:@"%@:%@:%@", calendarKey, item, instance]);
}

static NSDictionary *hqCalendarEvent(EKEvent *event, NSString *calendarKey, NSCalendar *clock) {
    NSDate *start = event.startDate, *end = event.endDate;
    if (!start || !end || [end compare:start] == NSOrderedAscending) return nil;
    NSCalendarUnit units = hqDateUnits | NSCalendarUnitHour | NSCalendarUnitMinute;
    NSDateComponents *first = [clock components:units fromDate:start];
    NSDateComponents *last = [clock components:units fromDate:end];
    // EventKit returns floating all-day dates in the system time zone with an
    // exclusive end. Count local calendar days across 23/25-hour DST changes.
    NSInteger days = [clock components:NSCalendarUnitDay fromDate:[clock startOfDayForDate:start]
                                  toDate:[clock startOfDayForDate:end] options:0].day;
    NSInteger minutes = days * 1440;
    if (event.allDay) {
        if (minutes == 0) minutes = 1440;
    } else {
        // Match the planner's wall-clock representation. When a repeated
        // hour hides the end, fall back to the actual elapsed interval.
        minutes += (last.hour - first.hour) * 60 + last.minute - first.minute;
        if (minutes <= 0) minutes = (NSInteger)([end timeIntervalSinceDate:start] / 60 + 0.5);
        if (minutes == 0) minutes = 1;
    }
    if (minutes < 1 || minutes > 527040) return nil;

    NSString *key = hqEventKey(event, calendarKey, clock);
    if (!key) return nil;
    NSString *time = event.allDay ? @"" : [NSString stringWithFormat:@"%02ld:%02ld", (long)first.hour, (long)first.minute];
    NSString *title = hqCalendarField(event.title, 500);
    return @{@"id": key, @"title": title.length ? title : @"Untitled event",
             @"date": hqDate(first), @"time": time, @"duration": [NSNumber numberWithInteger:minutes],
             @"allDay": [NSNumber numberWithBool:event.allDay], @"location": hqCalendarField(event.location, 500)};
}

static void hqReadEvents(EKEventStore *store, NSString *calendarKey, HQImportReply reply) {
    [NSThread detachNewThreadWithBlock:^{
        @autoreleasepool {
            if (!hqCanReadCalendars()) { reply(nil, @"denied"); return; }
            EKCalendar *chosen = nil;
            NSArray<EKCalendar *> *all = [store calendarsForEntityType:EKEntityTypeEvent];
            for (NSUInteger i = 0; i < all.count; ++i) {
                if ([hqDigest(all[i].calendarIdentifier) isEqualToString:calendarKey]) {
                    chosen = all[i];
                    break;
                }
            }
            // A nil or empty calendars argument would broaden an EventKit query.
            if (!chosen) { reply(nil, @"unavailable"); return; }
            NSCalendar *clock = [NSCalendar calendarWithIdentifier:NSCalendarIdentifierGregorian];
            clock.timeZone = NSTimeZone.defaultTimeZone;
            NSDate *today = [clock startOfDayForDate:NSDate.date];
            NSDate *next = [clock dateByAddingUnit:NSCalendarUnitDay value:30 toDate:today options:0];
            NSDate *limit = [clock startOfDayForDate:next];
            NSPredicate *predicate = [store predicateForEventsWithStartDate:today endDate:limit calendars:@[chosen]];
            if (!predicate) { reply(nil, @"unavailable"); return; }
            NSArray<EKEvent *> *matches = [store eventsMatchingPredicate:predicate];
            if (!matches) { reply(nil, @"unavailable"); return; }
            NSArray<EKEvent *> *ordered = [matches sortedArrayUsingComparator:^NSComparisonResult(EKEvent *a, EKEvent *b) {
                NSComparisonResult result = [a.startDate compare:b.startDate];
                return result == NSOrderedSame ? [a.calendarItemIdentifier compare:b.calendarItemIdentifier] : result;
            }];
            NSMutableArray *events = [NSMutableArray array];
            BOOL truncated = NO;
            NSInteger skipped = 0;
            for (NSUInteger i = 0; i < ordered.count; ++i) {
                EKEvent *event = ordered[i];
                if (event.status == EKEventStatusCanceled || !event.startDate ||
                    ![event.calendar.calendarIdentifier isEqualToString:chosen.calendarIdentifier] ||
                    [event.startDate compare:today] == NSOrderedAscending ||
                    [event.startDate compare:limit] != NSOrderedAscending) continue;
                NSDictionary *row = hqCalendarEvent(event, calendarKey, clock);
                if (!row) { ++skipped; continue; }
                if (events.count == 200) { truncated = YES; break; }
                [events addObject:row];
            }
            if (!hqCanReadCalendars()) { reply(nil, @"denied"); return; }
            reply(@{@"events": events, @"truncated": [NSNumber numberWithBool:truncated],
                    @"skipped": [NSNumber numberWithInteger:skipped]}, nil);
        }
    }];
}
