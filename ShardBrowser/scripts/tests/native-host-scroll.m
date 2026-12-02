#define LAYER_BRIDGE_OBSERVER
#include "../native-host/probe-macos-layer-bridge.m"
#include <assert.h>

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        sourceWindow = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 800, 600)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
        inputView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 800, 600)];
        sourceWindow.contentView = inputView;
        NSDictionary *request = @{@"x": @30, @"y": @40, @"deltaX": @0.125, @"deltaY": @-0.25,
            @"wheelX": @0.01, @"wheelY": @-0.02, @"precise": @YES, @"inverted": @YES,
            @"phase": @(NSEventPhaseEnded), @"momentum": @(NSEventPhaseBegan),
            @"modifiers": @(NSEventModifierFlagShift)};
        NSEvent *event = scrollEvent(request);
        assert(event.window == sourceWindow);
        assert(sourceWindow.windowNumber == -1);
        assert(fabs(event.scrollingDeltaX - 0.125) < 0.000001);
        assert(fabs(event.scrollingDeltaY + 0.25) < 0.000001);
        assert(fabs(event.deltaX - 0.01) < 0.000001);
        assert(fabs(event.deltaY + 0.02) < 0.000001);
        assert(event.hasPreciseScrollingDeltas);
        assert(event.isDirectionInvertedFromDevice);
        assert(event.phase == NSEventPhaseEnded);
        assert(event.momentumPhase == NSEventPhaseBegan);
        assert(event.modifierFlags & NSEventModifierFlagShift);
        assert(NSEqualPoints(event.locationInWindow, NSMakePoint(30, 40)));
        NSEvent *wheel = scrollEvent(@{@"x": @10, @"y": @20, @"deltaX": @0, @"deltaY": @3,
            @"precise": @NO, @"phase": @0, @"momentum": @0});
        assert(!wheel.hasPreciseScrollingDeltas);
        assert(wheel.scrollingDeltaY == 3);
        assert(event.scrollingDeltaY == -0.25);
        puts("native fractional scroll, wheel ticks, phase, momentum, direction and deferred window identity passed");
    }
    return 0;
}
