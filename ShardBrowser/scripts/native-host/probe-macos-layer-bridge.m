// Shared macOS native-layer transport and standalone verification host.
// Production use remains opt-in and restricted to the verified engine hash.
// CAContext/CALayerHost are private system interfaces also used by Chromium:
// ui/base/cocoa/remote_layer_api.h and ui/accelerated_widget_mac/display_ca_layer_tree.mm.
// No frame capture, image decoding, CDP input, or system WebView is used for rendering.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <ImageIO/ImageIO.h>
#import <CommonCrypto/CommonDigest.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <signal.h>
#include <unistd.h>
#include <sys/stat.h>

typedef struct {
    uint32_t highLongOfPSN;
    uint32_t lowLongOfPSN;
} ShardXProcessSerialNumber;

typedef int32_t (*ShardXGetCurrentProcess)(ShardXProcessSerialNumber *);
typedef int32_t (*ShardXTransformProcessType)(const ShardXProcessSerialNumber *, uint32_t);
typedef int32_t (*ShardXSetFrontProcess)(const ShardXProcessSerialNumber *);

static void promoteProcessToForeground(void) {
    void *applicationServices = dlopen(
        "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
        RTLD_LAZY | RTLD_LOCAL);
    if (!applicationServices) return;
    ShardXGetCurrentProcess getCurrentProcess =
        (ShardXGetCurrentProcess)dlsym(applicationServices, "GetCurrentProcess");
    ShardXTransformProcessType transformProcessType =
        (ShardXTransformProcessType)dlsym(applicationServices, "TransformProcessType");
    ShardXSetFrontProcess setFrontProcess =
        (ShardXSetFrontProcess)dlsym(applicationServices, "SetFrontProcess");
    if (!getCurrentProcess || !transformProcessType || !setFrontProcess) {
        dlclose(applicationServices);
        return;
    }
    ShardXProcessSerialNumber process = {0, 0};
    if (getCurrentProcess(&process) == 0) {
        // A command-line AppKit process starts as a background-only process.
        // Transform it before asking WindowServer to make the host key/frontmost.
        transformProcessType(&process, 1u);
        setFrontProcess(&process);
    }
    dlclose(applicationServices);
}

@interface NSObject (ProbeRemoteLayer)
+ (instancetype)contextWithCGSConnection:(uint32_t)connection options:(NSDictionary *)options;
- (uint32_t)contextId;
- (void)setContextId:(uint32_t)contextId;
- (void)setLayer:(CALayer *)layer;
- (CALayer *)layer;
@end

static NSDictionary *readObject(NSString *path) {
    if (![path isKindOfClass:NSString.class] || path.length == 0) return nil;
    struct stat attributes;
    if (stat(path.fileSystemRepresentation, &attributes) != 0
        || !S_ISREG(attributes.st_mode) || attributes.st_size > 32768) return nil;
    // All writers replace their files atomically. Reuse unchanged descriptors
    // instead of decoding the same heartbeat on every AppKit/IME query.
    static NSMutableDictionary *cache;
    if (!cache) cache = [NSMutableDictionary dictionary];
    NSArray *version = @[@(attributes.st_ino), @(attributes.st_size),
        @(attributes.st_mtimespec.tv_sec), @(attributes.st_mtimespec.tv_nsec)];
    NSDictionary *cached = cache[path];
    if ([cached[@"version"] isEqual:version]) return cached[@"value"];
    NSData *data = [NSData dataWithContentsOfFile:path];
    id object = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    if (![object isKindOfClass:NSDictionary.class]) return nil;
    if (cache.count >= 128) [cache removeAllObjects];
    cache[path] = @{@"version": version, @"value": object};
    return object;
}

static void writeObject(NSString *path, NSDictionary *object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
    [data writeToFile:path options:NSDataWritingAtomic error:nil];
}

static NSString *inputPortName(NSString *path, NSString *token) {
    NSData *data = [[path stringByAppendingString:token] dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *name = [NSMutableString stringWithFormat:@"shardx.input.%u.", getuid()];
    for (unsigned index = 0; index < sizeof(digest); index++) [name appendFormat:@"%02x", digest[index]];
    return name;
}

static __attribute__((unused)) BOOL finiteNumber(id value) {
    if (![value isKindOfClass:NSNumber.class]
        || CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) return NO;
    return isfinite([value doubleValue]);
}

static __attribute__((unused)) BOOL integerInRange(id value, double minimum, double maximum) {
    if (!finiteNumber(value)) return NO;
    double number = [value doubleValue];
    return trunc(number) == number && number >= minimum && number <= maximum;
}

static __attribute__((unused)) BOOL liveDescriptor(NSDictionary *source) {
    if (!integerInRange(source[@"pid"], 1, INT_MAX) || !integerInRange(source[@"generation"], 1, 1)
        || !integerInRange(source[@"contextId"], 1, UINT32_MAX)
        || ![source[@"profile"] isKindOfClass:NSString.class] || [source[@"profile"] length] == 0
        || [source[@"profile"] length] > 128
        || ![source[@"session"] isKindOfClass:NSString.class] || [source[@"session"] length] == 0
        || !finiteNumber(source[@"timestamp"])
        || fabs([source[@"timestamp"] doubleValue] - NSDate.date.timeIntervalSince1970 * 1000) > 2000
        || ![source[@"viewport"] isKindOfClass:NSArray.class] || [source[@"viewport"] count] != 4) return NO;
    for (id value in source[@"viewport"]) {
        if (!finiteNumber(value)) return NO;
    }
    return [source[@"viewport"][2] doubleValue] > 0 && [source[@"viewport"][3] doubleValue] > 0;
}

static __attribute__((unused)) NSArray *rectArray(NSRect rect) {
    return @[@(rect.origin.x), @(rect.origin.y), @(rect.size.width), @(rect.size.height)];
}

static __attribute__((unused)) NSView *findView(NSView *root, NSString *name, NSUInteger depth) {
    if (!root || depth > 24) return nil;
    if ([NSStringFromClass(root.class) isEqual:name]) return root;
    for (NSView *child in root.subviews) {
        NSView *found = findView(child, name, depth + 1);
        if (found) return found;
    }
    return nil;
}

static NSArray *nativeWindowDescriptions(void) {
    NSMutableArray *windows = [NSMutableArray array];
    for (NSWindow *window in NSApp.windows) {
        [windows addObject:@{
            @"id": @(window.windowNumber), @"class": NSStringFromClass(window.class),
            @"hasWebContent": findView(window.contentView, @"WebContentsViewCocoa", 0) ? @YES : @NO,
            @"frame": rectArray(window.frame), @"visible": @(window.visible)
        }];
    }
    return windows;
}

// AppKit can report a key window before WindowServer has made the host process
// frontmost. Keep activation in one path so native input never races that
// transition when the workbench changes profiles or receives a click.
static void activateHostWindow(NSWindow *window, NSView *responder) {
    if (!window) return;
    if (NSApp.activationPolicy != NSApplicationActivationPolicyRegular)
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    promoteProcessToForeground();
    [NSApp activateIgnoringOtherApps:YES];
    NSRunningApplication *application = NSRunningApplication.currentApplication;
    if (application) {
        [application activateWithOptions:NSApplicationActivateIgnoringOtherApps
            | NSApplicationActivateAllWindows];
    }
    [window orderFrontRegardless];
    [window makeKeyAndOrderFront:nil];
    if (responder && responder.window == window) [window makeFirstResponder:responder];
    __weak NSWindow *weakWindow = window;
    __weak NSView *weakResponder = responder;
    dispatch_async(dispatch_get_main_queue(), ^{
        NSWindow *currentWindow = weakWindow;
        if (!currentWindow) return;
        promoteProcessToForeground();
        [NSApp activateIgnoringOtherApps:YES];
        NSRunningApplication *currentApplication = NSRunningApplication.currentApplication;
        if (currentApplication) {
            [currentApplication activateWithOptions:NSApplicationActivateIgnoringOtherApps
                | NSApplicationActivateAllWindows];
        }
        [currentWindow orderFrontRegardless];
        [currentWindow makeKeyAndOrderFront:nil];
        NSView *currentResponder = weakResponder;
        if (currentResponder && currentResponder.window == currentWindow)
            [currentWindow makeFirstResponder:currentResponder];
    });
}

// Headless Chromium owns an in-memory clipboard. Bridge text through Cocoa's
// selection services instead of assuming its clipboard is the system board.
// Paste text is captured when the host receives Cmd+V, before asynchronous IPC.
static NSString *lastClipboardStatus;
static NSUInteger clipboardTextLength;
static __weak NSView *lastCopiedView;
static NSString *lastCopiedText;
static double lastCopiedAt;
static NSInteger lastCopySnapshotCount;
static __attribute__((unused)) BOOL nativeClipboardCommand(NSView *view, NSString *command, NSString *text) {
    if ([command isEqual:@"paste:"]) {
        clipboardTextLength = text.length;
        if (![text isKindOfClass:NSString.class] || text.length > 4096
            || ![view respondsToSelector:@selector(insertText:replacementRange:)]) return NO;
        [(id<NSTextInputClient>)view insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
        lastClipboardStatus = @"text-pasted";
        return YES;
    }
    if (![command isEqual:@"copy:"] && ![command isEqual:@"cut:"]) return NO;
    SEL writer = @selector(writeSelectionToPasteboard:types:);
    NSPasteboard *selection = [NSPasteboard pasteboardWithUniqueName];
    BOOL written = [view respondsToSelector:writer] && ((BOOL (*)(id, SEL, id, id))objc_msgSend)(
        view, writer, selection, @[NSPasteboardTypeString]);
    NSString *selected = written ? [selection stringForType:NSPasteboardTypeString] : nil;
    // Headless text-input metadata can lag a renderer-side SelectAll. The
    // native accessibility selection is updated independently by Chromium.
    if (!selected && [view respondsToSelector:@selector(accessibilityFocusedUIElement)]) {
        id focused = [view accessibilityFocusedUIElement];
        SEL selectedText = NSSelectorFromString(@"accessibilitySelectedText");
        id value = [focused respondsToSelector:selectedText]
            ? ((id (*)(id, SEL))objc_msgSend)(focused, selectedText) : nil;
        if ([value isKindOfClass:NSString.class] && [value length] > 0) selected = value;
    }
    if (!selected && [view respondsToSelector:@selector(selectedRange)]
        && [view respondsToSelector:@selector(attributedSubstringForProposedRange:actualRange:)]) {
        id<NSTextInputClient> client = (id<NSTextInputClient>)view;
        NSRange range = client.selectedRange, actual = NSMakeRange(NSNotFound, 0);
        if (range.location != NSNotFound && range.length > 0) {
            NSAttributedString *value = [client attributedSubstringForProposedRange:range actualRange:&actual];
            if (NSEqualRanges(range, actual)) selected = value.string;
        }
    }
    if (selected) {
        NSInteger previousCount = NSPasteboard.generalPasteboard.changeCount;
        [NSPasteboard.generalPasteboard clearContents];
        BOOL copied = [NSPasteboard.generalPasteboard setString:selected forType:NSPasteboardTypeString];
        lastClipboardStatus = copied ? @"selection-copied" : @"system-clipboard-write-failed";
        if (copied) {
            lastCopiedView = view;
            lastCopiedText = [selected copy];
            lastCopiedAt = NSProcessInfo.processInfo.systemUptime * 1000;
            lastCopySnapshotCount = previousCount;
        }
    } else {
        lastClipboardStatus = written ? @"selection-board-empty" : @"selection-unavailable";
    }
    [selection releaseGlobally];
    if (!selected) return NO;
    if ([command isEqual:@"cut:"]) [view doCommandBySelector:@selector(deleteBackward:)];
    return YES;
}

static __attribute__((unused)) NSString *nativePasteText(NSView *view, NSDictionary *operation) {
    // A fast Cmd+C/X then Cmd+V can capture the board before the queued
    // renderer copy finishes. Reuse that copy only when no external board
    // change occurred between the user's copy and paste commands.
    if (lastCopiedView == view && finiteNumber(operation[@"clipboardCapturedAt"])
        && finiteNumber(operation[@"clipboardChangeCount"])
        && lastCopiedAt > [operation[@"clipboardCapturedAt"] doubleValue]
        && lastCopySnapshotCount == [operation[@"clipboardChangeCount"] integerValue])
        return lastCopiedText;
    return [operation[@"clipboardText"] isKindOfClass:NSString.class] ? operation[@"clipboardText"] : nil;
}

#ifdef LAYER_BRIDGE_OBSERVER
typedef id __attribute__((ns_returns_retained)) (*WindowInitializer)(id, SEL, NSRect, NSUInteger, NSUInteger, BOOL);
static WindowInitializer originalWindowInitializer;
static void (*originalRestoreWindowState)(id, SEL, NSCoder *);
static BOOL windowlessMode;
static BOOL (*originalActivationPolicy)(id, SEL, NSApplicationActivationPolicy);
static BOOL workspaceActivationPolicy(id application, SEL selector, NSApplicationActivationPolicy policy) {
    return originalActivationPolicy(application, selector,
        windowlessMode ? NSApplicationActivationPolicyAccessory : policy);
}

static BOOL isBrowserWindow(id object) {
    // Popups use the widget base directly. Leave Chromium's auxiliary overlay
    // windows on their own lifecycle; they do not carry web contents.
    Class overlay = NSClassFromString(@"NativeWidgetMacOverlayNSWindow");
    if (overlay && [object isKindOfClass:overlay]) return NO;
    Class browser = NSClassFromString(@"NativeWidgetMacNSWindow")
        ?: NSClassFromString(@"BrowserNativeWidgetWindow");
    return browser && [object isKindOfClass:browser];
}

static id __attribute__((ns_returns_retained)) initializeDeferredBrowser(id object, SEL selector,
    NSRect rect, NSUInteger style, NSUInteger backing, BOOL deferred) {
    BOOL browser = isBrowserWindow(object);
    id result = originalWindowInitializer(object, selector, rect, style, backing, browser ? YES : deferred);
    // AppKit's window-menu enumeration otherwise wakes even a headless deferred
    // NSWindow. Excluding it prevents that allocation; it does not hide a
    // previously-created WindowServer main window.
    if (browser) [(NSWindow *)result setExcludedFromWindowsMenu:YES];
    return result;
}

static void restoreBrowserWindowState(id window, SEL selector, NSCoder *coder) {
    // Session restore also restores an encoded Cocoa window. AppKit wakes its
    // deferred WindowServer window even when Chromium marked it headless.
    // The host owns window geometry in this mode; Chromium still restores tabs
    // and their navigation state independently of this native-window archive.
    if (windowlessMode && isBrowserWindow(window)) return;
    originalRestoreWindowState(window, selector, coder);
}

static void installWindowlessInitializer(void) {
    Method activation = class_getInstanceMethod(NSApplication.class, @selector(setActivationPolicy:));
    originalActivationPolicy = (BOOL (*)(id, SEL, NSApplicationActivationPolicy))method_setImplementation(
        activation, (IMP)workspaceActivationPolicy);
    Method method = class_getInstanceMethod(NSWindow.class,
        @selector(initWithContentRect:styleMask:backing:defer:));
    originalWindowInitializer = (WindowInitializer)method_setImplementation(method, (IMP)initializeDeferredBrowser);
    Method restoration = class_getInstanceMethod(NSWindow.class, @selector(restoreStateWithCoder:));
    originalRestoreWindowState = (void (*)(id, SEL, NSCoder *))method_setImplementation(
        restoration, (IMP)restoreBrowserWindowState);
}

static NSString *snapshotPath, *identity, *session, *hostStatePath;
static NSWindow *sourceWindow;
static id originalDelegate, exportedContext;
static NSView *sourceView, *inputView, *primarySourceView;
static NSWindow *inputWindow(void) { return sourceView.window ?: sourceWindow; }
static CALayer *originalParent;
static NSUInteger originalIndex;
static NSInteger originalWindowId;
static BOOL restored, retired, stopping;
static BOOL remoteFocused;
static Class originalInputClass;
static NSUInteger samples;
static BOOL inputAcknowledgements = YES;
static NSString *lastInputError;
static BOOL originalExcludedFromMenu;
static NSRect originalWindowFrame;
static char scrollLocationKey;
static char scrollRequestKey;
static char keyboardWindowKey;
static NSArray *keyboardOperations;
static CFMessagePortRef inputPort;
static double lastInputLatencyMs;
static NSUInteger inputCount;
static NSDictionary *lastKeyboardState;
static NSUInteger keyboardInterpretations;
static BOOL interpretingKeyDown;
static NSDictionary *inputHostFocus;

static id keyboardWindow(id event, SEL selector) {
    (void)selector;
    return objc_getAssociatedObject(event, &keyboardWindowKey);
}

static void bindKeyboardWindow(NSEvent *event) {
    Class original = object_getClass(event);
    NSString *name = [@"ShardXKey_" stringByAppendingString:NSStringFromClass(original)];
    Class wrapper = NSClassFromString(name);
    if (!wrapper) {
        wrapper = objc_allocateClassPair(original, name.UTF8String, 0);
        Method method = class_getInstanceMethod(original, @selector(window));
        class_addMethod(wrapper, @selector(window), (IMP)keyboardWindow, method_getTypeEncoding(method));
        objc_registerClassPair(wrapper);
    }
    // A deferred NSWindow has no WindowServer ID. Preserve its Cocoa identity:
    // Chromium's command dispatcher uses event.window to detect redispatch.
    // Looking it up by -1 loses that identity and loops unhandled keys forever.
    objc_setAssociatedObject(event, &keyboardWindowKey, inputWindow(), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    object_setClass(event, wrapper);
}

static void interpretRemoteKeyEvents(id object, SEL selector, NSArray *events) {
    if (object == inputView && keyboardOperations) {
        keyboardInterpretations++;
        SEL handling = NSSelectorFromString(@"isHandlingKeyDown");
        interpretingKeyDown = [object respondsToSelector:handling]
            && ((BOOL (*)(id, SEL))objc_msgSend)(object, handling);
        id<NSTextInputClient> client = object;
        for (NSDictionary *operation in keyboardOperations) {
            NSString *action = operation[@"action"], *text = operation[@"text"];
            if ([action isEqual:@"insert"] && [text isKindOfClass:NSString.class] && text.length <= 4096)
                [client insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
            else if ([action isEqual:@"marked"] && [text isKindOfClass:NSString.class] && text.length <= 4096) {
                NSArray *selection = operation[@"selection"];
                NSRange range = NSMakeRange(text.length, 0);
                if ([selection isKindOfClass:NSArray.class] && selection.count == 2
                    && integerInRange(selection[0], 0, text.length)
                    && integerInRange(selection[1], 0, text.length - [selection[0] unsignedIntegerValue]))
                    range = NSMakeRange([selection[0] unsignedIntegerValue], [selection[1] unsignedIntegerValue]);
                [client setMarkedText:text selectedRange:range replacementRange:NSMakeRange(NSNotFound, 0)];
            } else if ([action isEqual:@"unmark"]) [client unmarkText];
            else if ([action isEqual:@"command"] && [operation[@"selector"] isKindOfClass:NSString.class]) {
                if ([operation[@"selector"] isEqual:@"paste:"])
                    nativeClipboardCommand(object, @"paste:", nativePasteText(object, operation));
                else [object doCommandBySelector:NSSelectorFromString(operation[@"selector"])];
            }
        }
        return;
    }
    Class superclass = class_getSuperclass(object_getClass(object));
    ((void (*)(id, SEL, id))class_getMethodImplementation(superclass, selector))(object, selector, events);
}

static NSPoint scrollLocation(id event, SEL selector) {
    (void)selector;
    return [objc_getAssociatedObject(event, &scrollLocationKey) pointValue];
}

static CGFloat scrollDelta(id event, SEL selector) {
    NSDictionary *request = objc_getAssociatedObject(event, &scrollRequestKey);
    NSString *key = selector == @selector(scrollingDeltaX) ? @"deltaX"
        : selector == @selector(scrollingDeltaY) ? @"deltaY"
        : selector == @selector(deltaX) ? @"wheelX" : @"wheelY";
    return [request[key] ?: request[selector == @selector(deltaX) ? @"deltaX" : @"deltaY"] doubleValue];
}

static BOOL scrollBoolean(id event, SEL selector) {
    NSDictionary *request = objc_getAssociatedObject(event, &scrollRequestKey);
    return [request[selector == @selector(hasPreciseScrollingDeltas) ? @"precise" : @"inverted"] boolValue];
}

static NSEventPhase scrollPhase(id event, SEL selector) {
    NSDictionary *request = objc_getAssociatedObject(event, &scrollRequestKey);
    return [request[selector == @selector(phase) ? @"phase" : @"momentum"] unsignedIntegerValue];
}

static NSEvent *scrollEvent(NSDictionary *request) {
    CGEventRef native = CGEventCreateScrollWheelEvent(NULL,
        [request[@"precise"] boolValue] ? kCGScrollEventUnitPixel : kCGScrollEventUnitLine,
        2, (int32_t)[request[@"deltaY"] doubleValue], (int32_t)[request[@"deltaX"] doubleValue]);
    if (!native) return nil;
    CGEventSetFlags(native, [request[@"modifiers"] unsignedLongLongValue]);
    CGEventSetIntegerValueField(native, kCGScrollWheelEventScrollPhase, [request[@"phase"] longLongValue]);
    CGEventSetIntegerValueField(native, kCGScrollWheelEventMomentumPhase, [request[@"momentum"] longLongValue]);
    NSEvent *event = [NSEvent eventWithCGEvent:native];
    CFRelease(native);
    Class original = object_getClass(event);
    NSString *name = [@"ShardXScroll_" stringByAppendingString:NSStringFromClass(original)];
    Class wrapper = NSClassFromString(name);
    if (!wrapper) {
        wrapper = objc_allocateClassPair(original, name.UTF8String, 0);
        Method method = class_getInstanceMethod(original, @selector(locationInWindow));
        class_addMethod(wrapper, @selector(locationInWindow), (IMP)scrollLocation, method_getTypeEncoding(method));
        for (NSString *name in @[@"scrollingDeltaX", @"scrollingDeltaY", @"deltaX", @"deltaY",
            @"hasPreciseScrollingDeltas", @"isDirectionInvertedFromDevice", @"phase", @"momentumPhase"]) {
            SEL selector = NSSelectorFromString(name);
            IMP implementation = [@[@"scrollingDeltaX", @"scrollingDeltaY", @"deltaX", @"deltaY"] containsObject:name] ? (IMP)scrollDelta
                : [name isEqual:@"phase"] || [name isEqual:@"momentumPhase"] ? (IMP)scrollPhase : (IMP)scrollBoolean;
            class_addMethod(wrapper, selector, implementation,
                method_getTypeEncoding(class_getInstanceMethod(original, selector)));
        }
        objc_registerClassPair(wrapper);
    }
    NSPoint point = [inputView convertPoint:NSMakePoint([request[@"x"] doubleValue], [request[@"y"] doubleValue]) toView:nil];
    objc_setAssociatedObject(event, &scrollLocationKey, [NSValue valueWithPoint:point], OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    // Quartz's wheel constructor takes integers and translates CG phases.
    // Preserve AppKit's fractional trackpad deltas and phase enums verbatim.
    objc_setAssociatedObject(event, &scrollRequestKey, [request copy], OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    object_setClass(event, wrapper);
    bindKeyboardWindow(event);
    return event;
}

static BOOL remoteKeyTracking(id object, SEL selector) {
    if (object == inputView) return remoteFocused;
    Class superclass = class_getSuperclass(object_getClass(object));
    IMP implementation = class_getMethodImplementation(superclass, selector);
    return ((BOOL (*)(id, SEL))implementation)(object, selector);
}

static id remoteInputContext(id object, SEL selector) {
    // The visible host owns the OS input method. Activating a second
    // NSTextInputContext in a deferred Chromium window can steal key focus
    // during composition; source-side insertion still uses NSTextInputClient.
    if (object == inputView && windowlessMode && !restored) return nil;
    Class superclass = class_getSuperclass(object_getClass(object));
    IMP implementation = class_getMethodImplementation(superclass, selector);
    return ((id (*)(id, SEL))implementation)(object, selector);
}

static void bindInputView(NSView *current) {
    if (!current || current == inputView) return;
    if (inputView && originalInputClass) object_setClass(inputView, originalInputClass);
    inputView = current;
    originalInputClass = object_getClass(current);
    // The renderer was replaced (for example after the first navigation).
    // The new view must receive its own focus notification even if the host
    // window has remained key throughout the navigation.
    remoteFocused = NO;
    SEL selector = NSSelectorFromString(@"isKeyTrackingWindowKey");
    Method method = class_getInstanceMethod(originalInputClass, selector);
    if (!method) return;
    NSString *name = [@"ShardXLayerBridge_" stringByAppendingString:NSStringFromClass(originalInputClass)];
    Class bridge = NSClassFromString(name);
    if (!bridge) {
        bridge = objc_allocateClassPair(originalInputClass, name.UTF8String, 0);
        if (!bridge) return;
        class_addMethod(bridge, selector, (IMP)remoteKeyTracking, method_getTypeEncoding(method));
        Method context = class_getInstanceMethod(originalInputClass, @selector(inputContext));
        if (context) class_addMethod(bridge, @selector(inputContext), (IMP)remoteInputContext, method_getTypeEncoding(context));
        Method interpretation = class_getInstanceMethod(originalInputClass, @selector(interpretKeyEvents:));
        class_addMethod(bridge, @selector(interpretKeyEvents:), (IMP)interpretRemoteKeyEvents,
            method_getTypeEncoding(interpretation));
        objc_registerClassPair(bridge);
    }
    object_setClass(current, bridge);
}

static BOOL currentInputFocus(NSDictionary *focus, NSDictionary *host) {
    return [focus[@"pid"] isEqual:host[@"pid"]]
        && [focus[@"windowId"] isEqual:host[@"windowId"]]
        && [focus[@"key"] boolValue] && [focus[@"applicationActive"] boolValue]
        && finiteNumber(focus[@"timestamp"])
        && [focus[@"timestamp"] doubleValue] > [host[@"timestamp"] doubleValue]
        && fabs([focus[@"timestamp"] doubleValue] - NSDate.date.timeIntervalSince1970 * 1000) < 250;
}

static void updateRemoteFocus(void) {
    NSDictionary *host = readObject(hostStatePath);
    BOOL immediate = currentInputFocus(inputHostFocus, host);
    // Input can arrive before the next periodic host snapshot. Apply the
    // newer focus state only for the already-bound host process and window.
    if ([inputHostFocus[@"pid"] isEqual:host[@"pid"]]
        && [inputHostFocus[@"windowId"] isEqual:host[@"windowId"]]
        && [inputHostFocus[@"timestamp"] doubleValue] > [host[@"timestamp"] doubleValue]) {
        NSMutableDictionary *current = [host mutableCopy];
        current[@"key"] = inputHostFocus[@"key"];
        current[@"applicationActive"] = inputHostFocus[@"applicationActive"];
        current[@"timestamp"] = inputHostFocus[@"timestamp"];
        host = current;
    }
    pid_t pid = [host[@"pid"] isKindOfClass:NSNumber.class] ? [host[@"pid"] intValue] : 0;
    BOOL focused = originalInputClass && pid > 0 && kill(pid, 0) == 0 && [host[@"key"] boolValue]
        && ![host[@"viewHidden"] boolValue]
        && [host[@"sourcePid"] intValue] == getpid() && [host[@"session"] isEqual:session]
        && [host[@"profile"] isEqual:identity]
        && fabs(host[@"timestamp"] ? [host[@"timestamp"] doubleValue] - NSDate.date.timeIntervalSince1970 * 1000 : INFINITY) < 2000
        // The host publishes its own AppKit activation state. A cached
        // NSRunningApplication in this deferred process can report inactive
        // between keys and prematurely commit an in-progress IME composition.
        && (immediate || [host[@"applicationActive"] boolValue]);
    // WindowServer can omit a window during Stage Manager and IME
    // transitions without an AppKit key-window change. The live, session-bound
    // host owns activation and visibility; querying WindowServer here would
    // prematurely commit the renderer's composition during those transitions.
    if (focused == remoteFocused || !inputView || restored) return;
    remoteFocused = focused;
    SEL selector = NSSelectorFromString(focused ? @"windowDidBecomeKey:" : @"windowDidResignKey:");
    if ([inputView respondsToSelector:selector]) {
        NSNotification *notification = [NSNotification notificationWithName:
            focused ? NSWindowDidBecomeKeyNotification : NSWindowDidResignKeyNotification object:inputWindow()];
        ((void (*)(id, SEL, id))objc_msgSend)(inputView, selector, notification);
    }
    if (focused) {
        [inputWindow() makeFirstResponder:inputView];
        [inputView becomeFirstResponder];
    }
}

static NSDictionary *sourceState(void) {
    NSRect viewport = inputView ? [inputView convertRect:inputView.bounds toView:sourceView] : NSZeroRect;
    NSMutableDictionary *state = [@{
        @"pid": @(getpid()), @"profile": identity, @"session": session, @"generation": @1,
        @"sample": @(++samples), @"contextId": exportedContext ? @([exportedContext contextId]) : @0,
        @"sourceWindowId": @(originalWindowId), @"sourceVisible": @(sourceWindow.visible),
        @"currentSourceWindowId": sourceWindow ? @(sourceWindow.windowNumber) : @0,
        @"windowlessRequested": @(windowlessMode),
        @"activationPolicy": @(NSApp.activationPolicy),
        @"extensionPopup": @(primarySourceView && sourceView != primarySourceView),
        @"restoredWindowId": restored ? @(sourceWindow.windowNumber) : @0,
        @"sourceKey": @(sourceWindow.keyWindow), @"applicationActive": @(NSApp.active),
        @"remoteHostFocusVerified": @(remoteFocused),
        @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000),
        @"inputIsFirstResponder": @(inputView && inputWindow().firstResponder == inputView),
        @"inputHostDisconnected": @([inputView respondsToSelector:NSSelectorFromString(@"hostIsDisconnected")]
            && ((BOOL (*)(id, SEL))objc_msgSend)(inputView, NSSelectorFromString(@"hostIsDisconnected"))),
        @"sourceClass": sourceWindow ? NSStringFromClass(sourceWindow.class) : @"",
        @"inputClass": inputView ? NSStringFromClass(inputView.class) : @"",
        @"inputViewAttached": @(inputView && inputView.window == inputWindow()),
        @"contentViewCurrent": @(sourceView == inputWindow().contentView),
        @"exportedLayerCurrent": @([exportedContext layer] == sourceView.layer),
        @"contentLayerCount": @(sourceView.layer.sublayers.count),
        @"viewport": rectArray(viewport), @"contentSize": rectArray(sourceView.bounds),
        @"windowFrame": sourceWindow ? rectArray(sourceWindow.frame) : @[],
        @"backingScaleFactor": sourceWindow ? @(sourceWindow.backingScaleFactor) : @1,
        @"nativeWindows": nativeWindowDescriptions(),
        @"lastInputError": lastInputError ?: @"", @"clipboardStatus": lastClipboardStatus ?: @"",
        @"inputTransport": inputPort ? @"mach-message-port" : @"file-fallback",
        @"inputCount": @(inputCount), @"lastInputLatencyMs": @(lastInputLatencyMs),
        @"clipboardTextLength": @(clipboardTextLength),
        @"keyboard": lastKeyboardState ?: @{},
        @"keyboardInterpretations": @(keyboardInterpretations), @"interpretingKeyDown": @(interpretingKeyDown),
        @"retireRequested": @(retired), @"restored": @(restored),
        @"nativeHostingAccepted": @NO
    } mutableCopy];
    if (remoteFocused && inputView) {
        id<NSTextInputClient> client = (id<NSTextInputClient>)inputView;
        NSRange selection = client.selectedRange;
        state[@"selection"] = @[@(selection.location), @(selection.length)];
        if (selection.location != NSNotFound) {
            NSRect screenCaret = [client firstRectForCharacterRange:selection actualRange:NULL];
            NSRect windowCaret = [inputWindow() convertRectFromScreen:screenCaret];
            state[@"caret"] = rectArray([inputView convertRect:windowCaret fromView:nil]);
        }
    }
    return state;
}

static void restoreSource(void) {
    if (!sourceWindow || restored) return;
    if (primarySourceView && sourceView != primarySourceView) {
        [exportedContext setLayer:nil];
        sourceView = primarySourceView;
        bindInputView(findView(sourceView, @"RenderWidgetHostViewCocoa", 0));
    }
    CALayer *layer = sourceView.layer;
    remoteFocused = NO;
    if (inputView && originalInputClass) object_setClass(inputView, originalInputClass);
    [exportedContext setLayer:nil];
    exportedContext = nil;
    [layer removeFromSuperlayer];
    if (originalParent) {
        [originalParent insertSublayer:layer
                              atIndex:(unsigned)MIN(originalIndex, originalParent.sublayers.count)];
    }
    sourceWindow.delegate = originalDelegate;
    if (windowlessMode) {
        method_setImplementation(class_getInstanceMethod(NSWindow.class,
            @selector(initWithContentRect:styleMask:backing:defer:)), (IMP)originalWindowInitializer);
        if ([sourceWindow respondsToSelector:NSSelectorFromString(@"setIsHeadless:")])
            ((void (*)(id, SEL, BOOL))objc_msgSend)(sourceWindow, NSSelectorFromString(@"setIsHeadless:"), NO);
        sourceWindow.excludedFromWindowsMenu = originalExcludedFromMenu;
        [sourceWindow setFrame:originalWindowFrame display:YES animate:NO];
    }
    activateHostWindow(sourceWindow, inputView);
    restored = YES;
}

static BOOL processRequest(NSDictionary *request, BOOL retrySelection) {
        NSString *requestId = request[@"requestId"];
        if (![requestId isKindOfClass:NSString.class] || requestId.length == 0 || requestId.length > 80
            || [requestId rangeOfCharacterFromSet:
                [[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-"] invertedSet]].location != NSNotFound) {
            return YES;
        }
        BOOL bound = integerInRange(request[@"pid"], getpid(), getpid())
            && integerInRange(request[@"generation"], 1, 1)
            && [request[@"session"] isEqual:session]
            && [request[@"profile"] isEqual:identity]
            && [request[@"pid"] intValue] == getpid()
            && [request[@"generation"] integerValue] == 1;
        BOOL succeeded = NO;
        NSString *action = request[@"action"];
        if (![action isEqual:@"restore"]) {
            NSDictionary *host = readObject(hostStatePath);
            bound = bound && [request[@"targetId"] isKindOfClass:NSString.class]
                && [request[@"targetId"] length] > 0
                && [request[@"targetId"] isEqual:host[@"targetId"]]
                && [host[@"session"] isEqual:session] && [host[@"sourcePid"] intValue] == getpid();
        }
        NSString *error = bound ? @"unsupported-native-input" : @"stale-or-foreign-session";
        @try {
            if (bound && [action isEqual:@"restore"]) {
                restoreSource();
                succeeded = restored;
            } else if (bound && inputView && !restored) {
                NSDictionary *focus = request[@"hostFocus"];
                if ([focus isKindOfClass:NSDictionary.class]
                    && finiteNumber(focus[@"timestamp"]) && [focus[@"key"] isKindOfClass:NSNumber.class])
                    inputHostFocus = focus;
                updateRemoteFocus();
                // The visible workbench owns WindowServer and OS keyboard focus.
                // Activating an Accessory source starts a Stage Manager transition,
                // deactivates the host between keys and drops its remaining input.
                // Its deferred renderer already receives session-bound key focus
                // from updateRemoteFocus; ordinary windows still activate.
                if (!windowlessMode)
                    activateHostWindow(inputWindow(), inputView);
                if ([action isEqual:@"click"] || ([action isEqual:@"pointer"]
                    && [request[@"type"] unsignedIntegerValue] == NSEventTypeLeftMouseDown)) {
                    [inputView becomeFirstResponder];
                }
                id<NSTextInputClient> client = (id<NSTextInputClient>)inputView;
                NSString *text = request[@"text"];
                if ([action isEqual:@"focus"]) {
                    updateRemoteFocus();
                    succeeded = remoteFocused && [inputView becomeFirstResponder];
                } else if ([action isEqual:@"insert"] && [text isKindOfClass:NSString.class] && text.length <= 4096
                    && [inputView respondsToSelector:@selector(insertText:replacementRange:)]) {
                    [client insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
                    succeeded = YES;
                } else if ([action isEqual:@"marked"] && [text isKindOfClass:NSString.class] && text.length <= 4096
                    && [inputView respondsToSelector:@selector(setMarkedText:selectedRange:replacementRange:)]) {
                    [client setMarkedText:text selectedRange:NSMakeRange(text.length, 0)
                         replacementRange:NSMakeRange(NSNotFound, 0)];
                    succeeded = YES;
                } else if ([action isEqual:@"unmark"]) {
                    [client unmarkText];
                    succeeded = YES;
                } else if ([action isEqual:@"command"]) {
                    NSString *name = request[@"selector"];
                    NSSet *commands = [NSSet setWithArray:@[@"deleteBackward:", @"deleteForward:",
                        @"deleteWordBackward:", @"deleteWordForward:", @"insertBacktab:",
                        @"pageUp:", @"pageDown:", @"scrollPageUp:", @"scrollPageDown:",
                        @"insertNewline:", @"insertTab:", @"moveLeft:", @"moveRight:", @"moveUp:", @"moveDown:",
                        @"moveToBeginningOfLine:", @"moveToEndOfLine:", @"moveWordLeft:", @"moveWordRight:",
                        @"moveLeftAndModifySelection:", @"moveRightAndModifySelection:",
                        @"moveUpAndModifySelection:", @"moveDownAndModifySelection:",
                        @"moveToBeginningOfDocument:", @"moveToEndOfDocument:",
                        @"selectAll:", @"copy:", @"cut:", @"paste:", @"undo:", @"redo:", @"cancelOperation:"]];
                    if ([commands containsObject:name]) {
                        SEL selector = NSSelectorFromString(name);
                        if (nativeClipboardCommand(inputView, name,
                            [name isEqual:@"paste:"] ? nativePasteText(inputView, request) : nil)) {
                            if (([name isEqual:@"copy:"] || [name isEqual:@"cut:"])
                                && finiteNumber(request[@"clipboardChangeCount"]))
                                lastCopySnapshotCount = [request[@"clipboardChangeCount"] integerValue];
                            succeeded = YES;
                        }
                        else if ([name isEqual:@"copy:"] || [name isEqual:@"cut:"]) {
                            // Selection metadata arrives asynchronously from
                            // the renderer after Cmd+A. Keep later input queued
                            // until the actual selection is ready for copying.
                            if (retrySelection) return NO;
                            error = @"selection-unavailable";
                        } else if ([name isEqual:@"paste:"])
                            error = @"unsupported-or-oversized-clipboard-text";
                        else if ([inputView respondsToSelector:selector]) {
                            ((void (*)(id, SEL, id))objc_msgSend)(inputView, selector, nil);
                            succeeded = YES;
                        } else {
                            [inputView doCommandBySelector:selector];
                            succeeded = YES;
                        }
                    }
                } else if ([action isEqual:@"key"] && [text isKindOfClass:NSString.class] && text.length <= 32
                    && integerInRange(request[@"keyCode"], 0, UINT16_MAX)
                    && integerInRange(request[@"modifiers"], 0, UINT32_MAX)) {
                    NSEventType type = [request[@"flagsChanged"] boolValue] ? NSEventTypeFlagsChanged
                        : [request[@"up"] boolValue] ? NSEventTypeKeyUp : NSEventTypeKeyDown;
                    NSEvent *event = [NSEvent keyEventWithType:type location:NSZeroPoint
                        modifierFlags:[request[@"modifiers"] unsignedIntegerValue]
                        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:originalWindowId context:nil
                        characters:text charactersIgnoringModifiers:request[@"unmodified"] ?: text
                        isARepeat:[request[@"repeat"] boolValue] keyCode:[request[@"keyCode"] unsignedShortValue]];
                    bindKeyboardWindow(event);
                    SEL keyEvent = NSSelectorFromString(@"keyEvent:wasKeyEquivalent:");
                    NSArray *operations = request[@"operations"];
                    NSMutableArray *textLengths = [NSMutableArray array];
                    if ([operations isKindOfClass:NSArray.class]) for (NSDictionary *operation in operations)
                        [textLengths addObject:@([operation[@"text"] isKindOfClass:NSString.class] ? [operation[@"text"] length] : 0)];
                    if (type == NSEventTypeKeyDown) lastKeyboardState = @{@"keyCode": request[@"keyCode"], @"type": @(type),
                        @"characters": @(text.length), @"operations": [operations isKindOfClass:NSArray.class]
                            ? [operations valueForKey:@"action"] : @[],
                        @"textLengths": textLengths, @"remoteFocused": @(remoteFocused),
                        @"selection": @[@(client.selectedRange.location), @(client.selectedRange.length)],
                        @"marked": @(client.hasMarkedText),
                        @"textInputType": [inputView valueForKey:@"textInputType"] ?: @(-1)};
                    if ([inputView respondsToSelector:keyEvent]) {
                        // Chromium brackets text/commands with BeginKeyboardEvent.
                        // Replaying IME results inside that bracket preserves DOM
                        // keydown/keyup, modifier state, Tab focus and preventDefault.
                        keyboardOperations = [operations isKindOfClass:NSArray.class] && operations.count <= 64
                            && (operations.count > 0 || [request[@"composing"] boolValue]) ? operations : nil;
                        @try {
                            ((void (*)(id, SEL, id, BOOL))objc_msgSend)(inputView, keyEvent, event,
                                (event.modifierFlags & NSEventModifierFlagCommand) != 0);
                        } @finally { keyboardOperations = nil; }
                    } else if (type == NSEventTypeKeyUp) [inputView keyUp:event];
                    else if ([request[@"modifiers"] unsignedIntegerValue] & NSEventModifierFlagCommand) {
                        if (![inputView performKeyEquivalent:event]) [inputView keyDown:event];
                    }
                    else [inputView keyDown:event];
                    succeeded = YES;
                } else if ([action isEqual:@"scroll"] && finiteNumber(request[@"x"]) && finiteNumber(request[@"y"])
                    && finiteNumber(request[@"deltaX"]) && finiteNumber(request[@"deltaY"])
                    && fabs([request[@"deltaX"] doubleValue]) <= 8192 && fabs([request[@"deltaY"] doubleValue]) <= 8192) {
                    NSEvent *event = scrollEvent(request);
                    if (event) { [inputView scrollWheel:event]; succeeded = YES; }
                } else if ([action isEqual:@"pointer"] && finiteNumber(request[@"x"]) && finiteNumber(request[@"y"])
                    && integerInRange(request[@"type"], 1, 27) && integerInRange(request[@"modifiers"], 0, UINT32_MAX)) {
                    NSUInteger type = [request[@"type"] unsignedIntegerValue];
                    NSDictionary *selectors = @{@(NSEventTypeLeftMouseDown): @"mouseDown:",
                        @(NSEventTypeLeftMouseUp): @"mouseUp:", @(NSEventTypeRightMouseDown): @"rightMouseDown:",
                        @(NSEventTypeRightMouseUp): @"rightMouseUp:", @(NSEventTypeMouseMoved): @"mouseMoved:",
                        @(NSEventTypeLeftMouseDragged): @"mouseDragged:", @(NSEventTypeRightMouseDragged): @"rightMouseDragged:",
                        @(NSEventTypeOtherMouseDown): @"otherMouseDown:", @(NSEventTypeOtherMouseUp): @"otherMouseUp:",
                        @(NSEventTypeOtherMouseDragged): @"otherMouseDragged:"};
                    NSString *selector = selectors[@(type)];
                    if (selector) {
                        NSPoint point = [inputView convertPoint:NSMakePoint([request[@"x"] doubleValue],
                            [request[@"y"] doubleValue]) toView:nil];
                        NSEvent *event = [NSEvent mouseEventWithType:type location:point
                            modifierFlags:[request[@"modifiers"] unsignedIntegerValue]
                            timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:originalWindowId context:nil
                            eventNumber:0 clickCount:MAX(1, MIN(3, [request[@"clickCount"] integerValue])) pressure:1];
                        ((void (*)(id, SEL, id))objc_msgSend)(inputView, NSSelectorFromString(selector), event);
                        succeeded = YES;
                    }
                } else if ([action isEqual:@"click"]) {
                    double x = [request[@"x"] doubleValue], y = [request[@"y"] doubleValue];
                    if (isfinite(x) && isfinite(y) && x >= 0 && y >= 0
                        && x < NSWidth(inputView.bounds) && y < NSHeight(inputView.bounds)) {
                        NSPoint point = [inputView convertPoint:NSMakePoint(x, y) toView:nil];
                        for (NSNumber *type in @[@(NSEventTypeLeftMouseDown), @(NSEventTypeLeftMouseUp)]) {
                            NSEvent *event = [NSEvent mouseEventWithType:type.unsignedIntegerValue
                                location:point modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                                windowNumber:originalWindowId context:nil eventNumber:0 clickCount:1 pressure:1];
                            if (type.unsignedIntegerValue == NSEventTypeLeftMouseDown) [inputView mouseDown:event];
                            else [inputView mouseUp:event];
                        }
                        succeeded = YES;
                    }
                }
            }
        } @catch (NSException *exception) {
            error = exception.name;
        }
        lastInputError = succeeded ? @"" : error;
        inputCount++;
        if (finiteNumber(request[@"sentAt"]))
            lastInputLatencyMs = MAX(0, NSProcessInfo.processInfo.systemUptime * 1000 - [request[@"sentAt"] doubleValue]);
        if (inputAcknowledgements) writeObject([snapshotPath stringByAppendingFormat:@".ack-%@.json", requestId], @{
            @"requestId": requestId, @"profile": identity, @"session": session,
            @"pid": @(getpid()), @"succeeded": @(succeeded), @"error": succeeded ? @"" : error,
            @"nativeState": sourceState()
        });
        return YES;
}

static NSMutableArray *pendingInputRequests;
static BOOL drainingInputRequests;
static BOOL inputRetryScheduled;
static NSTimeInterval selectionRetryDeadline;

static void drainInputRequests(void) {
    if (drainingInputRequests || inputRetryScheduled) return;
    drainingInputRequests = YES;
    while (pendingInputRequests.count && !stopping) {
        if (!selectionRetryDeadline)
            selectionRetryDeadline = NSProcessInfo.processInfo.systemUptime + 0.25;
        BOOL retry = NSProcessInfo.processInfo.systemUptime < selectionRetryDeadline;
        if (!processRequest(pendingInputRequests.firstObject, retry)) {
            inputRetryScheduled = YES;
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                inputRetryScheduled = NO;
                drainInputRequests();
            });
            break;
        }
        [pendingInputRequests removeObjectAtIndex:0];
        selectionRetryDeadline = 0;
    }
    drainingInputRequests = NO;
}

static void enqueueInputRequest(NSDictionary *request) {
    if (!request || stopping) return;
    if (!pendingInputRequests) pendingInputRequests = [NSMutableArray array];
    [pendingInputRequests addObject:request];
    drainInputRequests();
}

static CFDataRef receiveInput(CFMessagePortRef port, SInt32 message, CFDataRef data, void *context) {
    (void)port; (void)message; (void)context;
    @autoreleasepool {
        if (!data || CFDataGetLength(data) > 32768 || stopping) return NULL;
        id request = [NSJSONSerialization JSONObjectWithData:(__bridge NSData *)data options:0 error:nil];
        if ([request isKindOfClass:NSDictionary.class]) {
            updateRemoteFocus();
            enqueueInputRequest(request);
        }
    }
    return NULL;
}

static void processInput(void) {
    NSString *directory = [snapshotPath stringByAppendingString:@".commands"];
    NSArray *files = [[NSFileManager.defaultManager contentsOfDirectoryAtPath:directory error:nil]
        sortedArrayUsingSelector:@selector(compare:)];
    NSUInteger handled = 0;
    for (NSString *name in files) {
        if (handled++ >= 32) break;
        if (![name hasSuffix:@".json"]) continue;
        NSString *path = [directory stringByAppendingPathComponent:name];
        enqueueInputRequest(readObject(path));
        [NSFileManager.defaultManager removeItemAtPath:path error:nil];
    }
}

static void sampleSource(void) {
    if (!NSApp || stopping) return;
    if (windowlessMode && NSApp.activationPolicy != NSApplicationActivationPolicyAccessory)
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    if (!sourceWindow) {
        for (NSWindow *window in NSApp.windows) {
            if (!window.visible || ![NSStringFromClass(window.class) isEqual:@"BrowserNativeWidgetWindow"]) continue;
            NSView *render = findView(window.contentView, @"RenderWidgetHostViewCocoa", 0);
            if (!render || NSWidth(render.bounds) < 32) continue;
            sourceWindow = window;
            originalWindowId = window.windowNumber;
            originalDelegate = window.delegate;
            sourceView = window.contentView;
            primarySourceView = sourceView;
            originalWindowFrame = sourceWindow.frame;
            originalExcludedFromMenu = windowlessMode ? NO : window.excludedFromWindowsMenu;
            bindInputView(render);
            originalParent = sourceView.layer.superlayer;
            originalIndex = [originalParent.sublayers indexOfObjectIdenticalTo:sourceView.layer];
            if (originalIndex == NSNotFound) originalIndex = 0;
            uint32_t (*connection)(void) = dlsym(RTLD_DEFAULT, "CGSMainConnectionID");
            Class contextClass = NSClassFromString(@"CAContext");
            if (connection && [contextClass respondsToSelector:@selector(contextWithCGSConnection:options:)]) {
                exportedContext = [contextClass contextWithCGSConnection:connection() options:@{}];
                [sourceView.layer removeFromSuperlayer];
                [exportedContext setLayer:sourceView.layer];
                if (retired) {
                    // An explicit experiment, not an accepted way to meet the one-window requirement.
                    // The runner counts the original server window even when it is now hidden.
                    sourceWindow.delegate = nil;
                    [sourceWindow close];
                }
            }
            break;
        }
    }
    if (windowlessMode && primarySourceView && !restored) {
        NSDictionary *host = readObject(hostStatePath);
        NSView *desired = primarySourceView;
        BOOL popup = [host[@"extensionPopup"] boolValue] && [host[@"sourcePid"] intValue] == getpid()
            && [host[@"session"] isEqual:session] && [host[@"profile"] isEqual:identity];
        if (popup) {
            for (NSWindow *window in NSApp.windows) {
                if (window == sourceWindow || ![NSStringFromClass(window.class) isEqual:@"NativeWidgetMacNSWindow"]
                    || !findView(window.contentView, @"WebContentsViewCocoa", 0)) continue;
                NSView *render = findView(window.contentView, @"RenderWidgetHostViewCocoa", 0);
                if (!render && inputView.window == window) render = inputView;
                if (!render) continue;
                // Chromium's popup compositor attaches its surface to the
                // widget content layer, not the renderer's empty backing layer.
                desired = window.contentView;
                break;
            }
        }
        if (desired != sourceView) {
            if (desired != primarySourceView
                && [desired.window respondsToSelector:NSSelectorFromString(@"setIsHeadless:")]) {
                if (!((BOOL (*)(id, SEL))objc_msgSend)(desired.window, NSSelectorFromString(@"isHeadless")))
                    ((void (*)(id, SEL, BOOL))objc_msgSend)(desired.window, NSSelectorFromString(@"setIsHeadless:"), YES);
                [desired.window orderFront:nil];
            }
            [exportedContext setLayer:nil];
            sourceView = desired;
            bindInputView(findView(sourceView, @"RenderWidgetHostViewCocoa", 0));
        }
    }
    if (windowlessMode && sourceView && sourceView != primarySourceView && !restored) {
        // A deferred headless popup keeps AppKit's initial 1x1 backing view,
        // although Chromium has already computed its preferred virtual frame.
        // Synchronize only the backing view: changing the outer popup frame
        // feeds its bubble-size negotiation back into itself. The compositor's
        // flipped layer needs this height to match display and pointer space.
        NSRect content = [sourceView.window contentRectForFrameRect:sourceView.window.frame];
        if (NSWidth(content) >= 1 && NSHeight(content) >= 1
            && NSWidth(content) <= 8192 && NSHeight(content) <= 8192
            && !NSEqualSizes(sourceView.frame.size, content.size))
            [sourceView setFrameSize:content.size];
    }
    NSView *current = findView(sourceView, @"RenderWidgetHostViewCocoa", 0);
    // A bridged view has a derived class name; it remains the live view until
    // navigation replaces it with a new RenderWidgetHostViewCocoa instance.
    if (current) bindInputView(current);
    // A navigation can replace AppKit's backing layer even while the content
    // view survives. Keep the exported context bound to the live layer, not
    // the initial about:blank surface.
    if (exportedContext && !restored && sourceView.layer
        && [exportedContext layer] != sourceView.layer) {
        CALayer *layer = sourceView.layer;
        if (layer.superlayer && sourceView == primarySourceView) {
            originalParent = layer.superlayer;
            originalIndex = [originalParent.sublayers indexOfObjectIdenticalTo:layer];
            if (originalIndex == NSNotFound) originalIndex = 0;
        }
        [layer removeFromSuperlayer];
        [exportedContext setLayer:layer];
    }
    if (windowlessMode && sourceWindow && inputView && !restored) {
        NSDictionary *host = readObject(hostStatePath);
        if ([host[@"sourcePid"] intValue] == getpid() && [host[@"session"] isEqual:session]
            && [host[@"profile"] isEqual:identity]
            && finiteNumber(host[@"contentWidth"]) && finiteNumber(host[@"contentHeight"])) {
            CGFloat width = [host[@"contentWidth"] doubleValue], height = [host[@"contentHeight"] doubleValue];
            // Extension bubbles own their preferred size. Only resize the normal
            // browser; the host displays popup surfaces without stretching.
            if (sourceView == primarySourceView && width >= 64 && height >= 64 && width <= 8192 && height <= 8192
                && (fabs(NSWidth(inputView.bounds) - width) > 1 || fabs(NSHeight(inputView.bounds) - height) > 1)) {
                CGFloat chromeHeight = MAX(0, NSHeight(sourceView.bounds) - NSHeight(inputView.bounds));
                NSRect frame = [inputWindow() frameRectForContentRect:NSMakeRect(0, 0, width, height + chromeHeight)];
                [inputWindow() setFrame:frame display:YES animate:NO];
                // Headless Chromium updates its Views geometry without asking
                // AppKit to resize the deferred window's backing view.
                [sourceView setFrameSize:NSMakeSize(width, height + chromeHeight)];
            }
        }
    }
    updateRemoteFocus();
    processInput();
    writeObject(snapshotPath, sourceState());
    if ([NSFileManager.defaultManager fileExistsAtPath:[snapshotPath stringByAppendingString:@".stop"]]) {
        restoreSource();
        writeObject(snapshotPath, sourceState());
        stopping = YES;
        [NSApp terminate:nil];
    }
}

__attribute__((constructor)) static void startObserver(void) {
    const char *path = getenv("SHARDX_LAYER_BRIDGE_SNAPSHOT");
    const char *profile = getenv("SHARDX_LAYER_BRIDGE_PROFILE");
    const char *token = getenv("SHARDX_LAYER_BRIDGE_SESSION");
    if (!path || !profile || !token) return;
    @autoreleasepool {
        snapshotPath = [NSString stringWithUTF8String:path];
        identity = [NSString stringWithUTF8String:profile];
        session = [NSString stringWithUTF8String:token];
        const char *hostPath = getenv("SHARDX_LAYER_BRIDGE_HOST_STATE");
        hostStatePath = hostPath ? [NSString stringWithUTF8String:hostPath] : nil;
        windowlessMode = getenv("SHARDX_LAYER_BRIDGE_WINDOWLESS") != NULL;
        inputAcknowledgements = getenv("SHARDX_LAYER_BRIDGE_NO_ACK") == NULL;
        if (windowlessMode) installWindowlessInitializer();
        retired = getenv("SHARDX_LAYER_BRIDGE_RETIRE") != NULL;
        unsetenv("SHARDX_LAYER_BRIDGE_SNAPSHOT");
        unsetenv("SHARDX_LAYER_BRIDGE_PROFILE");
        unsetenv("SHARDX_LAYER_BRIDGE_SESSION");
        unsetenv("SHARDX_LAYER_BRIDGE_RETIRE");
        unsetenv("SHARDX_LAYER_BRIDGE_HOST_STATE");
        unsetenv("SHARDX_LAYER_BRIDGE_WINDOWLESS");
        unsetenv("SHARDX_LAYER_BRIDGE_NO_ACK");
        unsetenv("DYLD_INSERT_LIBRARIES");
        dispatch_async(dispatch_get_main_queue(), ^{
            inputPort = CFMessagePortCreateLocal(NULL, (__bridge CFStringRef)inputPortName(snapshotPath, session),
                receiveInput, NULL, NULL);
            if (inputPort) CFMessagePortSetDispatchQueue(inputPort, dispatch_get_main_queue());
            NSTimer *maintenance = [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) {
                sampleSource();
                // Native input uses CFMessagePort, not this maintenance timer.
                // Inactive accounts keep live pages/unread events, with fewer
                // descriptor scans and atomic disk writes on smaller machines.
                NSDictionary *host = readObject(hostStatePath);
                BOOL active = [host[@"sourcePid"] intValue] == getpid() && [host[@"session"] isEqual:session];
                timer.fireDate = [NSDate dateWithTimeIntervalSinceNow:active ? 0.1 : 0.5];
            }];
            [NSRunLoop.mainRunLoop addTimer:maintenance forMode:NSRunLoopCommonModes];
        });
    }
}
#else
static NSString *nativeEditCommand(NSEvent *event) {
    NSEventModifierFlags flags = event.modifierFlags;
    if (!(flags & NSEventModifierFlagCommand)
        || (flags & (NSEventModifierFlagControl | NSEventModifierFlagOption))) return nil;
    NSString *key = event.charactersIgnoringModifiers.lowercaseString ?: @"";
    if (flags & NSEventModifierFlagShift) return [key isEqual:@"z"] ? @"redo:" : nil;
    return @{@"a": @"selectAll:", @"c": @"copy:", @"x": @"cut:", @"v": @"paste:",
        @"z": @"undo:", @"y": @"redo:"}[key];
}

static NSRect sourcePresentation(NSRect bounds, NSDictionary *source) {
    NSArray *viewport = source[@"viewport"];
    if (viewport.count != 4 || [viewport[2] doubleValue] <= 0 || [viewport[3] doubleValue] <= 0) return bounds;
    CGFloat width = [viewport[2] doubleValue], height = [viewport[3] doubleValue];
    CGFloat scale = NSWidth(bounds) / width;
    if ([source[@"extensionPopup"] boolValue])
        scale = MIN(1, MIN(scale, NSHeight(bounds) / height));
    return NSMakeRect(0, [source[@"extensionPopup"] boolValue] ? MAX(0, NSHeight(bounds) - height * scale) : 0,
        width * scale, height * scale);
}

@interface ShardXNativeInputView : NSView <NSTextInputClient>
@property(nonatomic, copy) NSDictionary *binding;
@property(nonatomic, strong) NSMutableAttributedString *composition;
@property(nonatomic) NSRange compositionSelection;
@property(nonatomic, strong) NSTrackingArea *mouseTracking;
@property(nonatomic, copy) NSString *lastRequest;
@property(nonatomic, copy) NSString *shortcut;
@property(nonatomic) NSUInteger shortcutSequence;
@property(nonatomic, strong) NSMutableArray *pendingKeyOperations;
@property(nonatomic, copy) NSDictionary *keyboardState;
@property(nonatomic) BOOL viewportVisible;
- (NSString *)send:(NSDictionary *)message;
- (void)updateHostVisibility;
@end

@implementation ShardXNativeInputView
- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (self) _composition = [[NSMutableAttributedString alloc] initWithString:@""];
    return self;
}
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { (void)event; return YES; }
- (void)updateHostVisibility {
    // The input NSView is a sibling above WebKit. Removing CALayerHost alone
    // leaves its opaque background and hit testing over the workspace.
    BOOL visible = self.viewportVisible && self.binding && self.layer.sublayers.count > 0;
    self.hidden = !visible;
    if (!visible && self.window.firstResponder == self) {
        if (![self.window makeFirstResponder:self.superview])
            [self.window makeFirstResponder:nil];
    }
}
- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (self.mouseTracking) [self removeTrackingArea:self.mouseTracking];
    self.mouseTracking = [[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingInVisibleRect | NSTrackingMouseMoved | NSTrackingActiveInKeyWindow
        owner:self userInfo:nil];
    [self addTrackingArea:self.mouseTracking];
}
- (NSString *)send:(NSDictionary *)message {
    if (!self.binding || !self.window.keyWindow || !NSApp.active || self.hidden) return nil;
    NSString *identifier = NSUUID.UUID.UUIDString;
    NSMutableDictionary *request = [message mutableCopy];
    for (NSString *key in @[@"profile", @"pid", @"session", @"generation"])
        request[key] = self.binding[key];
    if (self.binding[@"targetId"]) request[@"targetId"] = self.binding[@"targetId"];
    request[@"requestId"] = identifier;
    request[@"sentAt"] = @(NSProcessInfo.processInfo.systemUptime * 1000);
    request[@"hostFocus"] = @{@"pid": @(getpid()), @"windowId": @(self.window.windowNumber),
        @"key": @(self.window.keyWindow), @"applicationActive": @(NSApp.active),
        @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000)};
    NSString *directory = [self.binding[@"snapshot"] stringByAppendingString:@".commands"];
    NSString *filename = [NSString stringWithFormat:@"%020llu-%@.json",
        (unsigned long long)(NSDate.date.timeIntervalSince1970 * 1000000), identifier];
    NSString *portName = inputPortName(self.binding[@"snapshot"], self.binding[@"session"]);
    // Keep ordering on one serial queue without filesystem or Mach waits on
    // AppKit's event thread. The source's dispatch port runs immediately on its
    // main queue; descriptor maintenance is independent of input delivery.
    static dispatch_queue_t delivery;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ delivery = dispatch_queue_create("shardx.native-input", DISPATCH_QUEUE_SERIAL); });
    dispatch_async(delivery, ^{
        CFMessagePortRef port = CFMessagePortCreateRemote(NULL, (__bridge CFStringRef)portName);
        NSData *data = [NSJSONSerialization dataWithJSONObject:request options:0 error:nil];
        SInt32 result = port && data ? CFMessagePortSendRequest(port, 1, (__bridge CFDataRef)data,
            0.1, 0, NULL, NULL) : kCFMessagePortIsInvalid;
        if (port) CFRelease(port);
        if (result != kCFMessagePortSuccess)
            writeObject([directory stringByAppendingPathComponent:filename], request);
    });
    self.lastRequest = identifier;
    return identifier;
}
- (void)emitOperation:(NSDictionary *)operation {
    if (self.pendingKeyOperations) [self.pendingKeyOperations addObject:operation];
    else [self send:operation];
}
- (void)insertText:(id)text replacementRange:(NSRange)range {
    (void)range;
    NSString *string = [text isKindOfClass:NSAttributedString.class] ? [text string] : text;
    // NSTextInputContext can pass a mutable backing string and clear it as
    // soon as this callback returns. Input delivery is asynchronous.
    if ([string isKindOfClass:NSString.class]) [self emitOperation:@{@"action": @"insert", @"text": [string copy]}];
    [self.composition setAttributedString:[[NSAttributedString alloc] initWithString:@""]];
}
- (void)setMarkedText:(id)text selectedRange:(NSRange)selected replacementRange:(NSRange)range {
    (void)range;
    NSAttributedString *value = [text isKindOfClass:NSAttributedString.class] ? text
        : [[NSAttributedString alloc] initWithString:text];
    [self.composition setAttributedString:value];
    self.compositionSelection = selected;
    [self emitOperation:@{@"action": @"marked", @"text": [value.string copy],
        @"selection": @[@(selected.location), @(selected.length)]}];
}
- (void)unmarkText {
    [self emitOperation:@{@"action": @"unmark"}];
    [self.composition setAttributedString:[[NSAttributedString alloc] initWithString:@""]];
}
- (BOOL)hasMarkedText { return self.composition.length > 0; }
- (NSRange)markedRange { return self.hasMarkedText ? NSMakeRange(0, self.composition.length) : NSMakeRange(NSNotFound, 0); }
- (NSDictionary *)descriptor {
    NSDictionary *value = readObject(self.binding[@"snapshot"]);
    return liveDescriptor(value) && [value[@"session"] isEqual:self.binding[@"session"]]
        && [value[@"pid"] isEqual:self.binding[@"pid"]] ? value : nil;
}
- (NSRange)selectedRange {
    NSArray *range = [self descriptor][@"selection"];
    if ([range isKindOfClass:NSArray.class] && range.count == 2)
        return NSMakeRange([range[0] unsignedIntegerValue], [range[1] unsignedIntegerValue]);
    return self.compositionSelection;
}
- (NSArray *)validAttributesForMarkedText { return @[]; }
- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actual {
    if (range.location == NSNotFound || NSMaxRange(range) > self.composition.length) return nil;
    if (actual) *actual = range;
    return [self.composition attributedSubstringFromRange:range];
}
- (NSUInteger)characterIndexForPoint:(NSPoint)point { (void)point; return NSNotFound; }
- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual {
    if (actual) *actual = range;
    NSRect caret = NSMakeRect(8, MAX(0, NSHeight(self.bounds) - 28), 1, 20);
    NSDictionary *descriptor = [self descriptor];
    NSArray *rect = descriptor[@"caret"], *viewport = descriptor[@"viewport"];
    if ([rect isKindOfClass:NSArray.class] && rect.count == 4 && [viewport count] == 4) {
        NSRect presentation = sourcePresentation(self.bounds, descriptor);
        CGFloat scale = NSWidth(presentation) / [viewport[2] doubleValue];
        caret = NSMakeRect(presentation.origin.x + [rect[0] doubleValue] * scale,
            presentation.origin.y + [rect[1] doubleValue] * scale,
            MAX(1, [rect[2] doubleValue] * scale), MAX(1, [rect[3] doubleValue] * scale));
    }
    return [self.window convertRectToScreen:[self convertRect:caret toView:nil]];
}
- (void)doCommandBySelector:(SEL)selector {
    NSMutableDictionary *command = [@{@"action": @"command",
        @"selector": NSStringFromSelector(selector)} mutableCopy];
    if (selector == @selector(copy:) || selector == @selector(cut:) || selector == @selector(paste:)) {
        command[@"clipboardChangeCount"] = @(NSPasteboard.generalPasteboard.changeCount);
    }
    if (selector == @selector(paste:)) {
        command[@"clipboardCapturedAt"] = @(NSProcessInfo.processInfo.systemUptime * 1000);
        NSString *text = [NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString];
        if (text.length > 4096) { NSBeep(); return; }
        if (text) command[@"clipboardText"] = [text copy];
    }
    [self emitOperation:command];
}
- (void)keyDown:(NSEvent *)event {
    NSString *edit = nativeEditCommand(event);
    if (edit && ![edit isEqual:@"paste:"]) {
        [self doCommandBySelector:NSSelectorFromString(edit)];
        return;
    }
    if ((event.modifierFlags & NSEventModifierFlagCommand) && !(event.modifierFlags & NSEventModifierFlagControl)) {
        NSString *action = @{@"l": @"address", @"t": @"newTab", @"w": @"closeTab",
            @"r": @"reload", @"[": @"back", @"]": @"forward", @"d": @"bookmark",
            @"=": @"zoomIn", @"+": @"zoomIn", @"-": @"zoomOut", @"0": @"resetZoom"}[event.charactersIgnoringModifiers.lowercaseString ?: @""];
        if (action) {
            self.shortcut = action;
            self.shortcutSequence++;
            return;
        }
    }
    self.pendingKeyOperations = [NSMutableArray array];
    @try {
        if ([edit isEqual:@"paste:"]) [self doCommandBySelector:@selector(paste:)];
        else if (!(event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)))
            [self interpretKeyEvents:@[event]];
        self.keyboardState = @{@"keyCode": @(event.keyCode), @"characters": @(event.characters.length),
            @"operations": [self.pendingKeyOperations valueForKey:@"action"], @"composing": @(self.hasMarkedText)};
        [self send:@{@"action": @"key", @"text": event.characters ?: @"",
            @"unmodified": event.charactersIgnoringModifiers ?: @"",
            @"keyCode": @(event.keyCode), @"modifiers": @(event.modifierFlags),
            @"repeat": @(event.isARepeat), @"up": @NO, @"operations": [self.pendingKeyOperations copy],
            @"composing": @(self.hasMarkedText)}];
    } @finally { self.pendingKeyOperations = nil; }
}
- (void)keyUp:(NSEvent *)event {
    [self send:@{@"action": @"key", @"text": event.characters ?: @"",
        @"unmodified": event.charactersIgnoringModifiers ?: @"", @"keyCode": @(event.keyCode),
        @"modifiers": @(event.modifierFlags), @"up": @YES}];
}
- (void)flagsChanged:(NSEvent *)event {
    [self send:@{@"action": @"key", @"text": @"", @"keyCode": @(event.keyCode),
        @"modifiers": @(event.modifierFlags), @"flagsChanged": @YES}];
}
- (BOOL)_wantsKeyDownForEvent:(NSEvent *)event { (void)event; return YES; }
- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if (self.hidden || self.window.firstResponder != self) return NO;
    NSString *key = event.charactersIgnoringModifiers.lowercaseString ?: @"";
    // Leave application-level shortcuts (Quit, Hide, Minimize, etc.) and
    // editing in the workbench address field to their actual responders.
    if (!(event.modifierFlags & NSEventModifierFlagCommand)
        || ![@[@"l", @"t", @"w", @"r", @"[", @"]", @"a", @"c", @"x", @"v", @"z", @"y",
            @"+", @"=", @"-", @"0"] containsObject:key]) return NO;
    [self keyDown:event];
    return YES;
}
- (void)copy:(id)sender { (void)sender; [self doCommandBySelector:@selector(copy:)]; }
- (void)cut:(id)sender { (void)sender; [self doCommandBySelector:@selector(cut:)]; }
- (void)paste:(id)sender {
    (void)sender;
    // Menu paste must use the same Chromium keyboard transaction as Cmd+V.
    for (NSNumber *type in @[@(NSEventTypeKeyDown), @(NSEventTypeKeyUp)]) {
        NSEvent *event = [NSEvent keyEventWithType:type.unsignedIntegerValue location:NSZeroPoint
            modifierFlags:NSEventModifierFlagCommand timestamp:NSProcessInfo.processInfo.systemUptime
            windowNumber:self.window.windowNumber context:nil characters:@"v"
            charactersIgnoringModifiers:@"v" isARepeat:NO keyCode:9];
        if (type.unsignedIntegerValue == NSEventTypeKeyDown) [self keyDown:event];
        else [self keyUp:event];
    }
}
- (void)selectAll:(id)sender { (void)sender; [self doCommandBySelector:@selector(selectAll:)]; }
- (void)pointer:(NSEvent *)event {
    if (event.type == NSEventTypeLeftMouseDown) {
        activateHostWindow(self.window, self);
    }
    NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
    NSDictionary *source = [self descriptor];
    NSRect presentation = sourcePresentation(self.bounds, source);
    if ([source[@"extensionPopup"] boolValue] && !NSPointInRect(point, presentation)) {
        if (event.type == NSEventTypeLeftMouseDown) { self.shortcut = @"closeTab"; self.shortcutSequence++; }
        return;
    }
    CGFloat scale = NSWidth(presentation) / [source[@"viewport"][2] doubleValue];
    if (isfinite(scale) && scale > 0) point = NSMakePoint((point.x - presentation.origin.x) / scale,
        (point.y - presentation.origin.y) / scale);
    [self send:@{@"action": @"pointer", @"type": @(event.type), @"x": @(point.x), @"y": @(point.y),
        @"modifiers": @(event.modifierFlags), @"clickCount": @(event.clickCount)}];
}
- (void)mouseDown:(NSEvent *)event { [self pointer:event]; }
- (void)mouseUp:(NSEvent *)event { [self pointer:event]; }
- (void)mouseMoved:(NSEvent *)event { [self pointer:event]; }
- (void)mouseDragged:(NSEvent *)event { [self pointer:event]; }
- (void)rightMouseDown:(NSEvent *)event { [self pointer:event]; }
- (void)rightMouseUp:(NSEvent *)event { [self pointer:event]; }
- (void)rightMouseDragged:(NSEvent *)event { [self pointer:event]; }
- (void)scrollWheel:(NSEvent *)event {
    NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
    NSDictionary *source = [self descriptor];
    NSRect presentation = sourcePresentation(self.bounds, source);
    if ([source[@"extensionPopup"] boolValue] && !NSPointInRect(point, presentation)) return;
    CGFloat scale = NSWidth(presentation) / [source[@"viewport"][2] doubleValue];
    if (isfinite(scale) && scale > 0) point = NSMakePoint((point.x - presentation.origin.x) / scale,
        (point.y - presentation.origin.y) / scale);
    [self send:@{@"action": @"scroll", @"x": @(point.x), @"y": @(point.y),
        @"deltaX": @(event.scrollingDeltaX), @"deltaY": @(event.scrollingDeltaY),
        @"wheelX": @(event.deltaX), @"wheelY": @(event.deltaY),
        @"precise": @(event.hasPreciseScrollingDeltas), @"modifiers": @(event.modifierFlags),
        @"inverted": @(event.isDirectionInvertedFromDevice),
        @"phase": @(event.phase), @"momentum": @(event.momentumPhase)}];
}
@end

static __attribute__((unused)) int inventory(int argc, const char *argv[]) {
    NSMutableSet *pids = [NSMutableSet set];
    for (int i = 2; i < argc; i++) [pids addObject:@(atoi(argv[i]))];
    CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionAll, kCGNullWindowID);
    NSMutableArray *windows = [NSMutableArray array];
    for (NSDictionary *window in CFBridgingRelease(list)) {
        if (![pids containsObject:window[(id)kCGWindowOwnerPID]]) continue;
        [windows addObject:@{
            @"pid": window[(id)kCGWindowOwnerPID], @"id": window[(id)kCGWindowNumber],
            @"visible": window[(id)kCGWindowIsOnscreen] ?: @NO,
            @"layer": window[(id)kCGWindowLayer] ?: @0,
            @"bounds": window[(id)kCGWindowBounds] ?: @{}
        }];
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:windows options:0 error:nil];
    puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
    return 0;
}

static __attribute__((unused)) int inspectImage(NSString *path) {
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:path], NULL);
    if (!source) return 3;
    CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
    CFRelease(source);
    if (!image) return 3;
    size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image);
    if (!width || !height || width > 8192 || height > 8192 || width * height > 20000000) {
        CGImageRelease(image);
        return 3;
    }
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef context = CGBitmapContextCreate(NULL, width, height, 8, width * 4, space,
        kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(space);
    if (!context) { CGImageRelease(image); return 3; }
    CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
    CGImageRelease(image);
    unsigned char *pixels = CGBitmapContextGetData(context);
    NSUInteger a = 0, b = 0, total = 0;
    for (size_t y = 0; y < height; y += 8) {
        for (size_t x = 0; x < width; x += 8) {
            unsigned char *color = pixels + (y * width + x) * 4;
            double r = color[0], g = color[1], blue = color[2];
            if (fabs(r - 30) < 10 && fabs(g - 95) < 10 && fabs(blue - 180) < 10) a++;
            if (fabs(r - 150) < 10 && fabs(g - 45) < 10 && fabs(blue - 70) < 10) b++;
            total++;
        }
    }
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(pixels, (CC_LONG)(width * height * 4), digest);
    printf("{\"width\":%zu,\"height\":%zu,\"samples\":%lu,\"A\":%lu,\"B\":%lu,\"pixelDigest\":\"",
        width, height, (unsigned long)total, (unsigned long)a, (unsigned long)b);
    for (unsigned i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) printf("%02x", digest[i]);
    puts("\"}");
    CGContextRelease(context);
    return 0;
}

static NSTimer *serveHost(NSWindow *window, ShardXNativeInputView *view, NSString *control, NSString *output, BOOL standalone) {
        view.viewportVisible = standalone;
        __block CALayer *remote;
        __block NSUInteger sequence = 0;
        __block NSUInteger layerAttachCount = 0;
#if defined(LAYER_BRIDGE_TEST_INPUT) || !defined(LAYER_BRIDGE_EMBEDDED)
        __block NSUInteger inputSequence = 0;
#endif
        __block NSDictionary *applied;
        __block NSString *rejection = @"";
        __block NSTimeInterval publishedAt = 0;
        NSTimer *timer = [NSTimer scheduledTimerWithTimeInterval:0.05 repeats:YES block:^(NSTimer *timer) {
            (void)timer;
            NSDictionary *request = readObject(control);
            BOOL newSelection = [request[@"sequence"] unsignedIntegerValue] > sequence;
            if (integerInRange(request[@"sequence"], 1, 9007199254740991.0)
                && (newSelection || (!applied && rejection.length > 0
                    && [request[@"sequence"] unsignedIntegerValue] == sequence
                    && ![request[@"action"] isEqual:@"detach"]))) {
                NSString *expectedPath = [control.stringByDeletingLastPathComponent
                    stringByAppendingPathComponent:[NSString stringWithFormat:@"source-%@.json", request[@"profile"]]];
                NSDictionary *source = [request[@"snapshot"] isEqual:expectedPath] ? readObject(expectedPath) : nil;
                pid_t pid = [source[@"pid"] isKindOfClass:NSNumber.class] ? [source[@"pid"] intValue] : 0;
                BOOL bound = liveDescriptor(source)
                    && pid > 0 && kill(pid, 0) == 0
                    && integerInRange(request[@"pid"], pid, pid)
                    && integerInRange(request[@"generation"], 1, 1)
                    && [request[@"pid"] isEqual:source[@"pid"]]
                    && [request[@"session"] isEqual:source[@"session"]]
                    && [request[@"profile"] isEqual:source[@"profile"]]
                    && [request[@"generation"] isEqual:source[@"generation"]]
                    && [source[@"contextId"] unsignedIntValue] > 0;
                if ([request[@"action"] isEqual:@"detach"]) {
                    [remote setContextId:0];
                    [remote removeFromSuperlayer];
                    remote = nil;
                    applied = nil;
                    view.binding = nil;
                    rejection = @"";
                } else if (bound) {
                    [CATransaction begin];
                    [CATransaction setDisableActions:YES];
                    BOOL sameSource = applied && [applied[@"pid"] isEqual:request[@"pid"]]
                        && [applied[@"session"] isEqual:request[@"session"]]
                        && [applied[@"profile"] isEqual:request[@"profile"]];
                    // Tab changes share the same live compositor. Rebuilding its
                    // CALayerHost blanks a frame and needlessly steals UI focus.
                    if (!sameSource || !remote || [remote contextId] != [source[@"contextId"] unsignedIntValue]) {
                        [remote removeFromSuperlayer];
                        [remote setContextId:0];
                        remote = [[NSClassFromString(@"CALayerHost") alloc] init];
                        remote.anchorPoint = CGPointZero;
                        [remote setContextId:[source[@"contextId"] unsignedIntValue]];
                        [view.layer addSublayer:remote];
                        layerAttachCount++;
                    }
                    NSArray *rect = source[@"viewport"];
                    NSRect presentation = sourcePresentation(view.bounds, source);
                    CGFloat scale = NSWidth(presentation) / [rect[2] doubleValue];
                    remote.transform = CATransform3DMakeScale(scale, scale, 1);
                    remote.position = CGPointMake(presentation.origin.x - [rect[0] doubleValue] * scale,
                        presentation.origin.y - [rect[1] doubleValue] * scale);
                    [CATransaction commit];
                    applied = request;
                    view.binding = request;
                    rejection = @"";
                    if (newSelection && !sameSource && (!window.keyWindow || !NSApp.active)) {
                        activateHostWindow(window, nil);
                    }
                } else rejection = @"stale-or-foreign-session";
                sequence = [request[@"sequence"] unsignedIntegerValue];
            }
            NSDictionary *fresh = applied ? readObject(applied[@"snapshot"]) : nil;
            if (applied && (kill([applied[@"pid"] intValue], 0) != 0 || !liveDescriptor(fresh)
                || ![fresh[@"session"] isEqual:applied[@"session"]]
                || ![fresh[@"profile"] isEqual:applied[@"profile"]]
                || ![fresh[@"pid"] isEqual:applied[@"pid"]]
                || ![fresh[@"generation"] isEqual:applied[@"generation"]])) {
                [remote setContextId:0];
                [remote removeFromSuperlayer];
                remote = nil;
                applied = nil;
                view.binding = nil;
                rejection = @"source-exited-or-heartbeat-expired";
            }
            if (remote && applied && liveDescriptor(fresh)) {
                if ([remote contextId] != [fresh[@"contextId"] unsignedIntValue]) {
                    [CATransaction begin];
                    [CATransaction setDisableActions:YES];
                    [remote setContextId:[fresh[@"contextId"] unsignedIntValue]];
                    [CATransaction commit];
                }
                NSArray *rect = fresh[@"viewport"];
                NSRect presentation = sourcePresentation(view.bounds, fresh);
                CGFloat scale = NSWidth(presentation) / [rect[2] doubleValue];
                CATransform3D transform = CATransform3DMakeScale(scale, scale, 1);
                CGPoint position = CGPointMake(presentation.origin.x - [rect[0] doubleValue] * scale,
                    presentation.origin.y - [rect[1] doubleValue] * scale);
                // The remote context streams its own frames. Recommitting
                // unchanged host geometry at 50 Hz only wakes the compositor.
                if (!CATransform3DEqualToTransform(remote.transform, transform)
                    || !CGPointEqualToPoint(remote.position, position)) {
                    [CATransaction begin];
                    [CATransaction setDisableActions:YES];
                    remote.transform = transform;
                    remote.position = position;
                    [CATransaction commit];
                }
            }
            [view updateHostVisibility];
            NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
            if (now - publishedAt >= 0.1) {
            publishedAt = now;
            writeObject(output, @{
                @"pid": @(getpid()), @"windowId": @(window.windowNumber), @"sequence": @(sequence),
                @"layerAttachCount": @(layerAttachCount),
                @"appliedSequence": applied[@"sequence"] ?: @0, @"profile": applied[@"profile"] ?: @"",
                @"session": applied[@"session"] ?: @"", @"sourcePid": applied[@"pid"] ?: @0,
                @"targetId": applied[@"targetId"] ?: @"",
                @"extensionPopup": applied[@"extensionPopup"] ?: @NO,
                @"contextId": remote ? @([remote contextId]) : @0, @"rejection": rejection,
                @"key": @(window.keyWindow), @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000),
                @"applicationActive": @(NSApp.active),
                @"frontmostPid": @(NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier),
                @"keyWindowClass": NSApp.keyWindow ? NSStringFromClass(NSApp.keyWindow.class) : @"",
                @"firstResponderClass": window.firstResponder ? NSStringFromClass(window.firstResponder.class) : @"",
                @"contentWidth": @(NSWidth(view.bounds)), @"contentHeight": @(NSHeight(view.bounds)),
                @"backingScaleFactor": @(window.backingScaleFactor),
                @"viewHidden": @(view.hidden), @"viewFrame": rectArray(view.frame),
                @"parentClass": view.superview ? NSStringFromClass(view.superview.class) : @"",
                @"parentLayerBacked": @(view.superview.wantsLayer),
                @"layerInParent": @(view.layer.superlayer != nil),
                @"nativeWindows": nativeWindowDescriptions(),
                @"shortcut": view.shortcut ?: @"", @"shortcutSequence": @(view.shortcutSequence),
                @"keyboard": view.keyboardState ?: @{},
                @"nativeLayerAttached": remote.superlayer ? @YES : @NO, @"nativeHostingAccepted": @NO
            });
            }
#if defined(LAYER_BRIDGE_TEST_INPUT) || !defined(LAYER_BRIDGE_EMBEDDED)
            NSDictionary *testInput = readObject([output stringByAppendingString:@".input.json"]);
            if (integerInRange(testInput[@"sequence"], 1, 9007199254740991.0)
                && [testInput[@"sequence"] unsignedIntegerValue] > inputSequence) {
                inputSequence = [testInput[@"sequence"] unsignedIntegerValue];
                view.lastRequest = nil;
                NSString *action = testInput[@"action"], *text = testInput[@"text"];
                if ([action isEqual:@"focusHost"]) {
                    activateHostWindow(window, view);
                } else if ([action isEqual:@"insert"] && [text isKindOfClass:NSString.class])
                    [view insertText:text replacementRange:NSMakeRange(NSNotFound, 0)];
                else if ([action isEqual:@"marked"] && [text isKindOfClass:NSString.class])
                    [view setMarkedText:text selectedRange:NSMakeRange(text.length, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
                else if ([action isEqual:@"command"] && [testInput[@"selector"] isKindOfClass:NSString.class])
                    [view doCommandBySelector:NSSelectorFromString(testInput[@"selector"])];
                else if ([action isEqual:@"scroll"])
                    [view send:testInput];
                else if ([action isEqual:@"click"] && finiteNumber(testInput[@"x"]) && finiteNumber(testInput[@"y"])) {
                    NSPoint point = [view convertPoint:NSMakePoint([testInput[@"x"] doubleValue],
                        [testInput[@"y"] doubleValue]) toView:nil];
                    for (NSNumber *type in @[@(NSEventTypeLeftMouseDown), @(NSEventTypeLeftMouseUp)]) {
                        NSEvent *event = [NSEvent mouseEventWithType:type.unsignedIntegerValue location:point
                            modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                            windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
                        if (type.unsignedIntegerValue == NSEventTypeLeftMouseDown) [view mouseDown:event];
                        else [view mouseUp:event];
                    }
                }
                writeObject([output stringByAppendingString:@".input-ack.json"], @{
                    @"sequence": @(inputSequence), @"requestId": view.lastRequest ?: @"",
                    @"sourcePid": applied[@"pid"] ?: @0, @"session": applied[@"session"] ?: @""
                });
            }
#endif
            if ([NSFileManager.defaultManager fileExistsAtPath:[output stringByAppendingString:@".stop"]]) {
                [remote setContextId:0];
                [remote removeFromSuperlayer];
                if (standalone) [NSApp terminate:nil];
                else { view.hidden = YES; [timer invalidate]; }
            }
        }];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
    return timer;
}

#ifdef LAYER_BRIDGE_EMBEDDED
// Cocoa's default Quit menu and Dock Quit call terminate: directly. Tao only
// sees applicationWillTerminate: on that path, too late to await Rust cleanup.
// Defer termination to the same asynchronous exit handler used by tray/window
// exit, without replacing the delegate or its other lifecycle methods.
static void (*nativeExitHandler)(void);
static NSApplicationTerminateReply (*previousTermination)(id, SEL, NSApplication *);
static Class terminationDelegateClass;
static NSApplicationTerminateReply requestNativeTermination(id delegate, SEL selector, NSApplication *app) {
    if (nativeExitHandler) {
        nativeExitHandler();
        return NSTerminateCancel;
    }
    return previousTermination ? previousTermination(delegate, selector, app) : NSTerminateNow;
}
void shardx_native_host_exit_handler(void (*handler)(void)) {
    if (!NSThread.isMainThread) return;
    if (handler && !terminationDelegateClass) {
        id delegate = NSApp.delegate;
        if (!delegate) return;
        terminationDelegateClass = [delegate class];
        SEL selector = @selector(applicationShouldTerminate:);
        Method method = class_getInstanceMethod(terminationDelegateClass, selector);
        previousTermination = method ? (void *)method_getImplementation(method) : NULL;
        class_replaceMethod(terminationDelegateClass, selector, (IMP)requestNativeTermination, "Q@:@");
    }
    nativeExitHandler = handler;
}

void shardx_native_host_dialog(void *parentPointer, const char *payload, void *context,
    void (*completion)(void *, const char *)) {
    NSView *parent = (__bridge NSView *)parentPointer;
    NSDictionary *request = payload ? [NSJSONSerialization JSONObjectWithData:
        [[NSString stringWithUTF8String:payload] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil] : nil;
    if (!NSThread.isMainThread || !parent.window || !request || !completion) {
        if (completion) completion(context, "{\"accept\":false,\"promptText\":\"\"}");
        return;
    }
    NSAlert *alert = [NSAlert new];
    alert.messageText = request[@"title"] ?: @"网页提示";
    alert.informativeText = request[@"message"] ?: @"";
    [alert addButtonWithTitle:@"确定"];
    BOOL prompt = [request[@"type"] isEqual:@"prompt"];
    if (![request[@"type"] isEqual:@"alert"]) [alert addButtonWithTitle:@"取消"];
    NSTextField *field;
    if (prompt) {
        field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 360, 24)];
        field.stringValue = request[@"defaultPrompt"] ?: @"";
        alert.accessoryView = field;
    }
    [alert beginSheetModalForWindow:parent.window completionHandler:^(NSModalResponse response) {
        NSDictionary *result = @{@"accept": response == NSAlertFirstButtonReturn ? @YES : @NO,
            @"promptText": field ? field.stringValue : @""};
        NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        completion(context, json.UTF8String);
    }];
    if (field) [alert.window makeFirstResponder:field];
}

@interface ShardXHostMount : NSObject
@property(nonatomic, strong) ShardXNativeInputView *view;
@property(nonatomic, strong) NSTimer *timer;
@end
@implementation ShardXHostMount
@end

void *shardx_native_host_create(void *parentPointer, const char *controlPath, const char *outputPath) {
    NSView *parent = (__bridge NSView *)parentPointer;
    if (!NSThread.isMainThread || !parent.window || !controlPath || !outputPath) return NULL;
    // WKWebView is layer backed. Its sibling must participate in the same
    // layer tree; otherwise AppKit can leave CALayerHost behind WebKit's surface.
    parent.wantsLayer = YES;
    ShardXHostMount *mount = [ShardXHostMount new];
    mount.view = [[ShardXNativeInputView alloc] initWithFrame:NSZeroRect];
    mount.view.wantsLayer = YES;
    mount.view.layer.masksToBounds = YES;
    mount.view.layer.backgroundColor = NSColor.windowBackgroundColor.CGColor;
    mount.view.hidden = YES;
    [parent addSubview:mount.view positioned:NSWindowAbove relativeTo:nil];
    mount.timer = serveHost(parent.window, mount.view, [NSString stringWithUTF8String:controlPath],
        [NSString stringWithUTF8String:outputPath], NO);
    return (__bridge_retained void *)mount;
}
void shardx_native_host_frame(void *pointer, double x, double y, double width, double height, bool visible) {
    if (!pointer || !NSThread.isMainThread) return;
    ShardXHostMount *mount = (__bridge ShardXHostMount *)pointer;
    NSView *parent = mount.view.superview;
    CGFloat scale = parent.window.backingScaleFactor ?: 1;
    NSRect frame = NSMakeRect(round(x * scale) / scale,
        round((NSHeight(parent.bounds) - y - height) * scale) / scale,
        round(width * scale) / scale, round(height * scale) / scale);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    if (!NSEqualRects(mount.view.frame, frame)) mount.view.frame = frame;
    mount.view.viewportVisible = visible && width >= 64 && height >= 64;
    [mount.view updateHostVisibility];
    [CATransaction commit];
}
void shardx_native_host_destroy(void *pointer) {
    if (!pointer || !NSThread.isMainThread) return;
    shardx_native_host_exit_handler(NULL);
    ShardXHostMount *mount = (__bridge_transfer ShardXHostMount *)pointer;
    [mount.timer invalidate];
    mount.view.binding = nil;
    mount.view.viewportVisible = NO;
    [mount.view updateHostVisibility];
    for (CALayer *layer in mount.view.layer.sublayers) {
        if ([layer respondsToSelector:@selector(setContextId:)]) [layer setContextId:0];
        [layer removeFromSuperlayer];
    }
    [mount.view removeFromSuperview];
}
#else
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc >= 3 && strcmp(argv[1], "inventory") == 0) return inventory(argc, argv);
        if (argc == 3 && strcmp(argv[1], "image") == 0) return inspectImage([NSString stringWithUTF8String:argv[2]]);
        if (argc != 4 || strcmp(argv[1], "host") != 0) return 2;
        NSString *control = [NSString stringWithUTF8String:argv[2]];
        NSString *output = [NSString stringWithUTF8String:argv[3]];
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(180, 120, 960, 640)
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
            backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        window.title = @"niuniu 原生图层桥接实验 — 非验收版本";
        ShardXNativeInputView *view = [[ShardXNativeInputView alloc] initWithFrame:NSMakeRect(0, 0, 960, 640)];
        view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        view.wantsLayer = YES;
        view.layer.backgroundColor = NSColor.magentaColor.CGColor;
        view.layer.masksToBounds = YES;
        window.contentView = view;
        serveHost(window, view, control, output, YES);
        activateHostWindow(window, view);
        [app run];
    }
    return 0;
}
#endif // LAYER_BRIDGE_EMBEDDED
#endif
