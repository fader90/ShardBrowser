// Isolated feasibility probe, not the production native-host adapter.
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
        || !([source[@"profile"] isEqual:@"A"] || [source[@"profile"] isEqual:@"B"])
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

#ifdef LAYER_BRIDGE_OBSERVER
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

static BOOL remoteKeyTracking(id object, SEL selector) {
    if (object == inputView) return remoteFocused;
    Class superclass = class_getSuperclass(object_getClass(object));
    IMP implementation = class_getMethodImplementation(superclass, selector);
    return ((BOOL (*)(id, SEL))implementation)(object, selector);
}

static void bindInputView(NSView *current) {
    if (!current || current == inputView) return;
    if (inputView && originalInputClass) object_setClass(inputView, originalInputClass);
    inputView = current;
    originalInputClass = object_getClass(current);
    SEL selector = NSSelectorFromString(@"isKeyTrackingWindowKey");
    Method method = class_getInstanceMethod(originalInputClass, selector);
    if (!method) return;
    NSString *name = [@"ShardXLayerBridge_" stringByAppendingString:NSStringFromClass(originalInputClass)];
    Class bridge = NSClassFromString(name);
    if (!bridge) {
        bridge = objc_allocateClassPair(originalInputClass, name.UTF8String, 0);
        if (!bridge) return;
        class_addMethod(bridge, selector, (IMP)remoteKeyTracking, method_getTypeEncoding(method));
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
    return @{
        @"pid": @(getpid()), @"profile": identity, @"session": session, @"generation": @1,
        @"sample": @(++samples), @"contextId": exportedContext ? @([exportedContext contextId]) : @0,
        @"sourceWindowId": @(originalWindowId), @"sourceVisible": @(sourceWindow.visible),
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
        @"viewport": rectArray(viewport), @"contentSize": rectArray(sourceView.bounds),
        @"retireRequested": @(retired), @"restored": @(restored),
        @"nativeHostingAccepted": @NO
    };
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
        NSString *error = bound ? @"unsupported-native-input" : @"stale-or-foreign-session";
        @try {
            if (bound && [action isEqual:@"restore"]) {
                restoreSource();
                succeeded = restored;
            } else if (bound && inputView && !restored) {
                [sourceWindow makeFirstResponder:inputView];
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
        writeObject([snapshotPath stringByAppendingFormat:@".ack-%@.json", requestId], @{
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
        retired = getenv("SHARDX_LAYER_BRIDGE_RETIRE") != NULL;
        unsetenv("SHARDX_LAYER_BRIDGE_SNAPSHOT");
        unsetenv("SHARDX_LAYER_BRIDGE_PROFILE");
        unsetenv("SHARDX_LAYER_BRIDGE_SESSION");
        unsetenv("SHARDX_LAYER_BRIDGE_RETIRE");
        unsetenv("SHARDX_LAYER_BRIDGE_HOST_STATE");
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
static int inventory(int argc, const char *argv[]) {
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

static int inspectImage(NSString *path) {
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
        NSView *view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 960, 640)];
        view.wantsLayer = YES;
        view.layer.backgroundColor = NSColor.magentaColor.CGColor;
        view.layer.masksToBounds = YES;
        window.contentView = view;
        __block CALayer *remote;
        __block NSUInteger sequence = 0;
        __block NSDictionary *applied;
        __block NSString *rejection = @"";
        [NSTimer scheduledTimerWithTimeInterval:0.02 repeats:YES block:^(NSTimer *timer) {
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
                    rejection = @"";
                    [window makeKeyAndOrderFront:nil];
                    [app activateIgnoringOtherApps:YES];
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
                rejection = @"source-exited-or-heartbeat-expired";
            }
            writeObject(output, @{
                @"pid": @(getpid()), @"windowId": @(window.windowNumber), @"sequence": @(sequence),
                @"appliedSequence": applied[@"sequence"] ?: @0, @"profile": applied[@"profile"] ?: @"",
                @"session": applied[@"session"] ?: @"", @"sourcePid": applied[@"pid"] ?: @0,
                @"contextId": remote ? @([remote contextId]) : @0, @"rejection": rejection,
                @"key": @(window.keyWindow), @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000),
                @"nativeLayerAttached": remote.superlayer ? @YES : @NO, @"nativeHostingAccepted": @NO
            });
            if ([NSFileManager.defaultManager fileExistsAtPath:[output stringByAppendingString:@".stop"]]) {
                [remote setContextId:0];
                [remote removeFromSuperlayer];
                [app terminate:nil];
            }
        }];
        [window makeKeyAndOrderFront:nil];
        [app activateIgnoringOtherApps:YES];
        [app run];
    }
    return 0;
}
#endif
