#define LAYER_BRIDGE_EMBEDDED
#ifndef BRIDGE_SOURCE
#define BRIDGE_SOURCE "../native-host/probe-macos-layer-bridge.m"
#endif
#include BRIDGE_SOURCE
#include <assert.h>

static void check(BOOL condition, const char *message) {
    if (!condition) { fprintf(stderr, "FAIL: %s\n", message); exit(1); }
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSString *directory = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        check([NSFileManager.defaultManager createDirectoryAtPath:directory
            withIntermediateDirectories:NO attributes:nil error:nil], "create fixture directory");
        NSString *control = [directory stringByAppendingPathComponent:@"control.json"];
        NSString *snapshot = [directory stringByAppendingPathComponent:@"source-visibility.json"];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 640, 480)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        NSView *parent = window.contentView;
        NSButton *underlying = [[NSButton alloc] initWithFrame:NSMakeRect(20, 20, 600, 440)];
        underlying.title = @"underlying workspace";
        [parent addSubview:underlying];
        void *pointer = shardx_native_host_create((__bridge void *)parent, control.UTF8String,
            [directory stringByAppendingPathComponent:@"host.json"].UTF8String);
        check(pointer != NULL, "mount native host");
        ShardXHostMount *mount = (__bridge ShardXHostMount *)pointer;
        uint32_t (*connection)(void) = dlsym(RTLD_DEFAULT, "CGSMainConnectionID");
        id context = [NSClassFromString(@"CAContext") contextWithCGSConnection:connection() options:@{}];
        [context setLayer:[CALayer layer]];
        NSMutableDictionary *source = [@{@"pid": @(getpid()), @"generation": @1,
            @"contextId": @([context contextId]), @"profile": @"visibility", @"session": @"bound",
            @"timestamp": @(NSDate.date.timeIntervalSince1970 * 1000),
            @"viewport": @[@0, @0, @600, @440]} mutableCopy];
        NSMutableDictionary *request = [@{@"sequence": @1, @"pid": @(getpid()), @"generation": @1,
            @"profile": @"visibility", @"session": @"bound", @"snapshot": snapshot} mutableCopy];
        writeObject(snapshot, source);
        writeObject(control, request);
        [mount.timer fire];
        shardx_native_host_frame(pointer, 20, 20, 600, 440, true);
        check(!mount.view.hidden && mount.view.binding, "attached viewport is visible");
        check([parent hitTest:NSMakePoint(100, 100)] == mount.view, "attached viewport receives input");
        [window makeFirstResponder:mount.view];
        request[@"sequence"] = @2;
        request[@"action"] = @"detach";
        writeObject(control, request);
        [mount.timer fire];
        check(mount.view.hidden, "explicit detach must hide the native input overlay");
        check(!mount.view.binding && mount.view.layer.sublayers.count == 0, "detach removes binding and compositor");
        check(window.firstResponder != mount.view, "detach releases keyboard focus");
        check([parent hitTest:NSMakePoint(100, 100)] == underlying, "underlying workspace receives clicks after detach");
        // A previously queued visible frame cannot resurrect an empty overlay.
        shardx_native_host_frame(pointer, 20, 20, 600, 440, true);
        check(mount.view.hidden, "late visible frame stays hidden without a live binding");
        shardx_native_host_frame(pointer, 0, 0, 0, 0, false);
        request[@"sequence"] = @3;
        [request removeObjectForKey:@"action"];
        writeObject(control, request);
        [mount.timer fire];
        check(mount.view.hidden && mount.view.binding, "restart on another route stays hidden");
        shardx_native_host_frame(pointer, 20, 20, 600, 440, true);
        check(!mount.view.hidden, "return to workspace restores the viewport");
        source[@"timestamp"] = @0;
        writeObject(snapshot, source);
        [mount.timer fire];
        check(mount.view.hidden && !mount.view.binding, "source expiry hides the overlay");
        source[@"timestamp"] = @(NSDate.date.timeIntervalSince1970 * 1000);
        writeObject(snapshot, source);
        [mount.timer fire];
        check(!mount.view.hidden && mount.view.binding, "live source recovery restores a requested viewport");
        shardx_native_host_frame(pointer, 0, 0, 0, 0, false);
        source[@"timestamp"] = @0;
        writeObject(snapshot, source);
        [mount.timer fire];
        source[@"timestamp"] = @(NSDate.date.timeIntervalSince1970 * 1000);
        writeObject(snapshot, source);
        [mount.timer fire];
        check(mount.view.hidden && mount.view.binding, "heartbeat recovery respects route visibility");
        check([parent hitTest:NSMakePoint(100, 100)] == underlying, "route remains clickable after recovery");
        shardx_native_host_destroy(pointer);
        check(parent.subviews.count == 1 && parent.subviews.firstObject == underlying, "destroy removes native overlay");
        [window close];
        [NSFileManager.defaultManager removeItemAtPath:directory error:nil];
        puts("native visibility passed: detach, late frame, underlying clicks, focus, restart, route hide, expiry/recovery, destroy");
    }
    return 0;
}
