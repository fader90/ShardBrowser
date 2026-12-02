#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

@interface WorkspaceTestHost : NSObject <NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WKWebView *webview;
@property(nonatomic, copy) NSString *page;
@end

@implementation WorkspaceTestHost
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    (void)notification;
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    [configuration.userContentController addScriptMessageHandler:self name:@"workspaceTest"];
    configuration.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    self.webview = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1280, 800)
                                    configuration:configuration];
    self.webview.navigationDelegate = self;
    self.window = [[NSWindow alloc] initWithContentRect:self.webview.frame
                                            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskResizable
                                              backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"Workspace WebKit regression";
    self.window.contentView = self.webview;
    [self.window makeKeyAndOrderFront:nil];
    [self.window makeFirstResponder:self.webview];
    [NSApp activateIgnoringOtherApps:YES];
    NSURL *url = [NSURL fileURLWithPath:self.page];
    [self.webview loadFileURL:url allowingReadAccessToURL:[url URLByDeletingLastPathComponent]];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        fprintf(stderr, "WebKit workspace test timed out\n");
        exit(1);
    });
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller;
    NSDictionary *body = message.body;
    if ([body[@"type"] isEqual:@"resize"]) {
        [self.window setContentSize:NSMakeSize([body[@"width"] doubleValue], [body[@"height"] doubleValue])];
        return;
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
    puts([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String);
    fflush(stdout);
    exit([body[@"status"] isEqual:@"passed"] ? 0 : 1);
}
- (void)webView:(WKWebView *)webview didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    (void)webview;
    (void)navigation;
    fprintf(stderr, "WebKit navigation failed: %s\n", error.description.UTF8String);
    exit(1);
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) {
            fprintf(stderr, "Usage: workspace-webkit-host PAGE.html\n");
            return 1;
        }
        NSApplication *application = NSApplication.sharedApplication;
        [application setActivationPolicy:NSApplicationActivationPolicyAccessory];
        WorkspaceTestHost *delegate = [WorkspaceTestHost new];
        delegate.page = [NSString stringWithUTF8String:argv[1]];
        application.delegate = delegate;
        [application run];
    }
    return 0;
}
