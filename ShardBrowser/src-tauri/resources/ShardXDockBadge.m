#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#import <objc/runtime.h>

static void (*originalSetIcon)(id, SEL, NSImage *);
static void setBrowserIcon(id application, SEL selector, NSImage *image);

// This library runs in the browser, never in the launcher or Dock plugin host.
// Each browser receives its own state file, so another profile cannot overwrite
// its number or cancel its attention animation.
@interface ShardXBrowserUnread : NSObject
@property(nonatomic, copy) NSString *statePath;
@property(nonatomic) unsigned long long generation;
@property(nonatomic) NSInteger count;
@property(nonatomic) NSUInteger pulse;
@property(nonatomic) BOOL pulsing;
@property(nonatomic) NSInteger attention;
@property(nonatomic, strong) dispatch_source_t timer;
@property(nonatomic, strong) NSImage *browserIcon;
@end

@implementation ShardXBrowserUnread
- (NSImage *)loadBrowserIcon {
    NSString *prefix = @"--shardx-dock-icon=";
    for (NSString *argument in NSProcessInfo.processInfo.arguments) {
        if (![argument hasPrefix:prefix]) continue;
        NSString *path = [argument substringFromIndex:prefix.length];
        if (path.length) {
            NSImage *icon = [[NSImage alloc] initWithContentsOfFile:path];
            if (icon) return icon;
        }
    }

    NSBundle *bundle = NSBundle.mainBundle;
    NSString *name = [bundle objectForInfoDictionaryKey:@"CFBundleIconFile"];
    NSString *path = name.length ? [bundle pathForResource:name ofType:nil] : nil;
    if (!path && name.length) path = [bundle pathForResource:name ofType:@"icns"];
    return path ? [[NSImage alloc] initWithContentsOfFile:path] : nil;
}

- (void)poll {
    if (!NSApp || !NSApp.dockTile) return;
    if (!self.browserIcon) {
        self.browserIcon = [self loadBrowserIcon];
    }
    // AppKit may copy or mutate its application image. Pointer comparisons
    // cannot detect a real icon change and used to rasterize the Dock at 4 Hz.
    // Preserve this profile's artwork at the setter instead.
    if (self.browserIcon && !originalSetIcon) {
        Method setter = class_getInstanceMethod(NSApplication.class, @selector(setApplicationIconImage:));
        originalSetIcon = (void (*)(id, SEL, NSImage *))method_setImplementation(setter, (IMP)setBrowserIcon);
        NSApp.applicationIconImage = self.browserIcon;
    }
    NSString *text = [NSString stringWithContentsOfFile:self.statePath encoding:NSUTF8StringEncoding error:nil];
    unsigned int count = 0;
    unsigned long long generation = 0;
    if (!text || sscanf(text.UTF8String, "%u %llu", &count, &generation) != 2 || count > 9999) return;
    BOOL changed = self.count != (NSInteger)count;
    BOOL flash = count > 0 && generation != self.generation;
    self.count = count;
    self.generation = generation;
    NSString *label = count ? [NSString stringWithFormat:@"%u", count] : nil;
    BOOL badgeMatches = count ? [NSApp.dockTile.badgeLabel isEqualToString:label] : NSApp.dockTile.badgeLabel.length == 0;
    if (!changed && !flash && !self.pulsing && !badgeMatches) {
        // Chromium may redraw its Dock tile after a profile/window update.
        NSApp.dockTile.badgeLabel = label;
        [NSApp.dockTile display];
    }
    if (changed || flash) {
        self.pulse++;
        self.pulsing = NO;
        NSApp.dockTile.badgeLabel = label;
        [NSApp.dockTile display];
        if (self.attention != 0) {
            [NSApp cancelUserAttentionRequest:self.attention];
            self.attention = 0;
        }
        if (flash) {
            if (!NSApp.active) self.attention = [NSApp requestUserAttention:NSInformationalRequest];
            [self pulseBadge:self.pulse phase:0];
        }
        NSString *status = [NSString stringWithFormat:@"pid=%d count=%u generation=%llu\n", getpid(), count, generation];
        [status writeToFile:[self.statePath stringByAppendingString:@".status"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
    }
}
- (void)pulseBadge:(NSUInteger)pulse phase:(NSUInteger)phase {
    if (self.pulse != pulse) return;
    self.pulsing = phase < 6;
    NSApp.dockTile.badgeLabel = (self.count > 0 && (phase >= 6 || phase % 2 == 0))
        ? [NSString stringWithFormat:@"%ld", (long)self.count] : nil;
    [NSApp.dockTile display];
    if (phase < 6) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            [self pulseBadge:pulse phase:phase + 1];
        });
    }
}
@end

static ShardXBrowserUnread *monitor;
static void setBrowserIcon(id application, SEL selector, NSImage *image) {
    originalSetIcon(application, selector,
        application == NSApp && monitor.browserIcon ? monitor.browserIcon : image);
}
__attribute__((constructor)) static void startBrowserUnread(void) {
    const char *state = getenv("SHARDX_BROWSER_UNREAD_STATE");
    if (!state || !*state) return;
    @autoreleasepool {
        NSString *path = [NSString stringWithUTF8String:state];
        // Chromium helpers must not inherit the module or create their own Dock tile.
        unsetenv("SHARDX_BROWSER_UNREAD_STATE");
        unsetenv("DYLD_INSERT_LIBRARIES");
        dispatch_async(dispatch_get_main_queue(), ^{
            monitor = [ShardXBrowserUnread new];
            monitor.statePath = path;
            monitor.count = -1;
            monitor.timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
            dispatch_source_set_timer(monitor.timer, DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC, 25 * NSEC_PER_MSEC);
            dispatch_source_set_event_handler(monitor.timer, ^{ [monitor poll]; });
            dispatch_resume(monitor.timer);
        });
    }
}
