#define main layerBridgeMain
#include "../native-host/probe-macos-layer-bridge.m"
#undef main
#include <assert.h>

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSString *directory = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        assert([NSFileManager.defaultManager createDirectoryAtPath:directory
            withIntermediateDirectories:NO attributes:nil error:nil]);
        NSString *control = [directory stringByAppendingPathComponent:@"control.json"];
        NSString *output = [directory stringByAppendingPathComponent:@"host.json"];
        NSString *snapshot = [directory stringByAppendingPathComponent:@"source-recovery.json"];
        uint32_t (*connection)(void) = dlsym(RTLD_DEFAULT, "CGSMainConnectionID");
        id context = [NSClassFromString(@"CAContext") contextWithCGSConnection:connection() options:@{}];
        [context setLayer:[CALayer layer]];
        NSMutableDictionary *source = [@{@"pid": @(getpid()), @"generation": @1,
            @"contextId": @([context contextId]), @"profile": @"recovery", @"session": @"bound",
            @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000),
            @"viewport": @[@0, @0, @320, @240]} mutableCopy];
        NSMutableDictionary *request = [@{@"sequence": @1, @"pid": @(getpid()), @"generation": @1,
            @"profile": @"recovery", @"session": @"bound", @"snapshot": snapshot, @"targetId": @"page"} mutableCopy];
        writeObject(snapshot, source);
        writeObject(control, request);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 320, 240)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        ShardXNativeInputView *view = [[ShardXNativeInputView alloc] initWithFrame:NSMakeRect(0, 0, 320, 240)];
        view.wantsLayer = YES;
        window.contentView = view;
        NSTimer *timer = serveHost(window, view, control, output, NO);
        [timer fire];
        assert(view.binding && view.layer.sublayers.count == 1);
        CALayer *originalLayer = view.layer.sublayers.firstObject;
        NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 80, 24)];
        [view addSubview:field];
        [window makeFirstResponder:field];
        NSResponder *editor = window.firstResponder;
        request[@"sequence"] = @2;
        request[@"targetId"] = @"second-page";
        writeObject(control, request);
        [timer fire];
        assert(view.layer.sublayers.firstObject == originalLayer);
        assert(window.firstResponder == editor);
        assert([view.binding[@"targetId"] isEqual:@"second-page"]);
        [field removeFromSuperview];
        source[@"timestamp"] = @0;
        writeObject(snapshot, source);
        [timer fire];
        assert(!view.binding && view.layer.sublayers.count == 0);
        source[@"timestamp"] = @(NSDate.date.timeIntervalSince1970 * 1000);
        writeObject(snapshot, source);
        [timer fire];
        assert(view.binding && view.layer.sublayers.count == 1);
        CALayer *recoveredLayer = view.layer.sublayers.firstObject;
        source[@"contextId"] = @12346;
        writeObject(snapshot, source);
        [timer fire];
        assert(view.binding && view.layer.sublayers.firstObject == recoveredLayer);
        assert([recoveredLayer contextId] == 12346);
        // A different source session must never inherit the selected binding.
        source[@"session"] = @"foreign";
        writeObject(snapshot, source);
        [timer fire];
        [timer fire];
        assert(!view.binding && view.layer.sublayers.count == 0);
        source[@"session"] = @"bound";
        writeObject(snapshot, source);
        [timer fire];
        assert(view.binding && view.layer.sublayers.count == 1);
        request[@"sequence"] = @3;
        request[@"action"] = @"detach";
        writeObject(control, request);
        [timer fire];
        [timer fire];
        assert(!view.binding && view.layer.sublayers.count == 0);
        [timer invalidate];
        [window close];
        [NSFileManager.defaultManager removeItemAtPath:directory error:nil];
        puts("native heartbeat recovery reattached the bound layer; foreign sessions and explicit detach stayed detached");
    }
    return 0;
}
