#import <AppKit/AppKit.h>
// A real AppKit application, so assertions inspect the actual NSDockTile state
// of the receiving process instead of a mocked notification API.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        NSString *output = [NSString stringWithUTF8String:argv[1]];
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        [NSTimer scheduledTimerWithTimeInterval:0.08 repeats:YES block:^(NSTimer *timer) {
            (void)timer;
            NSDictionary *snapshot = @{ @"pid": @(getpid()), @"badge": app.dockTile.badgeLabel ?: @"" };
            NSData *data = [NSJSONSerialization dataWithJSONObject:snapshot options:0 error:nil];
            [data writeToFile:output atomically:YES];
        }];
        [app run];
    }
    return 0;
}
