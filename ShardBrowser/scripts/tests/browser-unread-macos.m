#import <AppKit/AppKit.h>
#include <stdio.h>
#include <math.h>

// NSApplication is the actual target of the injected module. Intercept attention
// only to record invocation; the real NSDockTile badge is used for assertions.
@interface UnreadTestApplication : NSApplication
@property(nonatomic) NSInteger requests;
@property(nonatomic) NSInteger hiddenPhases;
@property(nonatomic) NSInteger iconAssignments;
@end
@implementation UnreadTestApplication
- (void)setApplicationIconImage:(NSImage *)image {
    self.iconAssignments++;
    [super setApplicationIconImage:image];
}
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
static BOOL iconMatches(NSImage *actual, NSImage *expected) {
    if (!actual || !expected) return NO;
    NSBitmapImageRep *first = [NSBitmapImageRep imageRepWithData:actual.TIFFRepresentation];
    NSBitmapImageRep *second = [NSBitmapImageRep imageRepWithData:expected.TIFFRepresentation];
    if (!first || !second) return NO;
    // AppKit can change the ICC profile and TIFF encoding when the icon is
    // assigned. Compare the complete image in sRGB, including the selected
    // background color and the unchanged white bull.
    for (NSInteger y = 1; y < 32; y++) {
        for (NSInteger x = 1; x < 32; x++) {
            NSColor *a = [[first colorAtX:x * first.pixelsWide / 32 y:y * first.pixelsHigh / 32] colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
            NSColor *b = [[second colorAtX:x * second.pixelsWide / 32 y:y * second.pixelsHigh / 32] colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
            if (!a || !b || fabs(a.alphaComponent - b.alphaComponent) > 0.015) return NO;
            if (fabs(a.redComponent - b.redComponent) > 0.03
                || fabs(a.greenComponent - b.greenComponent) > 0.03
                || fabs(a.blueComponent - b.blueComponent) > 0.03) return NO;
        }
    }
    return YES;
}
static BOOL hasMulticolorBull(NSImage *icon) {
    if (!icon) return NO;
    NSBitmapImageRep *image = [NSBitmapImageRep imageRepWithData:icon.TIFFRepresentation];
    if (!image) return NO;
    NSInteger coloredPixels = 0;
    NSInteger whitePixels = 0;
    for (NSInteger y = 1; y < 32; y++) {
        for (NSInteger x = 1; x < 32; x++) {
            NSColor *pixel = [[image colorAtX:x * image.pixelsWide / 32 y:y * image.pixelsHigh / 32] colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
            if (!pixel || pixel.alphaComponent < 0.8) continue;
            CGFloat minimum = MIN(pixel.redComponent, MIN(pixel.greenComponent, pixel.blueComponent));
            CGFloat maximum = MAX(pixel.redComponent, MAX(pixel.greenComponent, pixel.blueComponent));
            if (maximum - minimum > 0.2) coloredPixels++;
            if (minimum > 0.9) whitePixels++;
        }
    }
    return coloredPixels > 20 && whitePixels > 20;
}
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3 && argc != 4) return 2;
        UnreadTestApplication *app = [UnreadTestApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSString *state = [NSString stringWithUTF8String:argv[1]];
        NSInteger wanted = atoi(argv[2]);
        NSImage *expectedIcon = nil;
        BOOL selectedColor = argc == 4;
        if (argc == 4) {
            NSString *iconArgument = [NSString stringWithUTF8String:argv[3]];
            NSString *iconPrefix = @"--shardx-dock-icon=";
            if (![iconArgument hasPrefix:iconPrefix]) return 2;
            NSString *dockIconPath = [iconArgument substringFromIndex:iconPrefix.length];
            NSImage *dockIcon = [[NSImage alloc] initWithSize:NSMakeSize(32, 32)];
            [dockIcon lockFocus];
            [[NSColor colorWithSRGBRed:132.0 / 255 green:204.0 / 255 blue:22.0 / 255 alpha:1.0] setFill];
            [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(0, 0, 32, 32) xRadius:7 yRadius:7] fill];
            [[NSColor whiteColor] setFill];
            NSBezierPath *leftHorn = [NSBezierPath bezierPath];
            [leftHorn moveToPoint:NSMakePoint(10, 22)];
            [leftHorn curveToPoint:NSMakePoint(5, 28) controlPoint1:NSMakePoint(6, 22) controlPoint2:NSMakePoint(5, 25)];
            [leftHorn curveToPoint:NSMakePoint(15, 24) controlPoint1:NSMakePoint(6, 31) controlPoint2:NSMakePoint(12, 29)];
            [leftHorn closePath];
            [leftHorn fill];
            NSBezierPath *rightHorn = [NSBezierPath bezierPath];
            [rightHorn moveToPoint:NSMakePoint(22, 22)];
            [rightHorn curveToPoint:NSMakePoint(27, 28) controlPoint1:NSMakePoint(26, 22) controlPoint2:NSMakePoint(27, 25)];
            [rightHorn curveToPoint:NSMakePoint(17, 24) controlPoint1:NSMakePoint(26, 31) controlPoint2:NSMakePoint(20, 29)];
            [rightHorn closePath];
            [rightHorn fill];
            [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(10, 12, 12, 14) xRadius:5 yRadius:5] fill];
            [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(12, 8, 8, 7) xRadius:3 yRadius:3] fill];
            [[NSColor colorWithSRGBRed:64.0 / 255 green:53.0 / 255 blue:111.0 / 255 alpha:1.0] setFill];
            [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(13, 20, 2, 2)] fill];
            [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(17, 20, 2, 2)] fill];
            [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(14, 13, 2, 3)] fill];
            [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(17, 13, 2, 3)] fill];
            [dockIcon unlockFocus];
            NSBitmapImageRep *iconRepresentation = [NSBitmapImageRep imageRepWithData:dockIcon.TIFFRepresentation];
            NSInteger greenPixels = 0;
            NSInteger whitePixels = 0;
            for (NSInteger y = 0; y < iconRepresentation.pixelsHigh; y++) {
                for (NSInteger x = 0; x < iconRepresentation.pixelsWide; x++) {
                    NSColor *pixel = [[iconRepresentation colorAtX:x y:y] colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
                    if (pixel.greenComponent > 0.65 && pixel.redComponent < 0.65 && pixel.blueComponent < 0.5) greenPixels++;
                    if (pixel.redComponent > 0.95 && pixel.greenComponent > 0.95 && pixel.blueComponent > 0.95) whitePixels++;
                }
            }
            if (greenPixels < 20) fail(@"profile icon fixture background is not green");
            if (whitePixels < 20) fail(@"profile icon fixture bull is not white");
            NSData *iconData = [iconRepresentation representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (![iconData writeToFile:dockIconPath atomically:YES]) fail(@"could not write Dock icon fixture");
            expectedIcon = [[NSImage alloc] initWithContentsOfFile:dockIconPath];
        } else {
            expectedIcon = [[NSImage alloc] initWithContentsOfFile:[NSBundle.mainBundle pathForResource:@"app" ofType:@"icns"]];
        }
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
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2400 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            // Reproduce Chromium replacing the bundle icon after startup.
            app.applicationIconImage = [NSImage imageWithSize:NSMakeSize(32, 32) flipped:NO drawingHandler:^BOOL(NSRect rect) {
                [[NSColor redColor] setFill];
                NSRectFill(rect);
                return YES;
            }];
        });
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            BOOL iconApplied = selectedColor
                ? iconMatches(app.applicationIconImage, expectedIcon)
                : hasMulticolorBull(app.applicationIconImage);
            if (!iconApplied) {
                fail([NSString stringWithFormat:@"browser redraw erased the branded application icon for count %ld", (long)wanted]);
            }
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
            if (app.iconAssignments > 5) fail(@"unchanged browser icon was repeatedly rasterized");
            printf("pid=%d count=%ld attention=1 flashed=1 cleared=1 icon=1\n", getpid(), (long)wanted);
            exit(0);
        });
        [app run];
    }
}
