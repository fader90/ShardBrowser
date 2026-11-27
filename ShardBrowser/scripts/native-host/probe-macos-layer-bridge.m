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

@interface NSObject (ProbeRemoteLayer)
+ (instancetype)contextWithCGSConnection:(uint32_t)connection options:(NSDictionary *)options;
- (uint32_t)contextId;
- (void)setContextId:(uint32_t)contextId;
- (void)setLayer:(CALayer *)layer;
- (CALayer *)layer;
@end

static NSDictionary *readObject(NSString *path) {
    if (![path isKindOfClass:NSString.class] || path.length == 0) return nil;
    NSDictionary *attributes = [NSFileManager.defaultManager attributesOfItemAtPath:path error:nil];
    if (![attributes[NSFileType] isEqual:NSFileTypeRegular]
        || [attributes[NSFileSize] unsignedLongLongValue] > 32768) return nil;
    NSData *data = [NSData dataWithContentsOfFile:path];
    id object = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    return [object isKindOfClass:NSDictionary.class] ? object : nil;
}

static void writeObject(NSString *path, NSDictionary *object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
    [data writeToFile:path options:NSDataWritingAtomic error:nil];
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

#ifdef LAYER_BRIDGE_OBSERVER
typedef id __attribute__((ns_returns_retained)) (*WindowInitializer)(id, SEL, NSRect, NSUInteger, NSUInteger, BOOL);
static WindowInitializer originalWindowInitializer;
static BOOL windowlessMode;

static BOOL isBrowserWindow(id object) {
    Class browser = NSClassFromString(@"BrowserNativeWidgetWindow");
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

static void installWindowlessInitializer(void) {
    Method method = class_getInstanceMethod(NSWindow.class,
        @selector(initWithContentRect:styleMask:backing:defer:));
    originalWindowInitializer = (WindowInitializer)method_setImplementation(method, (IMP)initializeDeferredBrowser);
}

static NSString *snapshotPath, *identity, *session, *hostStatePath;
static NSWindow *sourceWindow;
static id originalDelegate, exportedContext;
static NSView *sourceView, *inputView;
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

static NSPoint scrollLocation(id event, SEL selector) {
    (void)selector;
    return [objc_getAssociatedObject(event, &scrollLocationKey) pointValue];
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
        objc_registerClassPair(wrapper);
    }
    NSPoint point = [inputView convertPoint:NSMakePoint([request[@"x"] doubleValue], [request[@"y"] doubleValue]) toView:nil];
    objc_setAssociatedObject(event, &scrollLocationKey, [NSValue valueWithPoint:point], OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    object_setClass(event, wrapper);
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
        objc_registerClassPair(bridge);
    }
    object_setClass(current, bridge);
}

static void updateRemoteFocus(void) {
    NSDictionary *host = readObject(hostStatePath);
    pid_t pid = [host[@"pid"] isKindOfClass:NSNumber.class] ? [host[@"pid"] intValue] : 0;
    BOOL focused = originalInputClass && pid > 0 && [host[@"key"] boolValue]
        && [host[@"sourcePid"] intValue] == getpid() && [host[@"session"] isEqual:session]
        && [host[@"profile"] isEqual:identity]
        && fabs(host[@"timestamp"] ? [host[@"timestamp"] doubleValue] - NSDate.date.timeIntervalSince1970 * 1000 : INFINITY) < 2000
        && [NSRunningApplication runningApplicationWithProcessIdentifier:pid].active;
    if (focused) {
        focused = NO;
        CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, [host[@"windowId"] unsignedIntValue]);
        for (NSDictionary *window in CFBridgingRelease(list)) {
            if ([window[(id)kCGWindowNumber] isEqual:host[@"windowId"]]
                && [window[(id)kCGWindowOwnerPID] intValue] == pid && [window[(id)kCGWindowIsOnscreen] boolValue]) focused = YES;
        }
    }
    if (focused == remoteFocused || !inputView || restored) return;
    remoteFocused = focused;
    SEL selector = NSSelectorFromString(focused ? @"windowDidBecomeKey:" : @"windowDidResignKey:");
    if ([inputView respondsToSelector:selector]) {
        NSNotification *notification = [NSNotification notificationWithName:
            focused ? NSWindowDidBecomeKeyNotification : NSWindowDidResignKeyNotification object:sourceWindow];
        ((void (*)(id, SEL, id))objc_msgSend)(inputView, selector, notification);
    }
    if (focused) {
        [sourceWindow makeFirstResponder:inputView];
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
        @"restoredWindowId": restored ? @(sourceWindow.windowNumber) : @0,
        @"sourceKey": @(sourceWindow.keyWindow), @"applicationActive": @(NSApp.active),
        @"remoteHostFocusVerified": @(remoteFocused),
        @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000),
        @"inputIsFirstResponder": @(inputView && sourceWindow.firstResponder == inputView),
        @"inputHostDisconnected": @([inputView respondsToSelector:NSSelectorFromString(@"hostIsDisconnected")]
            && ((BOOL (*)(id, SEL))objc_msgSend)(inputView, NSSelectorFromString(@"hostIsDisconnected"))),
        @"sourceClass": sourceWindow ? NSStringFromClass(sourceWindow.class) : @"",
        @"inputClass": inputView ? NSStringFromClass(inputView.class) : @"",
        @"inputViewAttached": @(inputView && inputView.window == sourceWindow),
        @"contentViewCurrent": @(sourceView == sourceWindow.contentView),
        @"exportedLayerCurrent": @([exportedContext layer] == sourceView.layer),
        @"contentLayerCount": @(sourceView.layer.sublayers.count),
        @"viewport": rectArray(viewport), @"contentSize": rectArray(sourceView.bounds),
        @"windowFrame": sourceWindow ? rectArray(sourceWindow.frame) : @[],
        @"nativeWindows": nativeWindowDescriptions(),
        @"lastInputError": lastInputError ?: @"",
        @"retireRequested": @(retired), @"restored": @(restored),
        @"nativeHostingAccepted": @NO
    } mutableCopy];
    if (remoteFocused && inputView) {
        id<NSTextInputClient> client = (id<NSTextInputClient>)inputView;
        NSRange selection = client.selectedRange;
        state[@"selection"] = @[@(selection.location), @(selection.length)];
        if (selection.location != NSNotFound) {
            NSRect screenCaret = [client firstRectForCharacterRange:selection actualRange:NULL];
            NSRect windowCaret = [sourceWindow convertRectFromScreen:screenCaret];
            state[@"caret"] = rectArray([inputView convertRect:windowCaret fromView:nil]);
        }
    }
    return state;
}

static void restoreSource(void) {
    if (!sourceWindow || restored) return;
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
    [sourceWindow makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    restored = YES;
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
        NSDictionary *request = readObject(path);
        NSString *requestId = request[@"requestId"];
        if (![requestId isKindOfClass:NSString.class] || requestId.length == 0 || requestId.length > 80
            || [requestId rangeOfCharacterFromSet:
                [[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-"] invertedSet]].location != NSNotFound) {
            [NSFileManager.defaultManager removeItemAtPath:path error:nil];
            continue;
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
                [sourceWindow makeFirstResponder:inputView];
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
                        @"selectAll:", @"copy:", @"cut:", @"paste:", @"cancelOperation:"]];
                    if ([commands containsObject:name]) {
                        SEL selector = NSSelectorFromString(name);
                        if ([inputView respondsToSelector:selector])
                            ((void (*)(id, SEL, id))objc_msgSend)(inputView, selector, nil);
                        else [inputView doCommandBySelector:selector];
                        succeeded = YES;
                    }
                } else if ([action isEqual:@"key"] && [text isKindOfClass:NSString.class] && text.length <= 32
                    && integerInRange(request[@"keyCode"], 0, UINT16_MAX)
                    && integerInRange(request[@"modifiers"], 0, UINT32_MAX)) {
                    NSEventType type = [request[@"up"] boolValue] ? NSEventTypeKeyUp : NSEventTypeKeyDown;
                    NSEvent *event = [NSEvent keyEventWithType:type location:NSZeroPoint
                        modifierFlags:[request[@"modifiers"] unsignedIntegerValue]
                        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:originalWindowId context:nil
                        characters:text charactersIgnoringModifiers:request[@"unmodified"] ?: text
                        isARepeat:[request[@"repeat"] boolValue] keyCode:[request[@"keyCode"] unsignedShortValue]];
                    if (type == NSEventTypeKeyUp) [inputView keyUp:event];
                    else if ([request[@"modifiers"] unsignedIntegerValue] & NSEventModifierFlagCommand)
                        [inputView performKeyEquivalent:event];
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
        if (inputAcknowledgements) writeObject([snapshotPath stringByAppendingFormat:@".ack-%@.json", requestId], @{
            @"requestId": requestId, @"profile": identity, @"session": session,
            @"pid": @(getpid()), @"succeeded": @(succeeded), @"error": succeeded ? @"" : error,
            @"nativeState": sourceState()
        });
        [NSFileManager.defaultManager removeItemAtPath:path error:nil];
    }
}

static void sampleSource(void) {
    if (!NSApp || stopping) return;
    if (!sourceWindow) {
        for (NSWindow *window in NSApp.windows) {
            if (!window.visible || ![NSStringFromClass(window.class) isEqual:@"BrowserNativeWidgetWindow"]) continue;
            NSView *render = findView(window.contentView, @"RenderWidgetHostViewCocoa", 0);
            if (!render || NSWidth(render.bounds) < 32) continue;
            sourceWindow = window;
            originalWindowId = window.windowNumber;
            originalDelegate = window.delegate;
            sourceView = window.contentView;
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
        if (layer.superlayer) {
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
            if (width >= 64 && height >= 64 && width <= 8192 && height <= 8192
                && (fabs(NSWidth(inputView.bounds) - width) > 1 || fabs(NSHeight(inputView.bounds) - height) > 1)) {
                CGFloat chromeHeight = MAX(0, NSHeight(sourceView.bounds) - NSHeight(inputView.bounds));
                NSRect frame = [sourceWindow frameRectForContentRect:NSMakeRect(0, 0, width, height + chromeHeight)];
                [sourceWindow setFrame:frame display:YES animate:NO];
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
            [NSTimer scheduledTimerWithTimeInterval:0.02 repeats:YES block:^(NSTimer *timer) {
                (void)timer;
                sampleSource();
            }];
        });
    }
}
#else
@interface ShardXNativeInputView : NSView <NSTextInputClient>
@property(nonatomic, copy) NSDictionary *binding;
@property(nonatomic, strong) NSMutableAttributedString *composition;
@property(nonatomic) NSRange compositionSelection;
@property(nonatomic, strong) NSTrackingArea *mouseTracking;
@property(nonatomic, copy) NSString *lastRequest;
@property(nonatomic, copy) NSString *shortcut;
@property(nonatomic) NSUInteger shortcutSequence;
- (NSString *)send:(NSDictionary *)message;
@end

@implementation ShardXNativeInputView
- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (self) _composition = [[NSMutableAttributedString alloc] initWithString:@""];
    return self;
}
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { (void)event; return YES; }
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
    NSString *directory = [self.binding[@"snapshot"] stringByAppendingString:@".commands"];
    NSString *filename = [NSString stringWithFormat:@"%020llu-%@.json",
        (unsigned long long)(NSDate.date.timeIntervalSince1970 * 1000000), identifier];
    writeObject([directory stringByAppendingPathComponent:filename], request);
    self.lastRequest = identifier;
    return identifier;
}
- (void)insertText:(id)text replacementRange:(NSRange)range {
    (void)range;
    NSString *string = [text isKindOfClass:NSAttributedString.class] ? [text string] : text;
    if ([string isKindOfClass:NSString.class]) [self send:@{@"action": @"insert", @"text": string}];
    [self.composition setAttributedString:[[NSAttributedString alloc] initWithString:@""]];
}
- (void)setMarkedText:(id)text selectedRange:(NSRange)selected replacementRange:(NSRange)range {
    (void)range;
    NSAttributedString *value = [text isKindOfClass:NSAttributedString.class] ? text
        : [[NSAttributedString alloc] initWithString:text];
    [self.composition setAttributedString:value];
    self.compositionSelection = selected;
    [self send:@{@"action": @"marked", @"text": value.string}];
}
- (void)unmarkText {
    [self send:@{@"action": @"unmark"}];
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
        CGFloat scale = NSWidth(self.bounds) / [viewport[2] doubleValue];
        caret = NSMakeRect([rect[0] doubleValue] * scale, [rect[1] doubleValue] * scale,
            MAX(1, [rect[2] doubleValue] * scale), MAX(1, [rect[3] doubleValue] * scale));
    }
    return [self.window convertRectToScreen:[self convertRect:caret toView:nil]];
}
- (void)doCommandBySelector:(SEL)selector {
    [self send:@{@"action": @"command", @"selector": NSStringFromSelector(selector)}];
}
- (void)keyDown:(NSEvent *)event {
    if ((event.modifierFlags & NSEventModifierFlagCommand) && !(event.modifierFlags & NSEventModifierFlagControl)) {
        NSString *action = @{@"l": @"address", @"t": @"newTab", @"w": @"closeTab",
            @"r": @"reload", @"[": @"back", @"]": @"forward"}[event.charactersIgnoringModifiers.lowercaseString ?: @""];
        if (action) {
            self.shortcut = action;
            self.shortcutSequence++;
            return;
        }
    }
    if (event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) {
        [self send:@{@"action": @"key", @"text": event.characters ?: @"", @"unmodified": event.charactersIgnoringModifiers ?: @"",
            @"keyCode": @(event.keyCode), @"modifiers": @(event.modifierFlags), @"repeat": @(event.isARepeat), @"up": @NO}];
    } else [self interpretKeyEvents:@[event]];
}
- (void)keyUp:(NSEvent *)event {
    [self send:@{@"action": @"key", @"text": event.characters ?: @"", @"keyCode": @(event.keyCode),
        @"modifiers": @(event.modifierFlags), @"up": @YES}];
}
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
- (void)paste:(id)sender { (void)sender; [self doCommandBySelector:@selector(paste:)]; }
- (void)selectAll:(id)sender { (void)sender; [self doCommandBySelector:@selector(selectAll:)]; }
- (void)pointer:(NSEvent *)event {
    if (event.type == NSEventTypeLeftMouseDown) [self.window makeFirstResponder:self];
    NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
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
    [self send:@{@"action": @"scroll", @"x": @(point.x), @"y": @(point.y),
        @"deltaX": @(event.scrollingDeltaX), @"deltaY": @(event.scrollingDeltaY),
        @"precise": @(event.hasPreciseScrollingDeltas), @"modifiers": @(event.modifierFlags),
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
        __block CALayer *remote;
        __block NSUInteger sequence = 0;
#if defined(LAYER_BRIDGE_TEST_INPUT) || !defined(LAYER_BRIDGE_EMBEDDED)
        __block NSUInteger inputSequence = 0;
#endif
        __block NSDictionary *applied;
        __block NSString *rejection = @"";
        NSTimer *timer = [NSTimer scheduledTimerWithTimeInterval:0.02 repeats:YES block:^(NSTimer *timer) {
            (void)timer;
            NSDictionary *request = readObject(control);
            if (integerInRange(request[@"sequence"], 1, 9007199254740991.0)
                && [request[@"sequence"] unsignedIntegerValue] > sequence) {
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
                    [remote removeFromSuperlayer];
                    [remote setContextId:0];
                    remote = [[NSClassFromString(@"CALayerHost") alloc] init];
                    remote.anchorPoint = CGPointZero;
                    [remote setContextId:[source[@"contextId"] unsignedIntValue]];
                    [view.layer addSublayer:remote];
                    NSArray *rect = source[@"viewport"];
                    CGFloat width = [rect[2] doubleValue];
                    CGFloat scale = width > 0 ? NSWidth(view.bounds) / width : 1;
                    remote.transform = CATransform3DMakeScale(scale, scale, 1);
                    remote.position = CGPointMake(-[rect[0] doubleValue] * scale, -[rect[1] doubleValue] * scale);
                    [CATransaction commit];
                    applied = request;
                    view.binding = request;
                    rejection = @"";
                    if (!window.keyWindow) [window makeKeyAndOrderFront:nil];
                    if (!NSApp.active) [NSApp activateIgnoringOtherApps:YES];
                } else rejection = @"stale-or-foreign-session";
                sequence = [request[@"sequence"] unsignedIntegerValue];
            }
            NSDictionary *fresh = applied ? readObject(applied[@"snapshot"]) : nil;
            if (applied && (kill([applied[@"pid"] intValue], 0) != 0 || !liveDescriptor(fresh)
                || ![fresh[@"session"] isEqual:applied[@"session"]]
                || ![fresh[@"profile"] isEqual:applied[@"profile"]]
                || ![fresh[@"pid"] isEqual:applied[@"pid"]]
                || ![fresh[@"generation"] isEqual:applied[@"generation"]]
                || [fresh[@"contextId"] unsignedIntValue] != [remote contextId])) {
                [remote setContextId:0];
                [remote removeFromSuperlayer];
                remote = nil;
                applied = nil;
                view.binding = nil;
                rejection = @"source-exited-or-heartbeat-expired";
            }
            if (remote && applied && liveDescriptor(fresh)) {
                NSArray *rect = fresh[@"viewport"];
                CGFloat scale = NSWidth(view.bounds) / [rect[2] doubleValue];
                [CATransaction begin];
                [CATransaction setDisableActions:YES];
                remote.transform = CATransform3DMakeScale(scale, scale, 1);
                remote.position = CGPointMake(-[rect[0] doubleValue] * scale, -[rect[1] doubleValue] * scale);
                [CATransaction commit];
            }
            writeObject(output, @{
                @"pid": @(getpid()), @"windowId": @(window.windowNumber), @"sequence": @(sequence),
                @"appliedSequence": applied[@"sequence"] ?: @0, @"profile": applied[@"profile"] ?: @"",
                @"session": applied[@"session"] ?: @"", @"sourcePid": applied[@"pid"] ?: @0,
                @"targetId": applied[@"targetId"] ?: @"",
                @"contextId": remote ? @([remote contextId]) : @0, @"rejection": rejection,
                @"key": @(window.keyWindow), @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000),
                @"applicationActive": @(NSApp.active),
                @"frontmostPid": @(NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier),
                @"keyWindowClass": NSApp.keyWindow ? NSStringFromClass(NSApp.keyWindow.class) : @"",
                @"firstResponderClass": window.firstResponder ? NSStringFromClass(window.firstResponder.class) : @"",
                @"contentWidth": @(NSWidth(view.bounds)), @"contentHeight": @(NSHeight(view.bounds)),
                @"viewHidden": @(view.hidden), @"viewFrame": rectArray(view.frame),
                @"parentClass": view.superview ? NSStringFromClass(view.superview.class) : @"",
                @"parentLayerBacked": @(view.superview.wantsLayer),
                @"layerInParent": @(view.layer.superlayer != nil),
                @"nativeWindows": nativeWindowDescriptions(),
                @"shortcut": view.shortcut ?: @"", @"shortcutSequence": @(view.shortcutSequence),
                @"nativeLayerAttached": remote.superlayer ? @YES : @NO, @"nativeHostingAccepted": @NO
            });
#if defined(LAYER_BRIDGE_TEST_INPUT) || !defined(LAYER_BRIDGE_EMBEDDED)
            NSDictionary *testInput = readObject([output stringByAppendingString:@".input.json"]);
            if (integerInRange(testInput[@"sequence"], 1, 9007199254740991.0)
                && [testInput[@"sequence"] unsignedIntegerValue] > inputSequence) {
                inputSequence = [testInput[@"sequence"] unsignedIntegerValue];
                view.lastRequest = nil;
                NSString *action = testInput[@"action"], *text = testInput[@"text"];
                if ([action isEqual:@"focusHost"]) {
                    [window makeKeyAndOrderFront:nil];
                    [NSApp activateIgnoringOtherApps:YES];
                    [window makeFirstResponder:view];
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
    return timer;
}

#ifdef LAYER_BRIDGE_EMBEDDED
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
    mount.view.frame = NSMakeRect(x, NSHeight(parent.bounds) - y - height, width, height);
    mount.view.hidden = !visible;
}
void shardx_native_host_destroy(void *pointer) {
    if (!pointer || !NSThread.isMainThread) return;
    ShardXHostMount *mount = (__bridge_transfer ShardXHostMount *)pointer;
    [mount.timer invalidate];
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
        [window makeKeyAndOrderFront:nil];
        [app activateIgnoringOtherApps:YES];
        [app run];
    }
    return 0;
}
#endif // LAYER_BRIDGE_EMBEDDED
#endif
