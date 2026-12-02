#define LAYER_BRIDGE_OBSERVER
#include "../native-host/probe-macos-layer-bridge.m"

@interface NativeWidgetMacNSWindow : NSWindow
@end
@implementation NativeWidgetMacNSWindow
@end
@interface BrowserNativeWidgetWindow : NativeWidgetMacNSWindow
@end
@implementation BrowserNativeWidgetWindow
@end

@interface FocusCaptureView : NSView
@property(nonatomic) BOOL notifiedFocus;
@end
@implementation FocusCaptureView
- (void)windowDidBecomeKey:(NSNotification *)notification { (void)notification; self.notifiedFocus = YES; }
- (void)windowDidResignKey:(NSNotification *)notification { (void)notification; self.notifiedFocus = NO; }
@end

// AppKit's persistent-state coder stores windows as external references.
@interface WindowArchiveDelegate : NSObject <NSKeyedArchiverDelegate>
@end
@implementation WindowArchiveDelegate
- (id)archiver:(NSKeyedArchiver *)archiver willEncodeObject:(id)object {
    (void)archiver;
    return [object isKindOfClass:NSWindow.class] ? nil : object;
}
@end

static NSUInteger forwardedRestorations;
static void (*appKitRestoration)(id, SEL, NSCoder *);
static void recordRestoration(id window, SEL selector, NSCoder *coder) {
    forwardedRestorations++;
    appKitRestoration(window, selector, coder);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSRect frame = NSMakeRect(50, 50, 800, 600);
        NSWindow *saved = [[NSWindow alloc] initWithContentRect:frame
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        saved.releasedWhenClosed = NO;
        NSKeyedArchiver *archive = [[NSKeyedArchiver alloc] initRequiringSecureCoding:YES];
        WindowArchiveDelegate *delegate = [WindowArchiveDelegate new];
        archive.delegate = delegate;
        [saved encodeRestorableStateWithCoder:archive];
        [archive finishEncoding];
        [saved close];

        Method method = class_getInstanceMethod(NSWindow.class, @selector(restoreStateWithCoder:));
        appKitRestoration = (void (*)(id, SEL, NSCoder *))method_setImplementation(method, (IMP)recordRestoration);
        windowlessMode = YES;
        installWindowlessInitializer();
        BrowserNativeWidgetWindow *browser = [[BrowserNativeWidgetWindow alloc] initWithContentRect:frame
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        browser.releasedWhenClosed = NO;
        if (browser.windowNumber != -1) return 1;
        sourceWindow = browser;
        NSDictionary *host = @{@"pid": @42, @"windowId": @123, @"timestamp": @0};
        NSMutableDictionary *focus = [@{@"pid": @42, @"windowId": @123, @"key": @YES,
            @"applicationActive": @YES, @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000)} mutableCopy];
        if (!currentInputFocus(focus, host)) return 10;
        for (NSDictionary *change in @[@{@"pid": @43}, @{@"windowId": @124}, @{@"key": @NO},
            @{@"applicationActive": @NO}, @{@"timestamp": @0}]) {
            NSMutableDictionary *invalid = [focus mutableCopy];
            [invalid addEntriesFromDictionary:change];
            if (currentInputFocus(invalid, host)) return 11;
        }
        if (currentInputFocus(focus, @{@"pid": @42, @"windowId": @123,
            @"timestamp": @([focus[@"timestamp"] doubleValue] + 1)})) return 12;
        NSWindow *focusHost = [[NSWindow alloc] initWithContentRect:frame
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        focusHost.releasedWhenClosed = NO;
        FocusCaptureView *focusView = [[FocusCaptureView alloc] initWithFrame:NSMakeRect(0, 0, 800, 600)];
        browser.contentView = focusView;
        inputView = focusView;
        originalInputClass = FocusCaptureView.class;
        identity = @"focus";
        session = @"focus-session";
        hostStatePath = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        NSMutableDictionary *hostSnapshot = [@{@"pid": @(getpid()), @"windowId": @(focusHost.windowNumber),
            @"key": @YES, @"applicationActive": @YES, @"viewHidden": @NO,
            @"sourcePid": @(getpid()), @"profile": identity, @"session": session,
            @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000)} mutableCopy];
        // A valid host can remain key while WindowServer temporarily marks
        // its surface offscreen during a transition. Preserve IME focus.
        writeObject(hostStatePath, hostSnapshot);
        updateRemoteFocus();
        if (!remoteFocused || !focusView.notifiedFocus) return 13;
        for (NSString *field in @[@"key", @"applicationActive", @"viewHidden"]) {
            hostSnapshot[field] = [field isEqual:@"viewHidden"] ? @YES : @NO;
            writeObject(hostStatePath, hostSnapshot);
            updateRemoteFocus();
            if (remoteFocused || focusView.notifiedFocus) return 14;
            hostSnapshot[field] = [field isEqual:@"viewHidden"] ? @NO : @YES;
            writeObject(hostStatePath, hostSnapshot);
            updateRemoteFocus();
            if (!remoteFocused || !focusView.notifiedFocus) return 15;
        }
        [NSFileManager.defaultManager removeItemAtPath:hostStatePath error:nil];
        hostStatePath = nil;
        originalInputClass = Nil;
        inputView = nil;
        remoteFocused = NO;
        [focusHost close];
        NSEvent *key = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
            modifierFlags:0 timestamp:0 windowNumber:-1 context:nil characters:@"\r"
            charactersIgnoringModifiers:@"\r" isARepeat:NO keyCode:36];
        bindKeyboardWindow(key);
        if (key.window != browser || browser.windowNumber != -1) return 9;
        NSError *error = nil;
        NSKeyedUnarchiver *coder = [[NSKeyedUnarchiver alloc] initForReadingFromData:archive.encodedData error:&error];
        if (!coder || error) return 2;
        [browser restoreStateWithCoder:coder];
        if (browser.windowNumber != -1) {
            fprintf(stderr, "session restoration allocated a browser main window\n");
            return 3;
        }
        NativeWidgetMacNSWindow *popup = [[NativeWidgetMacNSWindow alloc] initWithContentRect:frame
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        popup.releasedWhenClosed = NO;
        if (popup.windowNumber != -1) return 7;
        [popup restoreStateWithCoder:coder];
        if (popup.windowNumber != -1) return 8;
        [popup close];
        // Forward every non-browser window and every ordinary-window mode.
        [saved restoreStateWithCoder:coder];
        if (forwardedRestorations != 1) return 4;
        [browser restoreStateWithCoder:coder];
        if (forwardedRestorations != 1) return 5;
        windowlessMode = NO;
        [browser restoreStateWithCoder:coder];
        if (forwardedRestorations != 2) return 6;
        [browser close];
        puts("native session restoration kept browser main window unallocated; ordinary restoration forwarded");
    }
    return 0;
}
