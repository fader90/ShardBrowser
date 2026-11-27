#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <unistd.h>

static NSString *snapshotPath;
static NSString *profile;
static NSString *role;
static NSUInteger sampleNumber;
static BOOL terminating;
static NSDictionary *attachmentProbe;

// A WindowServer number is not an NSWindow/NSView handle. Resolve a known peer
// through public AppKit before considering addSubview/addChildWindow; never
// mutate a window when the peer object does not exist in this process.
static void probePeerWindow(void) {
    NSData *data = [NSData dataWithContentsOfFile:[snapshotPath stringByAppendingString:@".attach-request.json"]];
    if (!data || data.length > 4096) return;
    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![parsed isKindOfClass:NSDictionary.class]) return;
    NSDictionary *request = parsed;
    NSString *requestId = request[@"requestId"];
    NSNumber *peerPid = request[@"hostPid"];
    NSNumber *peerId = request[@"hostWindowId"];
    if (![requestId isKindOfClass:NSString.class] || requestId.length == 0
        || ![peerPid isKindOfClass:NSNumber.class] || ![peerId isKindOfClass:NSNumber.class]
        || peerPid.intValue <= 0 || peerPid.intValue == getpid() || peerId.integerValue <= 0) return;
    if ([attachmentProbe[@"requestId"] isEqual:requestId]) return;
    NSWindow *own = nil;
    for (NSWindow *window in NSApp.windows) {
        if (window.visible && window.contentView && window.windowNumber > 0) { own = window; break; }
    }
    if (!own) return;
    CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, peerId.unsignedIntValue);
    NSArray *windows = list ? CFBridgingRelease(list) : @[];
    NSDictionary *peer = nil;
    for (NSDictionary *candidate in windows) {
        if ([candidate[(id)kCGWindowNumber] isEqual:peerId]) { peer = candidate; break; }
    }
    BOOL ownerVerified = [peer[(id)kCGWindowOwnerPID] isEqual:peerPid];
    NSWindow *resolved = [NSApp windowWithWindowNumber:peerId.integerValue];
    attachmentProbe = @{
        @"requestId": requestId, @"route": @"public-appkit-window-lookup",
        @"callerPid": @(getpid()), @"hostPid": peerPid, @"hostWindowId": peerId,
        @"peerOwnerVerified": @(ownerVerified),
        @"peerOnscreen": peer[(id)kCGWindowIsOnscreen] ?: @NO,
        @"ownWindowId": @(own.windowNumber),
        @"ownWindowLookupSucceeded": @((BOOL)([NSApp windowWithWindowNumber:own.windowNumber] == own)),
        @"peerWindowObjectResolved": @((BOOL)(resolved != nil)),
        @"peerContentViewResolved": @((BOOL)(resolved.contentView != nil)),
        @"attachPerformed": @NO,
        @"status": !ownerVerified ? @"peer-ownership-not-verified"
            : resolved ? @"peer-object-resolved-not-attached"
            : @"blocked-foreign-window-object-unavailable"
    };
}

static NSDictionary *windowInfo(NSWindow *window) {
    NSRect frame = window.frame;
    BOOL topLevel = window.parentWindow == nil && window.level == NSNormalWindowLevel
        && (window.styleMask & NSWindowStyleMaskTitled) != 0;
    return @{
        @"id": @(window.windowNumber), @"pid": @(getpid()),
        @"class": NSStringFromClass(window.class),
        @"contentViewClass": window.contentView ? NSStringFromClass(window.contentView.class) : @"",
        @"parentId": window.parentWindow ? @(window.parentWindow.windowNumber) : @0,
        @"visible": @(window.visible), @"miniaturized": @(window.miniaturized),
        @"key": @(window.keyWindow), @"topLevel": @(topLevel),
        @"scale": @(window.backingScaleFactor),
        @"frame": @[@(frame.origin.x), @(frame.origin.y), @(frame.size.width), @(frame.size.height)]
    };
}

static void publish(NSString *phase) {
    if (!snapshotPath || !NSApp) return;
    if (!terminating) probePeerWindow();
    NSMutableArray *windows = [NSMutableArray array];
    for (NSWindow *window in NSApp.windows) [windows addObject:windowInfo(window)];
    NSMutableDictionary *snapshot = [@{
        @"pid": @(getpid()), @"profile": profile ?: @"", @"role": role ?: @"",
        @"sample": @(++sampleNumber), @"phase": phase, @"windows": windows,
        @"timestamp": @([[NSDate date] timeIntervalSince1970])
    } mutableCopy];
    if (attachmentProbe) snapshot[@"crossProcessAttachment"] = attachmentProbe;
    NSError *error = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:snapshot options:0 error:&error];
    if (!data || ![data writeToFile:snapshotPath options:NSDataWritingAtomic error:&error]) {
        fprintf(stderr, "Native probe snapshot: %s\n", error.localizedDescription.UTF8String);
    }
}

static void startSampling(void) {
    [[NSNotificationCenter defaultCenter] addObserverForName:NSWindowWillCloseNotification object:nil queue:nil
        usingBlock:^(NSNotification *notification) { (void)notification; if (!terminating) publish(@"window-will-close"); }];
    [[NSNotificationCenter defaultCenter] addObserverForName:NSApplicationWillTerminateNotification object:nil queue:nil
        usingBlock:^(NSNotification *notification) { (void)notification; terminating = YES; publish(@"application-will-terminate"); }];
    [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) {
        (void)timer;
        if (!terminating) publish(@"sample");
        if ([[NSFileManager defaultManager] fileExistsAtPath:[snapshotPath stringByAppendingString:@".stop"]]) {
            [NSApp terminate:nil];
        }
    }];
}

#ifdef PROBE_OBSERVER
// This module observes public AppKit objects. It exposes no embedding API.
__attribute__((constructor)) static void observeBrowser(void) {
    const char *output = getenv("NIUNIU_NATIVE_PROBE_SNAPSHOT");
    const char *identity = getenv("NIUNIU_NATIVE_PROBE_PROFILE");
    if (!output || !identity) return;
    @autoreleasepool {
        snapshotPath = [NSString stringWithUTF8String:output];
        profile = [NSString stringWithUTF8String:identity];
        role = @"browser";
        // Chromium helper processes must not load the observer again.
        unsetenv("NIUNIU_NATIVE_PROBE_SNAPSHOT");
        unsetenv("NIUNIU_NATIVE_PROBE_PROFILE");
        unsetenv("DYLD_INSERT_LIBRARIES");
        dispatch_async(dispatch_get_main_queue(), ^{ startSampling(); });
    }
}
#else
static int inventory(int argc, const char *argv[]) {
    NSMutableSet *pids = [NSMutableSet set];
    for (int index = 2; index < argc; index++) [pids addObject:@(atoi(argv[index]))];
    CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionAll, kCGNullWindowID);
    if (!list) return 3;
    NSArray *all = CFBridgingRelease(list);
    NSMutableArray *windows = [NSMutableArray array];
    for (NSDictionary *window in all) {
        NSNumber *pid = window[(id)kCGWindowOwnerPID];
        if (![pids containsObject:pid]) continue;
        [windows addObject:@{
            @"pid": pid, @"id": window[(id)kCGWindowNumber] ?: @0,
            @"visible": window[(id)kCGWindowIsOnscreen] ?: @NO,
            @"topLevel": @([window[(id)kCGWindowLayer] integerValue] == 0),
            @"layer": window[(id)kCGWindowLayer] ?: @0
        }];
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:windows options:0 error:nil];
    puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
    return 0;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc >= 3 && strcmp(argv[1], "inventory") == 0) return inventory(argc, argv);
        if (argc == 3 && strcmp(argv[1], "activate") == 0) {
            NSRunningApplication *application = [NSRunningApplication runningApplicationWithProcessIdentifier:atoi(argv[2])];
            BOOL activated = [application activateWithOptions:NSApplicationActivateIgnoringOtherApps];
            printf("{\"activationRequested\":%s,\"pid\":%d}\n", activated ? "true" : "false", atoi(argv[2]));
            return activated ? 0 : 3;
        }
        if (argc != 3 || strcmp(argv[1], "host") != 0) return 2;
        snapshotPath = [NSString stringWithUTF8String:argv[2]];
        role = @"host";
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 960, 640)
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
            backing:NSBackingStoreBuffered defer:NO];
        window.title = @"niuniu 原生承载验证";
        window.releasedWhenClosed = NO;
        [window center];
        [window makeKeyAndOrderFront:nil];
        [app activateIgnoringOtherApps:YES];
        startSampling();
        [app run];
    }
    return 0;
}
#endif
