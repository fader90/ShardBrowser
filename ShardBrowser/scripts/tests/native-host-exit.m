#define LAYER_BRIDGE_EMBEDDED
#include "../native-host/probe-macos-layer-bridge.m"
#include <assert.h>

@interface ExitDelegate : NSObject <NSApplicationDelegate>
@end
@implementation ExitDelegate
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
    (void)app;
    return NSTerminateLater;
}
@end
@interface DefaultExitDelegate : NSObject <NSApplicationDelegate>
@end
@implementation DefaultExitDelegate
@end

static NSUInteger requests;
static void requestExit(void) { requests++; }

int main(int argc, const char *argv[]) {
    (void)argv;
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        id delegate = argc > 1 ? [DefaultExitDelegate new] : [ExitDelegate new];
        app.delegate = delegate;
        shardx_native_host_exit_handler(requestExit);
        assert([delegate applicationShouldTerminate:app] == NSTerminateCancel);
        assert([delegate applicationShouldTerminate:app] == NSTerminateCancel);
        assert(requests == 2);
        shardx_native_host_exit_handler(NULL);
        assert([delegate applicationShouldTerminate:app] == (argc > 1 ? NSTerminateNow : NSTerminateLater));
        assert(requests == 2);
        puts("native Cocoa quit deferral passed");
    }
    return 0;
}
