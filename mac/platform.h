// Public API declarations used only by the SDK-free cross-build. No runtime
// implementations are bundled. When building on a Mac use the SDK directly.
#pragma once
#if __has_include(<AppKit/AppKit.h>) && __has_include(<WebKit/WebKit.h>)
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <EventKit/EventKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <CommonCrypto/CommonDigest.h>
#include <unistd.h>
#include <sys/stat.h>
#else
@protocol NSApplicationDelegate @end
@protocol WKNavigationDelegate @end
@protocol WKUIDelegate @end
@protocol WKScriptMessageHandlerWithReply @end
@protocol WKDownloadDelegate @end
#if __OBJC_BOOL_IS_BOOL
typedef _Bool BOOL;
#else
typedef signed char BOOL;
#endif
#define YES ((BOOL)1)
#define NO ((BOOL)0)
#define nil ((id)0)
#define NULL ((void *)0)
typedef unsigned int CC_LONG;
extern unsigned char *CC_SHA256(const void *, CC_LONG, unsigned char *);
typedef long NSInteger;
typedef NSInteger NSComparisonResult;
typedef unsigned long NSCalendarUnit;
typedef unsigned long NSUInteger;
typedef unsigned short unichar;
typedef double CGFloat;
typedef struct { CGFloat x, y; } NSPoint;
typedef struct { CGFloat width, height; } NSSize;
typedef struct { NSPoint origin; NSSize size; } NSRect;
static inline NSRect NSMakeRect(CGFloat x, CGFloat y, CGFloat w, CGFloat h) {
    return (NSRect){{x,y},{w,h}};
}
static inline NSSize NSMakeSize(CGFloat w, CGFloat h) {
    return (NSSize){w,h};
}
extern long read(int, void *, unsigned long);
extern int getpid(void);
extern int mkdir(const char *, unsigned short);
@class NSString, NSDictionary, NSURL, NSData, NSError, NSNotification, NSPredicate;
@class WKWebView, WKUserContentController, WKSecurityOrigin;
extern NSString *const NSCalendarIdentifierGregorian;
extern NSString *const NSURLIsDirectoryKey, *const NSURLIsRegularFileKey, *const NSURLIsSymbolicLinkKey;
extern NSString *const NSURLIsPackageKey, *const NSURLIsAliasFileKey, *const NSURLContentModificationDateKey;
extern NSString *const NSURLIsVolumeKey;
@class NSWindow, NSMenu, NSMenuItem, NSImage, WKNavigation, WKWindowFeatures;
extern NSString *NSHomeDirectory(void);
extern NSString *NSTemporaryDirectory(void);
typedef NSInteger NSModalResponse;
typedef NSInteger WKNavigationActionPolicy;
typedef NSInteger WKNavigationResponsePolicy;
typedef NSInteger WKDownloadRedirectPolicy;
enum {
    NSCalendarUnitYear=1<<2, NSCalendarUnitMonth=1<<3, NSCalendarUnitDay=1<<4,
    NSCalendarUnitHour=1<<5, NSCalendarUnitMinute=1<<6, NSUTF8StringEncoding=4,
    EKEntityTypeEvent=0, EKAuthorizationStatusFullAccess=3, EKEventStatusCanceled=3,
    NSOrderedAscending=-1, NSOrderedSame=0, NSOrderedDescending=1,
    NSApplicationActivationPolicyRegular=0, NSBackingStoreBuffered=2,
    NSWindowStyleMaskTitled=1, NSWindowStyleMaskClosable=2,
    NSWindowStyleMaskMiniaturizable=4, NSWindowStyleMaskResizable=8,
    NSWindowCollectionBehaviorFullScreenPrimary=1<<7,
    NSViewMinXMargin=1, NSViewMaxXMargin=4, NSViewMinYMargin=8, NSViewMaxYMargin=32,
    NSProgressIndicatorStyleSpinning=1, NSTextAlignmentCenter=1,
    NSEventModifierFlagCommand=1<<20, NSEventModifierFlagControl=1<<18,
    NSEventModifierFlagOption=1<<19, NSAlertFirstButtonReturn=1000,
    NSModalResponseOK=1, NSURLErrorCancelled=-999,
    NSUserDomainMask=1, NSDownloadsDirectory=15, NSNumericSearch=64,
    NSURLBookmarkCreationWithoutImplicitSecurityScope=1<<29,
    NSURLBookmarkResolutionWithoutUI=1<<8, NSURLBookmarkResolutionWithoutMounting=1<<9,
    NSURLBookmarkResolutionWithoutImplicitStartAccessing=1<<15,
    NSDirectoryEnumerationSkipsPackageDescendants=1<<1, NSDirectoryEnumerationSkipsHiddenFiles=1<<2,
    WKNavigationActionPolicyCancel=0, WKNavigationActionPolicyAllow=1,
    WKNavigationActionPolicyDownload=2, WKNavigationTypeLinkActivated=0,
    WKNavigationResponsePolicyCancel=0, WKNavigationResponsePolicyAllow=1,
    WKDownloadRedirectPolicyCancel=0,
};
__attribute__((objc_root_class))
@interface NSObject { Class isa; }
+ (instancetype)alloc;
+ (instancetype)new;
+ (Class)class;
- (instancetype)init;
- (BOOL)isKindOfClass:(Class)cls;
- (BOOL)respondsToSelector:(SEL)selector;
- (id)copy;
@end
@class NSArray;
@interface NSString : NSObject
+ (instancetype)stringWithUTF8String:(const char *)value;
+ (instancetype)stringWithFormat:(NSString *)format, ...;
- (NSString *)stringByAppendingString:(NSString *)string;
- (NSString *)substringToIndex:(NSUInteger)index;
- (NSString *)substringFromIndex:(NSUInteger)index;
@property(readonly) NSString *stringByDeletingLastPathComponent;
- (NSData *)dataUsingEncoding:(NSUInteger)encoding;
- (NSComparisonResult)compare:(NSString *)other;
- (NSComparisonResult)compare:(NSString *)other options:(NSUInteger)options;
- (NSArray *)componentsSeparatedByString:(NSString *)separator;
@property(readonly) NSString *lowercaseString;
@property(readonly) NSUInteger length;
@property(readonly) NSString *pathExtension;
- (unichar)characterAtIndex:(NSUInteger)index;
- (BOOL)isEqualToString:(NSString *)other;
- (BOOL)hasPrefix:(NSString *)prefix;
@end
@interface NSNumber : NSObject
@property(readonly) NSInteger integerValue;
@property(readonly) BOOL boolValue;
+ (instancetype)numberWithInteger:(NSInteger)value;
+ (instancetype)numberWithBool:(BOOL)value;
@end
@interface NSArray<__covariant ObjectType> : NSObject
@property(readonly) ObjectType firstObject;
@property(readonly) NSUInteger count;
- (ObjectType)objectAtIndex:(NSUInteger)index;
- (ObjectType)objectAtIndexedSubscript:(NSUInteger)index;
- (BOOL)containsObject:(ObjectType)value;
- (NSArray<ObjectType> *)sortedArrayUsingComparator:(NSComparisonResult (^)(ObjectType, ObjectType))comparator;
+ (instancetype)arrayWithObjects:(const id [])objects count:(NSUInteger)count;
@end
@interface NSMutableArray<ObjectType> : NSArray<ObjectType>
+ (instancetype)array;
+ (instancetype)arrayWithCapacity:(NSUInteger)capacity;
- (void)addObject:(ObjectType)value;
@end
@interface NSDictionary : NSObject
@property(readonly) NSUInteger count;
- (id)objectForKeyedSubscript:(id)key;
- (BOOL)isEqualToDictionary:(NSDictionary *)other;
+ (instancetype)dictionaryWithObjects:(const id [])objects forKeys:(const id [])keys count:(NSUInteger)count;
@end
@interface NSMutableDictionary : NSDictionary
+ (instancetype)dictionary;
- (void)setObject:(id)value forKeyedSubscript:(id)key;
- (void)removeObjectForKey:(id)key;
@end
@interface NSMapTable<KeyType, ObjectType> : NSObject
+ (instancetype)strongToStrongObjectsMapTable;
- (void)setObject:(ObjectType)value forKey:(KeyType)key;
- (ObjectType)objectForKey:(KeyType)key;
- (void)removeObjectForKey:(KeyType)key;
- (void)removeAllObjects;
@end
@interface NSError : NSObject
@property(readonly) NSInteger code;
@end
@interface NSUUID : NSObject
+ (instancetype)UUID;
@property(readonly) NSString *UUIDString;
@end
@interface NSURL : NSObject
@property(readonly,getter=isFileURL) BOOL fileURL;
@property(readonly) const char *fileSystemRepresentation;
@property(readonly) NSString *pathExtension, *lastPathComponent;
+ (instancetype)URLByResolvingBookmarkData:(NSData *)data options:(NSUInteger)options relativeToURL:(NSURL *)base
                       bookmarkDataIsStale:(BOOL *)stale error:(NSError **)error;
- (NSData *)bookmarkDataWithOptions:(NSUInteger)options includingResourceValuesForKeys:(NSArray *)keys
                        relativeToURL:(NSURL *)base error:(NSError **)error;
- (NSDictionary *)resourceValuesForKeys:(NSArray *)keys error:(NSError **)error;
+ (instancetype)URLWithString:(NSString *)string;
+ (instancetype)fileURLWithPath:(NSString *)path isDirectory:(BOOL)isDirectory;
- (instancetype)URLByAppendingPathComponent:(NSString *)component;
@property(readonly) NSString *absoluteString, *scheme, *host, *path, *user, *password;
@end
@interface NSURLRequest : NSObject
+ (instancetype)requestWithURL:(NSURL *)url;
@property(readonly) NSURL *URL;
@end
@interface NSURLResponse : NSObject
@property(readonly) NSURL *URL;
@property(readonly) NSString *MIMEType;
@end
@interface NSHTTPURLResponse : NSURLResponse
@property(readonly) NSInteger statusCode;
@end
@interface NSData : NSObject
@property(readonly) NSUInteger length;
@property(readonly) const void *bytes;
+ (instancetype)dataWithContentsOfURL:(NSURL *)url;
+ (instancetype)dataWithBytes:(const void *)bytes length:(NSUInteger)length;
- (BOOL)writeToURL:(NSURL *)url atomically:(BOOL)atomic;
@end
@interface NSJSONSerialization : NSObject
+ (id)JSONObjectWithData:(NSData *)data options:(NSUInteger)options error:(NSError **)error;
+ (NSData *)dataWithJSONObject:(id)value options:(NSUInteger)options error:(NSError **)error;
@end
@interface NSUserDefaults : NSObject
+ (instancetype)standardUserDefaults;
- (NSData *)dataForKey:(NSString *)key;
- (void)setObject:(id)value forKey:(NSString *)key;
- (void)removeObjectForKey:(NSString *)key;
@end
@interface NSProcessInfo : NSObject
+ (instancetype)processInfo;
@property(readonly) NSArray<NSString *> *arguments;
@end
@interface NSDirectoryEnumerator : NSObject
- (id)nextObject;
- (void)skipDescendants;
@end
@interface NSFileManager : NSObject
- (NSDirectoryEnumerator *)enumeratorAtURL:(NSURL *)url includingPropertiesForKeys:(NSArray *)keys
                                   options:(NSUInteger)options errorHandler:(BOOL (^)(NSURL *, NSError *))handler;
- (NSArray<NSURL *> *)URLsForDirectory:(NSUInteger)directory inDomains:(NSUInteger)domains;
+ (instancetype)defaultManager;
- (BOOL)removeItemAtURL:(NSURL *)url error:(NSError **)error;
@end
@interface NSBundle : NSObject
+ (instancetype)mainBundle;
@property(readonly) NSURL *resourceURL, *bundleURL;
- (id)objectForInfoDictionaryKey:(NSString *)key;
@end
@interface NSFileHandle : NSObject
+ (instancetype)fileHandleWithNullDevice;
@property(readonly) int fileDescriptor;
- (BOOL)closeAndReturnError:(NSError **)error;
- (NSData *)readDataToEndOfFileAndReturnError:(NSError **)error;
- (BOOL)writeData:(NSData *)data error:(NSError **)error;
@end
@interface NSPipe : NSObject
+ (instancetype)pipe;
@property(readonly) NSFileHandle *fileHandleForReading, *fileHandleForWriting;
@end
@interface NSTask : NSObject
@property(copy) NSURL *executableURL;
@property(copy) NSArray *arguments;
@property(copy) NSDictionary *environment;
@property(strong) id standardOutput, standardInput, standardError;
@property(copy) void (^terminationHandler)(NSTask *);
@property(readonly, getter=isRunning) BOOL running;
@property(readonly) int terminationStatus;
- (void)waitUntilExit;
- (BOOL)launchAndReturnError:(NSError **)error;
- (void)terminate;
@end
@interface NSThread : NSObject
+ (void)detachNewThreadWithBlock:(void (^)(void))block;
@end
@interface NSOperationQueue : NSObject
+ (instancetype)mainQueue;
- (void)addOperationWithBlock:(void (^)(void))block;
@end
@interface NSTimer : NSObject
+ (instancetype)scheduledTimerWithTimeInterval:(double)seconds repeats:(BOOL)repeats block:(void (^)(NSTimer *))block;
- (void)invalidate;
@end
@interface NSApplication : NSObject
+ (instancetype)sharedApplication;
@property(weak) id delegate;
@property(strong) NSMenu *mainMenu, *windowsMenu;
@property(readonly) NSImage *applicationIconImage;
- (BOOL)setActivationPolicy:(NSInteger)policy;
- (void)run;
- (void)terminate:(id)sender;
- (void)activateIgnoringOtherApps:(BOOL)flag;
@end
@interface NSWorkspace : NSObject
+ (instancetype)sharedWorkspace;
- (BOOL)openURL:(NSURL *)url;
@end
@interface NSMenu : NSObject
- (instancetype)initWithTitle:(NSString *)title;
- (NSMenuItem *)addItemWithTitle:(NSString *)title action:(SEL)action keyEquivalent:(NSString *)key;
- (void)addItem:(NSMenuItem *)item;
@end
@interface NSMenuItem : NSObject
+ (instancetype)separatorItem;
@property(strong) NSMenu *submenu;
@property(weak) id target;
@property NSUInteger keyEquivalentModifierMask;
@end
@interface NSScreen : NSObject
+ (instancetype)mainScreen;
@property(readonly) NSRect visibleFrame;
@end
@interface NSView : NSObject
- (instancetype)initWithFrame:(NSRect)frame;
- (void)addSubview:(NSView *)view;
@property NSRect frame;
@property(readonly) NSRect bounds;
@property NSUInteger autoresizingMask;
@end
@interface NSProgressIndicator : NSView
@property NSUInteger style;
@property(getter=isIndeterminate) BOOL indeterminate;
- (void)startAnimation:(id)sender;
@end
@interface NSTextField : NSView
+ (instancetype)labelWithString:(NSString *)string;
@property NSInteger alignment;
@end
@interface NSImageView : NSView
@property(strong) NSImage *image;
@end
@interface NSWindow : NSObject
@property(readonly,getter=isVisible) BOOL visible;
- (instancetype)initWithContentRect:(NSRect)rect styleMask:(NSUInteger)style backing:(NSUInteger)buffer defer:(BOOL)defer;
@property(copy) NSString *title;
@property(strong) NSView *contentView;
@property NSSize minSize;
@property NSUInteger collectionBehavior;
@property(getter=isReleasedWhenClosed) BOOL releasedWhenClosed;
- (void)center;
- (BOOL)setFrameAutosaveName:(NSString *)name;
- (void)makeKeyAndOrderFront:(id)sender;
- (BOOL)makeFirstResponder:(id)responder;
@end
@interface NSButton : NSView
@property(copy) NSString *keyEquivalent;
@end
@interface NSAlert : NSObject
- (void)beginSheetModalForWindow:(NSWindow *)window completionHandler:(void (^)(NSModalResponse))handler;
@property(copy) NSString *messageText, *informativeText;
- (NSButton *)addButtonWithTitle:(NSString *)title;
- (NSModalResponse)runModal;
@end
@interface UTType : NSObject
+ (instancetype)typeWithFilenameExtension:(NSString *)extension;
@end
@interface NSSavePanel : NSWindow
@property(copy) NSString *prompt;
@property BOOL canCreateDirectories;
@property(copy) NSArray<UTType *> *allowedContentTypes;
@property(copy) NSURL *directoryURL;
+ (instancetype)savePanel;
@property(copy) NSString *nameFieldStringValue;
@property(readonly) NSURL *URL;
- (void)beginSheetModalForWindow:(NSWindow *)window completionHandler:(void (^)(NSModalResponse))handler;
@end
@interface NSOpenPanel : NSSavePanel
+ (instancetype)openPanel;
@property BOOL canChooseFiles, canChooseDirectories, allowsMultipleSelection, resolvesAliases;
@property(readonly) NSArray<NSURL *> *URLs;
@end
@interface WKContentWorld : NSObject
+ (instancetype)pageWorld;
@end
@interface WKSecurityOrigin : NSObject
@property(readonly) NSString *protocol, *host;
@property(readonly) NSInteger port;
@end
@interface WKFrameInfo : NSObject
@property(readonly) WKSecurityOrigin *securityOrigin;
@property(readonly,getter=isMainFrame) BOOL mainFrame;
@property(readonly) NSURLRequest *request;
@end
@interface WKScriptMessage : NSObject
@property(readonly) id body;
@property(readonly) WKWebView *webView;
@property(readonly) WKFrameInfo *frameInfo;
@property(readonly) NSString *name;
@property(readonly) WKContentWorld *world;
@end
@interface WKUserContentController : NSObject
- (void)addScriptMessageHandlerWithReply:(id)handler contentWorld:(WKContentWorld *)world name:(NSString *)name;
- (void)removeScriptMessageHandlerForName:(NSString *)name contentWorld:(WKContentWorld *)world;
@end
@interface WKOpenPanelParameters : NSObject
@property(readonly) BOOL allowsMultipleSelection;
@end
@interface WKWebViewConfiguration : NSObject
@property(strong) WKUserContentController *userContentController;
@property(copy) NSString *applicationNameForUserAgent;
@end
@interface WKWebView : NSView
@property(readonly) WKWebViewConfiguration *configuration;
@property(readonly) NSWindow *window;
- (instancetype)initWithFrame:(NSRect)frame configuration:(WKWebViewConfiguration *)configuration;
@property(weak) id navigationDelegate, UIDelegate;
@property(readonly) NSURL *URL;
- (WKNavigation *)loadRequest:(NSURLRequest *)request;
- (void)evaluateJavaScript:(NSString *)script completionHandler:(void (^)(id, NSError *))completion;
- (void)stopLoading;
@end
@interface WKNavigationAction : NSObject
@property(readonly) WKFrameInfo *sourceFrame, *targetFrame;
@property(readonly) NSURLRequest *request;
@property(readonly) NSInteger navigationType;
@property(readonly) BOOL shouldPerformDownload;
@end
@interface WKNavigationResponse : NSObject
@property(readonly,getter=isForMainFrame) BOOL forMainFrame;
@property(readonly) NSURLResponse *response;
@end
@interface NSDate : NSObject
+ (instancetype)date;
@property(readonly) double timeIntervalSince1970;
- (NSComparisonResult)compare:(NSDate *)date;
- (double)timeIntervalSinceDate:(NSDate *)date;
@end
@interface NSDateComponents : NSObject
@property NSInteger year, month, day, hour, minute;
@end
@interface NSTimeZone : NSObject
+ (instancetype)defaultTimeZone;
@end
@interface NSCalendar : NSObject
+ (instancetype)calendarWithIdentifier:(NSString *)identifier;
@property(copy) NSTimeZone *timeZone;
- (NSDate *)startOfDayForDate:(NSDate *)date;
- (NSDate *)dateByAddingUnit:(NSCalendarUnit)unit value:(NSInteger)value toDate:(NSDate *)date options:(NSUInteger)options;
- (NSDateComponents *)components:(NSCalendarUnit)units fromDate:(NSDate *)date;
- (NSDateComponents *)components:(NSCalendarUnit)units fromDate:(NSDate *)start toDate:(NSDate *)end options:(NSUInteger)options;
@end
@interface EKSource : NSObject
@property(readonly) NSString *title, *sourceIdentifier;
@end
@interface EKCalendar : NSObject
@property(readonly) NSString *calendarIdentifier, *title;
@property(readonly) EKSource *source;
@end
@interface EKEvent : NSObject
@property(readonly) NSString *calendarItemIdentifier, *calendarItemExternalIdentifier, *title, *location;
@property(readonly) EKCalendar *calendar;
@property(readonly) NSDate *startDate, *endDate, *occurrenceDate;
@property(readonly,getter=isAllDay) BOOL allDay;
@property(readonly) BOOL hasRecurrenceRules, isDetached;
@property(readonly) NSInteger status;
@end
@interface EKEventStore : NSObject
+ (NSInteger)authorizationStatusForEntityType:(NSUInteger)type;
- (void)requestFullAccessToEventsWithCompletion:(void (^)(BOOL, NSError *))completion;
- (void)requestAccessToEntityType:(NSUInteger)type completion:(void (^)(BOOL, NSError *))completion;
- (NSArray<EKCalendar *> *)calendarsForEntityType:(NSUInteger)type;
- (NSPredicate *)predicateForEventsWithStartDate:(NSDate *)start endDate:(NSDate *)end calendars:(NSArray *)calendars;
- (NSArray<EKEvent *> *)eventsMatchingPredicate:(NSPredicate *)predicate;
@end
@interface WKDownload : NSObject
@property(weak) id delegate;
@end
#endif
