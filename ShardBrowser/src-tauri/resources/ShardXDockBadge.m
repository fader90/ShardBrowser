#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <dispatch/dispatch.h>

@interface ShardXDockBadge : NSObject <NSDockTilePlugIn>
@property(nonatomic, strong) NSDockTile *dockTile;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSNumber *> *unreadByProfile;
@property(nonatomic) NSUInteger flashGeneration;
@end

@implementation ShardXDockBadge

- (void)setDockTile:(NSDockTile *)dockTile {
    if (!dockTile) {
        self.flashGeneration++;
        [[NSDistributedNotificationCenter defaultCenter] removeObserver:self];
        self.dockTile = nil;
        return;
    }
    self.dockTile = dockTile;
    self.unreadByProfile = [NSMutableDictionary dictionary];
    [[NSDistributedNotificationCenter defaultCenter]
        addObserver:self
        selector:@selector(unreadChanged:)
        name:@"com.niuniu.browser.unread"
        object:nil
        suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
}

- (void)unreadChanged:(NSNotification *)notification {
    if (![notification.object isKindOfClass:[NSString class]]) return;
    NSArray<NSString *> *parts = [notification.object componentsSeparatedByString:@"|"];
    if (parts.count != 3) return;
    NSString *profile = parts[0];
    NSInteger count = parts[1].integerValue;
    if (profile.length == 0 || count < 0 || count > 9999) return;

    dispatch_async(dispatch_get_main_queue(), ^{
        if (count == 0) [self.unreadByProfile removeObjectForKey:profile];
        else self.unreadByProfile[profile] = @(count);
        NSInteger total = 0;
        for (NSNumber *value in self.unreadByProfile.allValues) {
            total = MIN(total + value.integerValue, 9999);
        }
        self.dockTile.badgeLabel = total > 0 ? [NSString stringWithFormat:@"%ld", (long)total] : nil;
        [self.dockTile display];
        NSUInteger generation = ++self.flashGeneration;
        if (parts[2].boolValue && total > 0) {
            [[NSApplication sharedApplication] requestUserAttention:NSInformationalRequest];
            [self pulseBadge:self.dockTile.badgeLabel generation:generation phase:0];
        }
    });
}

- (void)pulseBadge:(NSString *)label generation:(NSUInteger)generation phase:(NSUInteger)phase {
    if (generation != self.flashGeneration || !self.dockTile) return;
    self.dockTile.badgeLabel = phase % 2 == 0 ? label : nil;
    [self.dockTile display];
    if (phase >= 5) {
        self.dockTile.badgeLabel = label;
        [self.dockTile display];
        return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(250 * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
        [self pulseBadge:label generation:generation phase:phase + 1];
    });
}

- (void)dealloc {
    [[NSDistributedNotificationCenter defaultCenter] removeObserver:self];
}

@end
