#define LAYER_BRIDGE_OBSERVER
#include "../native-host/probe-macos-layer-bridge.m"
#include <assert.h>

@interface SourceFocusWindow : NSWindow
@property(nonatomic) NSUInteger activationRequests;
@end
@implementation SourceFocusWindow
- (void)makeKeyAndOrderFront:(id)sender { (void)sender; self.activationRequests++; }
- (void)orderFrontRegardless { self.activationRequests++; }
@end

@interface SourceFocusInput : NSView
@property(nonatomic, strong) NSMutableString *received;
@end
@implementation SourceFocusInput
- (BOOL)acceptsFirstResponder { return YES; }
- (void)insertText:(id)text replacementRange:(NSRange)range {
    assert(range.location == NSNotFound);
    [self.received appendString:text];
}
@end

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        SourceFocusWindow *window = [[SourceFocusWindow alloc] initWithContentRect:NSMakeRect(0, 0, 640, 480)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
        window.releasedWhenClosed = NO;
        SourceFocusInput *view = [[SourceFocusInput alloc] initWithFrame:NSMakeRect(0, 0, 640, 480)];
        view.received = [NSMutableString string];
        window.contentView = view;
        sourceWindow = window;
        inputView = view;
        identity = @"source-focus";
        session = @"source-focus-session";
        windowlessMode = YES;
        inputAcknowledgements = NO;
        hostStatePath = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        writeObject(hostStatePath, @{@"sourcePid": @(getpid()), @"session": session, @"targetId": @"page"});
        NSString *text = @"abcdefghijklmnopqrstuvwxyz 中文输入 0123456789";
        for (NSUInteger i = 0; i < text.length; i++) {
            assert(processRequest(@{@"requestId": NSUUID.UUID.UUIDString, @"pid": @(getpid()),
                @"generation": @1, @"profile": identity, @"session": session, @"targetId": @"page",
                @"action": @"insert", @"text": [text substringWithRange:NSMakeRange(i, 1)]}, NO));
        }
        assert([view.received isEqualToString:text]);
        assert(window.activationRequests == 0);
        assert(window.windowNumber == -1);
        // Ordinary windows retain their own activation behavior.
        windowlessMode = NO;
        assert(processRequest(@{@"requestId": NSUUID.UUID.UUIDString, @"pid": @(getpid()),
            @"generation": @1, @"profile": identity, @"session": session, @"targetId": @"page",
            @"action": @"focus"}, NO));
        assert(window.activationRequests > 0);
        [NSFileManager.defaultManager removeItemAtPath:hostStatePath error:nil];
        [window close];
        puts("windowless input preserved text without source activation; ordinary windows retained activation");
    }
    return 0;
}
