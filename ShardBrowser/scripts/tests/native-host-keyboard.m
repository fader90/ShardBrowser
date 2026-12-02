#define main layerBridgeMain
#include "../native-host/probe-macos-layer-bridge.m"
#undef main
#include <assert.h>

@interface KeyboardCaptureView : ShardXNativeInputView
@property(nonatomic, strong) NSMutableArray *messages;
@end
@implementation KeyboardCaptureView
- (NSString *)send:(NSDictionary *)message {
    if (!self.messages) self.messages = [NSMutableArray array];
    [self.messages addObject:message];
    return @"keyboard-test";
}
- (void)interpretKeyEvents:(NSArray<NSEvent *> *)events {
    NSEvent *event = events.firstObject;
    if (event.keyCode == 36) [self doCommandBySelector:@selector(insertNewline:)];
    else if (event.keyCode == 48) [self doCommandBySelector:@selector(insertTab:)];
    else if (event.keyCode == 123) [self doCommandBySelector:@selector(moveLeft:)];
    else if (event.keyCode == 51) [self doCommandBySelector:@selector(deleteBackward:)];
    else if (event.keyCode == 0) [self insertText:@"a" replacementRange:NSMakeRange(NSNotFound, 0)];
    else {
        [self setMarkedText:@"中文" selectedRange:NSMakeRange(1, 1)
          replacementRange:NSMakeRange(NSNotFound, 0)];
    }
}
@end

int main(void) {
    @autoreleasepool {
        KeyboardCaptureView *view = [[KeyboardCaptureView alloc] initWithFrame:NSMakeRect(0, 0, 100, 100)];
        NSArray *codes = @[@36, @48, @123, @51, @0, @1];
        NSArray *texts = @[@"\r", @"\t", @"\uf702", @"\x7f", @"a", @"s"];
        for (NSUInteger index = 0; index < codes.count; index++) {
            NSEventModifierFlags flags = index == 0 ? NSEventModifierFlagShift : 0;
            NSEvent *down = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint
                modifierFlags:flags timestamp:0 windowNumber:0 context:nil
                characters:texts[index] charactersIgnoringModifiers:texts[index] isARepeat:YES
                keyCode:[codes[index] unsignedShortValue]];
            [view.messages removeAllObjects];
            [view keyDown:down];
            assert(view.messages.count == 1);
            NSDictionary *message = view.messages.firstObject;
            assert([message[@"action"] isEqual:@"key"]);
            assert([message[@"keyCode"] isEqual:codes[index]]);
            assert([message[@"modifiers"] unsignedIntegerValue] == flags);
            assert([message[@"repeat"] boolValue]);
            assert(![message[@"up"] boolValue]);
            assert([message[@"operations"] count] == 1);
            if (index == 0) assert([message[@"operations"][0][@"selector"] isEqual:@"insertNewline:"]);
            if (index == 4) assert([message[@"operations"][0][@"text"] isEqual:@"a"]);
            if (index == 5) {
                assert([message[@"operations"][0][@"action"] isEqual:@"marked"]);
                assert(([message[@"operations"][0][@"selection"] isEqual:@[@1, @1]]));
            }
            NSEvent *up = [NSEvent keyEventWithType:NSEventTypeKeyUp location:NSZeroPoint
                modifierFlags:flags timestamp:0 windowNumber:0 context:nil
                characters:texts[index] charactersIgnoringModifiers:texts[index] isARepeat:NO
                keyCode:[codes[index] unsignedShortValue]];
            [view keyUp:up];
            assert(view.messages.count == 2);
            assert([view.messages.lastObject[@"up"] boolValue]);
        }
        NSEvent *shift = [NSEvent keyEventWithType:NSEventTypeFlagsChanged location:NSZeroPoint
            modifierFlags:NSEventModifierFlagShift timestamp:0 windowNumber:0 context:nil
            characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:56];
        [view flagsChanged:shift];
        assert([view.messages.lastObject[@"flagsChanged"] boolValue]);
        assert([view.messages.lastObject[@"keyCode"] unsignedIntegerValue] == 56);
        NSMutableString *mutableText = [NSMutableString stringWithString:@"中文a"];
        [view insertText:mutableText replacementRange:NSMakeRange(NSNotFound, 0)];
        [mutableText setString:@""];
        assert([view.messages.lastObject[@"text"] isEqual:@"中文a"]);
        NSMutableAttributedString *marked = [[NSMutableAttributedString alloc] initWithString:@"候选"];
        [view setMarkedText:marked selectedRange:NSMakeRange(2, 0)
          replacementRange:NSMakeRange(NSNotFound, 0)];
        NSDictionary *composition = view.messages.lastObject;
        [marked setAttributedString:[[NSAttributedString alloc] initWithString:@""]];
        assert([composition[@"text"] isEqual:@"候选"]);
        NSPasteboard *clipboard = NSPasteboard.generalPasteboard;
        NSMutableArray *saved = [NSMutableArray array];
        for (NSPasteboardItem *item in clipboard.pasteboardItems) {
            NSPasteboardItem *copy = [NSPasteboardItem new];
            for (NSString *type in item.types) {
                NSData *data = [item dataForType:type];
                if (data) [copy setData:data forType:type];
            }
            [saved addObject:copy];
        }
        [clipboard clearContents];
        [clipboard setString:@"菜单粘贴" forType:NSPasteboardTypeString];
        [view.messages removeAllObjects];
        [view paste:nil];
        assert(view.messages.count == 2);
        assert([view.messages[0][@"action"] isEqual:@"key"]);
        assert([view.messages[0][@"operations"][0][@"clipboardText"] isEqual:@"菜单粘贴"]);
        assert([view.messages[1][@"up"] boolValue]);
        [clipboard clearContents];
        if (saved.count) [clipboard writeObjects:saved];
        puts("native keydown/keyup, Enter, Tab, arrows, delete, text and IME operation bundling passed");
    }
    return 0;
}
