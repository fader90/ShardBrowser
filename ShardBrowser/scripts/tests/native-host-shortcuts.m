#define main layerBridgeMain
#include "../native-host/probe-macos-layer-bridge.m"
#undef main
#include <assert.h>

@interface SelectionView : NSView
@property(nonatomic, copy) NSString *inserted;
@property(nonatomic) BOOL deleted;
@end
@implementation SelectionView
- (void)insertText:(id)text replacementRange:(NSRange)range {
    assert(range.location == NSNotFound);
    self.inserted = text;
}
- (BOOL)writeSelectionToPasteboard:(NSPasteboard *)board types:(NSArray *)types {
    assert([types containsObject:NSPasteboardTypeString]);
    [board clearContents];
    return [board setString:@"原生选区" forType:NSPasteboardTypeString];
}
- (void)doCommandBySelector:(SEL)selector {
    assert(selector == @selector(deleteBackward:));
    self.deleted = YES;
}
@end

@interface ShortcutCaptureView : ShardXNativeInputView
@property(nonatomic, copy) NSDictionary *captured;
@end
@implementation ShortcutCaptureView
- (NSString *)send:(NSDictionary *)message {
    self.captured = message;
    return @"unit-test-request";
}
@end

int main(void) {
    @autoreleasepool {
        NSPasteboard *clipboard = NSPasteboard.generalPasteboard;
        NSArray *original = clipboard.pasteboardItems;
        NSMutableArray *saved = [NSMutableArray array];
        for (NSPasteboardItem *item in original) {
            NSPasteboardItem *copy = [NSPasteboardItem new];
            for (NSString *type in item.types) {
                NSData *data = [item dataForType:type];
                if (data) [copy setData:data forType:type];
            }
            [saved addObject:copy];
        }
        [clipboard clearContents];
        [clipboard setString:@"host paste snapshot" forType:NSPasteboardTypeString];
        ShortcutCaptureView *view = [[ShortcutCaptureView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)];
        NSDictionary *commands = @{@"a": @"selectAll:", @"c": @"copy:", @"x": @"cut:",
            @"v": @"paste:", @"z": @"undo:", @"y": @"redo:"};
        for (NSString *key in commands) {
            NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
                modifierFlags:NSEventModifierFlagCommand timestamp:0 windowNumber:0 context:nil
                characters:key charactersIgnoringModifiers:key isARepeat:NO keyCode:0];
            [view keyDown:event];
            if ([key isEqual:@"v"]) {
                assert([view.captured[@"action"] isEqual:@"key"]);
                assert([view.captured[@"operations"] count] == 1);
                NSDictionary *operation = view.captured[@"operations"][0];
                assert([operation[@"selector"] isEqual:@"paste:"]);
                assert([operation[@"clipboardText"] isEqual:@"host paste snapshot"]);
            } else {
                assert([view.captured[@"action"] isEqual:@"command"]);
                assert([view.captured[@"selector"] isEqual:commands[key]]);
            }
        }
        for (NSNumber *modifiers in @[@(NSEventModifierFlagControl),
            @(NSEventModifierFlagCommand | NSEventModifierFlagOption),
            @(NSEventModifierFlagCommand | NSEventModifierFlagShift)]) {
            NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
                modifierFlags:modifiers.unsignedIntegerValue timestamp:0 windowNumber:0 context:nil
                characters:@"a" charactersIgnoringModifiers:@"a" isARepeat:NO keyCode:0];
            [view keyDown:event];
            assert([view.captured[@"action"] isEqual:@"key"]);
        }
        NSEvent *redo = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
            modifierFlags:NSEventModifierFlagCommand | NSEventModifierFlagShift
            timestamp:0 windowNumber:0 context:nil characters:@"Z" charactersIgnoringModifiers:@"Z"
            isARepeat:NO keyCode:0];
        [view keyDown:redo];
        assert([view.captured[@"selector"] isEqual:@"redo:"]);
        SelectionView *selection = [SelectionView new];
        assert(nativeClipboardCommand(selection, @"paste:", @"中文\npaste"));
        assert([selection.inserted isEqual:@"中文\npaste"]);
        assert(!nativeClipboardCommand(selection, @"paste:", nil));
        assert(!nativeClipboardCommand(selection, @"paste:", [@"x" stringByPaddingToLength:4097 withString:@"x" startingAtIndex:0]));
        assert(nativeClipboardCommand(selection, @"copy:", nil));
        assert([[clipboard stringForType:NSPasteboardTypeString] isEqual:@"原生选区"]);
        assert(!selection.deleted);
        NSDictionary *earlyPaste = @{@"clipboardCapturedAt": @(lastCopiedAt - 1),
            @"clipboardChangeCount": @(lastCopySnapshotCount)};
        assert([nativePasteText(selection, earlyPaste) isEqual:@"原生选区"]);
        assert([nativePasteText(selection, @{@"clipboardCapturedAt": @(lastCopiedAt - 1),
            @"clipboardChangeCount": @(lastCopySnapshotCount + 1), @"clipboardText": @"external"})
            isEqual:@"external"]);
        assert([nativePasteText(selection, @{@"clipboardCapturedAt": @(lastCopiedAt + 1),
            @"clipboardChangeCount": @(lastCopySnapshotCount), @"clipboardText": @"later"})
            isEqual:@"later"]);
        assert(nativePasteText([NSView new], earlyPaste) == nil);
        assert(nativeClipboardCommand(selection, @"paste:", nativePasteText(selection, earlyPaste)));
        assert([selection.inserted isEqual:@"原生选区"]);
        assert(nativeClipboardCommand(selection, @"cut:", nil));
        assert(selection.deleted);
        assert(!nativeClipboardCommand(selection, @"selectAll:", nil));
        [clipboard clearContents];
        if (saved.count) [clipboard writeObjects:saved];
        puts("native edit shortcut routing passed");
    }
    return 0;
}
