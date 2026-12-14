// A single read of the selection in Mail. No script source, app target, message
// identifier or search terms can be supplied by the web view.
#pragma once
#import "platform.h"

#if !__has_include(<AppKit/AppKit.h>) || !__has_include(<WebKit/WebKit.h>)
// SDK-free cross-build declarations. On macOS use Foundation's declarations.
extern NSString *const NSAppleScriptErrorNumber;
@interface NSAppleEventDescriptor : NSObject
@property(readonly) NSInteger numberOfItems;
@property(readonly) int int32Value;
@property(readonly) NSString *stringValue;
- (NSAppleEventDescriptor *)descriptorAtIndex:(NSInteger)index;
@end
@interface NSAppleScript : NSObject
- (instancetype)initWithSource:(NSString *)source;
- (NSAppleEventDescriptor *)executeAndReturnError:(NSDictionary **)errorInfo;
@end
#endif

// Limit the selection before asking Mail for any message fields. Return an
// Apple event list, never parse delimiters or evaluate the contents of mail.
// Bound individual requests and stop starting more reads after the deadline.
static NSString *const hqMailSelection =
    @"on hqClip(hqValue, hqLimit)\n"
     "  if hqValue is missing value then return \"\"\n"
     "  set hqString to hqValue as text\n"
     "  if (length of hqString) > hqLimit then return (text 1 thru hqLimit of hqString) & \"…\"\n"
     "  return hqString\n"
     "end hqClip\n"
     "if not (application id \"com.apple.mail\" is running) then return {0, {}}\n"
     "with timeout of 10 seconds\n"
     "  tell application id \"com.apple.mail\" to set hqSelection to get selection\n"
     "  set hqTotal to count of hqSelection\n"
     "  if hqTotal is 0 then return {0, {}}\n"
     "  set hqTake to hqTotal\n"
     "  if hqTake > 25 then set hqTake to 25\n"
     "  set hqRows to {}\n"
     "  set hqDeadline to (current date) + 15\n"
     "  repeat with hqIndex from 1 to hqTake\n"
     "    if (current date) > hqDeadline then error number -1712\n"
     "    set hqItem to item hqIndex of hqSelection\n"
     "    tell application id \"com.apple.mail\"\n"
     "      set hqID to get message id of hqItem\n"
     "      if hqID is missing value or hqID is \"\" then set hqID to \"local:\" & ((get id of hqItem) as text)\n"
     "      set hqTitle to get subject of hqItem\n"
     "      set hqSender to get sender of hqItem\n"
     "      set hqDate to get date received of hqItem\n"
     "      set hqBody to get content of hqItem\n"
     "    end tell\n"
     "    set end of hqRows to {hqClip(hqID, 1024), hqClip(hqTitle, 240), hqClip(hqSender, 512), "
     "hqClip(hqDate, 128), hqClip(hqBody, 20000)}\n"
     "  end repeat\n"
     "  return {hqTotal, hqRows}\n"
     "end timeout\n";

// AppleScript characters can occupy multiple UTF-16 units. Also enforce the
// renderer limits here, without leaving a dangling high surrogate.
static NSString *hqMailField(NSAppleEventDescriptor *row, NSInteger index, NSUInteger limit, BOOL *truncated) {
    NSString *field = [row descriptorAtIndex:index].stringValue ?: @"";
    if (field.length <= limit) return field;
    *truncated = YES;
    unichar last = [field characterAtIndex:limit - 1];
    if (last >= 0xD800 && last <= 0xDBFF) --limit;
    return [field substringToIndex:limit];
}

// WKScriptMessageHandlerWithReply invokes this on the main thread, as required
// by NSAppleScript. Do not log or forward Mail's error dictionaries.
static void hqReadMail(void (^reply)(id, NSString *)) {
    NSDictionary *error = nil;
    NSAppleScript *script = [[NSAppleScript alloc] initWithSource:hqMailSelection];
    NSAppleEventDescriptor *result = [script executeAndReturnError:&error];
    if (!result || result.numberOfItems != 2) {
        NSInteger code = [error[NSAppleScriptErrorNumber] integerValue];
        BOOL denied = code == -1743 || code == -1744 || code == -10004;
        reply(nil, denied ? @"denied" : code == -1712 ? @"timeout" : @"unavailable");
        return;
    }
    NSInteger total = [result descriptorAtIndex:1].int32Value;
    NSAppleEventDescriptor *rows = [result descriptorAtIndex:2];
    if (total < 0 || rows.numberOfItems != (total > 25 ? 25 : total)) {
        reply(nil, @"unavailable");
        return;
    }
    NSMutableArray *messages = [NSMutableArray array];
    for (NSInteger i = 1; i <= rows.numberOfItems; ++i) {
        NSAppleEventDescriptor *row = [rows descriptorAtIndex:i];
        if (row.numberOfItems != 5) {
            reply(nil, @"unavailable");
            return;
        }
        BOOL shortened = NO;
        NSString *identifier = hqMailField(row, 1, 1024, &shortened);
        if (!identifier.length) {
            reply(nil, @"unavailable");
            return;
        }
        NSString *subject = hqMailField(row, 2, 240, &shortened);
        NSString *sender = hqMailField(row, 3, 512, &shortened);
        NSString *date = hqMailField(row, 4, 128, &shortened);
        NSString *body = hqMailField(row, 5, 20000, &shortened);
        [messages addObject:@{@"id": identifier, @"subject": subject, @"from": sender,
                              @"received": date, @"text": body,
                              @"shortened": [NSNumber numberWithBool:shortened]}];
    }
    reply(@{@"messages": messages, @"truncated": [NSNumber numberWithBool:total > 25]}, nil);
}
