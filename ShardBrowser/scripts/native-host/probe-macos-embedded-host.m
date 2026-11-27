// Exercises the exact NSView entry points linked into the Tauri launcher.
#define LAYER_BRIDGE_EMBEDDED 1
#define LAYER_BRIDGE_TEST_INPUT 1
#include "probe-macos-layer-bridge.m"

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc >= 3 && strcmp(argv[1], "inventory") == 0) return inventory(argc, argv);
        if (argc == 3 && strcmp(argv[1], "image") == 0) return inspectImage([NSString stringWithUTF8String:argv[2]]);
        if (argc != 4 || strcmp(argv[1], "host") != 0) return 2;
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(180, 120, 960, 640)
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
            backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        window.title = @"niuniu 原生嵌入验证";
        void *mount = shardx_native_host_create((__bridge void *)window.contentView, argv[2], argv[3]);
        if (!mount) return 3;
        shardx_native_host_frame(mount, 0, 0, 960, 640, true);
        NSString *output = [NSString stringWithUTF8String:argv[3]];
        [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) {
            (void)timer;
            shardx_native_host_frame(mount, 0, 0, NSWidth(window.contentView.bounds), NSHeight(window.contentView.bounds), true);
            if ([NSFileManager.defaultManager fileExistsAtPath:[output stringByAppendingString:@".stop"]]) {
                shardx_native_host_destroy(mount);
                [app terminate:nil];
            }
        }];
        [window makeKeyAndOrderFront:nil];
        [app activateIgnoringOtherApps:YES];
        [app run];
    }
    return 0;
}
