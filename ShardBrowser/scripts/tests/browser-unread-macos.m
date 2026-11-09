#import <AppKit/AppKit.h>
#include <stdio.h>

// NSApplication is the actual target of the injected module. Intercept attention
// only to record invocation; the real NSDockTile badge is used for assertions.
@interface UnreadTestApplication : NSApplication
@property(nonatomic) NSInteger requests;
@property(nonatomic) NSInteger hiddenPhases;
@end
@implementation UnreadTestApplication
- (NSInteger)requestUserAttention:(NSRequestUserAttentionType)type {
    (void)type;
    self.requests++;
    return self.requests;
}
- (void)cancelUserAttentionRequest:(NSInteger)request { (void)request; }
@end
static void fail(NSString *message) {
    fprintf(stderr, "%s\n", message.UTF8String); exit(1);
}
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3) return 2;
        UnreadTestApplication *app = [UnreadTestApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSString *state = [NSString stringWithUTF8String:argv[1]];
        NSInteger wanted = atoi(argv[2]);
        NSString *label = [NSString stringWithFormat:@"%ld", (long)wanted];
        dispatch_source_t sampler = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
        dispatch_source_set_timer(sampler, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), 50 * NSEC_PER_MSEC, 0);
        dispatch_source_set_event_handler(sampler, ^{
            if (!app.dockTile.badgeLabel.length) app.hiddenPhases++;
        });
        dispatch_resume(sampler);
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            NSString *value = [NSString stringWithFormat:@"%ld 1\n", (long)wanted];
            [value writeToFile:state atomically:YES encoding:NSUTF8StringEncoding error:nil];
        });
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (![app.dockTile.badgeLabel isEqualToString:label]) fail(@"browser badge did not reach expected count");
            if (app.requests != 1) fail(@"attention was lost or duplicated by heartbeat");
            if (app.hiddenPhases < 2) fail(@"badge did not flash before becoming stable");
            dispatch_source_cancel(sampler);
            // A browser redraw must not erase a stable unread badge.
            app.dockTile.badgeLabel = nil;
        });
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            if (![app.dockTile.badgeLabel isEqualToString:label]) fail(@"browser redraw erased the badge");
            [@"0 1\n" writeToFile:state atomically:YES encoding:NSUTF8StringEncoding error:nil];
        });
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            if (app.dockTile.badgeLabel.length) fail(@"browser badge did not clear");
            if (app.requests != 1) fail(@"clearing badge requested attention");
            printf("pid=%d count=%ld attention=1 flashed=1 cleared=1\n", getpid(), (long)wanted);
            exit(0);
        });
        [app run];
    }
}
