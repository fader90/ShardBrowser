#define LAYER_BRIDGE_EMBEDDED
#include "../native-host/probe-macos-layer-bridge.m"
#include <assert.h>

static NSDictionary *reply;
static void completed(void *context, const char *payload) {
    (void)context;
    reply = [NSJSONSerialization JSONObjectWithData:
        [[NSString stringWithUTF8String:payload] dataUsingEncoding:NSUTF8StringEncoding]
        options:0 error:nil];
}

static void pumpUntil(BOOL (^condition)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3];
    while (!condition() && deadline.timeIntervalSinceNow > 0) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
    assert(condition());
}

static NSTextField *findField(NSView *view, NSString *value) {
    if ([view isKindOfClass:NSTextField.class]
        && [((NSTextField *)view).stringValue isEqual:value]) return (NSTextField *)view;
    for (NSView *child in view.subviews) {
        NSTextField *field = findField(child, value);
        if (field) return field;
    }
    return nil;
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 640, 480)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
        window.releasedWhenClosed = NO;
        [window makeKeyAndOrderFront:nil];
        for (NSString *type in @[@"alert", @"confirm", @"prompt"]) {
            for (NSNumber *accept in @[@YES, @NO]) {
                reply = nil;
                NSDictionary *request = @{@"type": type, @"title": @"Native dialog regression",
                    @"message": @"Controlled test message", @"defaultPrompt": @"initial"};
                NSData *data = [NSJSONSerialization dataWithJSONObject:request options:0 error:nil];
                NSString *payload = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
                shardx_native_host_dialog((__bridge void *)window.contentView, payload.UTF8String,
                    NULL, completed);
                pumpUntil(^BOOL { return window.attachedSheet != nil; });
                NSWindow *sheet = window.attachedSheet;
                assert(findField(sheet.contentView, @"Controlled test message") != nil);
                if ([type isEqual:@"prompt"]) {
                    NSTextField *field = findField(sheet.contentView, @"initial");
                    assert(field != nil);
                    assert([field.stringValue isEqual:@"initial"]);
                    field.stringValue = @"native-prompt-verified";
                }
                [window endSheet:sheet returnCode:accept.boolValue
                    ? NSAlertFirstButtonReturn : NSAlertSecondButtonReturn];
                pumpUntil(^BOOL { return reply != nil; });
                assert(CFGetTypeID((__bridge CFTypeRef)reply[@"accept"]) == CFBooleanGetTypeID());
                assert([reply[@"accept"] boolValue] == accept.boolValue);
                assert([reply[@"promptText"] isEqual:[type isEqual:@"prompt"]
                    ? @"native-prompt-verified" : @""]);
                pumpUntil(^BOOL { return window.attachedSheet == nil; });
            }
        }
        [window close];
        puts("native alert confirm prompt sheets and responses passed");
    }
    return 0;
}
