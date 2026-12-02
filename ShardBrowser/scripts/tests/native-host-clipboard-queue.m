#define LAYER_BRIDGE_OBSERVER
#include "../native-host/probe-macos-layer-bridge.m"
#include <assert.h>

@interface ClipboardQueueView : NSView
@property(nonatomic) BOOL selectionReady;
@property(nonatomic) BOOL deleted;
@property(nonatomic) NSUInteger failedSelections;
@property(nonatomic, copy) NSString *inserted;
@end
@implementation ClipboardQueueView
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)writeSelectionToPasteboard:(NSPasteboard *)board types:(NSArray *)types {
    (void)types;
    if (!self.selectionReady) { self.failedSelections++; return NO; }
    [board clearContents];
    return [board setString:@"queued selection" forType:NSPasteboardTypeString];
}
- (void)doCommandBySelector:(SEL)selector {
    assert(selector == @selector(deleteBackward:));
    self.deleted = YES;
}
- (void)insertText:(id)text replacementRange:(NSRange)range {
    assert(range.location == NSNotFound);
    self.inserted = text;
}
@end

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        NSMutableArray *saved = [NSMutableArray array];
        for (NSPasteboardItem *item in board.pasteboardItems) {
            NSPasteboardItem *copy = [NSPasteboardItem new];
            for (NSString *type in item.types) {
                NSData *data = [item dataForType:type];
                if (data) [copy setData:data forType:type];
            }
            [saved addObject:copy];
        }
        [board clearContents];
        [board setString:@"old board" forType:NSPasteboardTypeString];
        NSInteger capturedCount = board.changeCount;
        double capturedAt = NSProcessInfo.processInfo.systemUptime * 1000;
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 320, 240)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
        window.releasedWhenClosed = NO;
        ClipboardQueueView *view = [[ClipboardQueueView alloc] initWithFrame:NSMakeRect(0, 0, 320, 240)];
        window.contentView = view;
        sourceWindow = window;
        inputView = view;
        identity = @"clipboard";
        session = @"queue-session";
        hostStatePath = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        writeObject(hostStatePath, @{@"sourcePid": @(getpid()), @"session": session, @"targetId": @"page"});
        inputAcknowledgements = NO;
        for (NSString *command in @[@"copy:", @"cut:", @"paste:"]) {
            enqueueInputRequest(@{@"requestId": NSUUID.UUID.UUIDString, @"pid": @(getpid()),
                @"generation": @1, @"profile": identity, @"session": session, @"targetId": @"page",
                @"action": @"command", @"selector": command, @"clipboardText": @"old board",
                @"clipboardChangeCount": @(capturedCount), @"clipboardCapturedAt": @(capturedAt)});
        }
        assert(pendingInputRequests.count == 3 && !view.deleted && !view.inserted);
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            view.selectionReady = YES;
        });
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:1];
        while (pendingInputRequests.count && deadline.timeIntervalSinceNow > 0)
            [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
        assert(!pendingInputRequests.count && view.failedSelections > 0);
        assert(view.deleted && [view.inserted isEqual:@"queued selection"]);
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"queued selection"]);
        [board clearContents];
        if (saved.count) [board writeObjects:saved];
        [NSFileManager.defaultManager removeItemAtPath:hostStatePath error:nil];
        [window close];
        puts("native clipboard queue waited for renderer selection and preserved rapid copy-cut-paste order");
    }
    return 0;
}
