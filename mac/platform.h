// Public API declarations used only by the SDK-free cross-build. No runtime
// implementations are bundled. When building on a Mac use the SDK directly.
#pragma once
#if __has_include(<AppKit/AppKit.h>) && __has_include(<WebKit/WebKit.h>)
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <unistd.h>
#else
@protocol NSApplicationDelegate @end
@protocol WKNavigationDelegate @end
@protocol WKUIDelegate @end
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
typedef long NSInteger;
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
@class NSString, NSDictionary, NSURL, NSData, NSError, NSNotification;
@class NSWindow, NSMenu, NSMenuItem, NSImage, WKNavigation, WKWindowFeatures;
extern NSString *NSHomeDirectory(void);
extern NSString *NSTemporaryDirectory(void);
typedef NSInteger NSModalResponse;
typedef NSInteger WKNavigationActionPolicy;
typedef NSInteger WKNavigationResponsePolicy;
typedef NSInteger WKDownloadRedirectPolicy;
enum {
    NSApplicationActivationPolicyRegular=0, NSBackingStoreBuffered=2,
    NSWindowStyleMaskTitled=1, NSWindowStyleMaskClosable=2,
    NSWindowStyleMaskMiniaturizable=4, NSWindowStyleMaskResizable=8,
    NSWindowCollectionBehaviorFullScreenPrimary=1<<7,
    NSViewMinXMargin=1, NSViewMaxXMargin=4, NSViewMinYMargin=8, NSViewMaxYMargin=32,
    NSProgressIndicatorStyleSpinning=1, NSTextAlignmentCenter=1,
    NSEventModifierFlagCommand=1<<20, NSEventModifierFlagControl=1<<18,
    NSEventModifierFlagOption=1<<19, NSAlertFirstButtonReturn=1000,
    NSModalResponseOK=1, NSURLErrorCancelled=-999,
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
@end
@interface NSString : NSObject
+ (instancetype)stringWithUTF8String:(const char *)value;
@property(readonly) NSUInteger length;
@property(readonly) NSString *pathExtension;
- (unichar)characterAtIndex:(NSUInteger)index;
- (BOOL)isEqualToString:(NSString *)other;
- (BOOL)hasPrefix:(NSString *)prefix;
@end
@interface NSArray<__covariant ObjectType> : NSObject
+ (instancetype)arrayWithObjects:(const id [])objects count:(NSUInteger)count;
@end
@interface NSDictionary : NSObject
+ (instancetype)dictionaryWithObjects:(const id [])objects forKeys:(const id [])keys count:(NSUInteger)count;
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
+ (instancetype)dataWithContentsOfURL:(NSURL *)url;
- (BOOL)writeToURL:(NSURL *)url atomically:(BOOL)atomic;
@end
@interface NSFileManager : NSObject
+ (instancetype)defaultManager;
- (BOOL)removeItemAtURL:(NSURL *)url error:(NSError **)error;
@end
@interface NSBundle : NSObject
+ (instancetype)mainBundle;
@property(readonly) NSURL *resourceURL;
@end
@interface NSFileHandle : NSObject
+ (instancetype)fileHandleWithNullDevice;
@property(readonly) int fileDescriptor;
- (BOOL)closeAndReturnError:(NSError **)error;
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
@interface NSAlert : NSObject
@property(copy) NSString *messageText, *informativeText;
- (id)addButtonWithTitle:(NSString *)title;
- (NSModalResponse)runModal;
@end
@interface NSSavePanel : NSWindow
+ (instancetype)savePanel;
@property(copy) NSString *nameFieldStringValue;
@property(readonly) NSURL *URL;
- (void)beginSheetModalForWindow:(NSWindow *)window completionHandler:(void (^)(NSModalResponse))handler;
@end
@interface NSOpenPanel : NSSavePanel
+ (instancetype)openPanel;
@property BOOL canChooseFiles, canChooseDirectories, allowsMultipleSelection;
@property(readonly) NSArray<NSURL *> *URLs;
@end
@interface WKFrameInfo : NSObject
@property(readonly,getter=isMainFrame) BOOL mainFrame;
@property(readonly) NSURLRequest *request;
@end
@interface WKOpenPanelParameters : NSObject
@property(readonly) BOOL allowsMultipleSelection;
@end
@interface WKWebViewConfiguration : NSObject
@property(copy) NSString *applicationNameForUserAgent;
@end
@interface WKWebView : NSView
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
@interface WKDownload : NSObject
@property(weak) id delegate;
@end
#endif
