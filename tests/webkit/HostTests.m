// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#import "BreezerWebKit.h"
#import <WebKit/WebKit.h>

// Enter after the interactive sheet for unattended tests. No window activation.
@interface SubframeFixture : NSObject
@end
@implementation SubframeFixture
- (BOOL)isMainFrame { return NO; }
@end

@interface BZWebKitTab (Testing) <WKNavigationDelegate, WKUIDelegate>
- (instancetype)initWithProfile:(BZWebKitProfile *)profile openChromium:(BZOpenChromium)openChromium;
- (void)start:(NSURL *)url blockedDomains:(NSArray<NSString *> *)domains;
- (void)inspect:(id)sender;
- (void)pause:(id)sender;
- (void)picture:(id)sender;
- (void)handoff:(id)sender;
- (void)goBack:(id)sender;
- (void)goForward:(id)sender;
- (void)reloadPage:(id)sender;
- (void)menuNeedsUpdate:(NSMenu *)menu;
@end

#define Check(expr) do { if (!(expr)) { \
  fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #expr); exit(1); \
} } while (0)

static BOOL interactive = NO;
static void Wait(BOOL (^ready)(void), int line) {
  NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:10];
  while (!ready()) {
    if (limit.timeIntervalSinceNow <= 0) {
      fprintf(stderr, "Timed out at line %d\n", line);
      exit(1);
    }
    @autoreleasepool {
      NSDate *until = [NSDate dateWithTimeIntervalSinceNow:0.02];
      if (interactive) {
        NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:until
            inMode:NSDefaultRunLoopMode dequeue:YES];
        if (event)
          [NSApp sendEvent:event];
        [NSApp updateWindows];
      } else {
        [NSRunLoop.currentRunLoop runUntilDate:until];
      }
    }
  }
}
#define Await(expr) Wait(^BOOL { return (expr); }, __LINE__)

static WKWebView *Web(BZWebKitTab *tab) { return [tab valueForKey:@"web"]; }
static NSString *Status(BZWebKitTab *tab) { return [[tab valueForKey:@"status"] stringValue]; }
static NSURL *URL(NSString *text) { return [NSURL URLWithString:text]; }
static NSString *base;
static NSURL *Page(NSString *path) { return URL([base stringByAppendingString:path]); }
static NSInteger transfers;

static BZWebKitTab *Open(BZWebKitProfile *profile, NSString *path, NSArray *domains) {
  BZWebKitTab *tab = [[BZWebKitTab alloc] initWithProfile:profile openChromium:^BOOL(NSURL *url) {
    ++transfers;
    return YES;
  }];
  [tab start:Page(path) blockedDomains:domains];
  Await([tab.currentURL isEqual:Page(path)]);
  [tab.view layoutSubtreeIfNeeded];
  return tab;
}

static id JS(BZWebKitTab *tab, NSString *script) {
  __block BOOL done = NO;
  __block id value;
  [Web(tab) evaluateJavaScript:script completionHandler:^(id result, NSError *error) {
    if (error)
      NSLog(@"JavaScript error %@", error);
    Check(!error);
    value = result;
    done = YES;
  }];
  Await(done);
  return value;
}

static void Remove(BZWebKitProfile *profile) {
  __block BOOL done = NO;
  [profile removeWithCompletion:^(NSError *error) {
    if (error)
      NSLog(@"Removal failed %@", error);
    Check(!error);
    done = YES;
  }];
  Await(done);
}

static void Policies(BZWebKitProfile *a, BZWebKitProfile *b, BZWebKitProfile *temporary) {
  Check(![[BZWebKitProfile alloc] initWithIdentifier:[[NSUUID alloc]
      initWithUUIDString:@"00000000-0000-0000-0000-000000000000"]]);
  for (NSString *invalid in @[@"http://example.com/", @"file:///tmp/doc", @"javascript:alert(1)",
      @"data:text/plain,text", @"breezer://private", @"https://user:pass@site.test/",
      @"https://@site.test", @"https://bad..test", @"https://site.test:65536",
      @"https://127.1", @"https://0x7f000001", @"https://%65xample.test/",
      @"https://-bad.test", @"https://example.test./", @"https://site.test:0/"]) {
    Check(![a setEngine:BZEngineWebKit forSite:URL(invalid)]);
  }
  NSURL *root = URL(@"https://EXAMPLE.test:8443/path?q=a#b");
  NSURL *sub = URL(@"https://media.example.test/");
  NSURL *child = URL(@"https://video.media.example.test/");
  Check([a setEngine:BZEngineWebKit forSite:root]);
  Check([a preferredEngineForURL:child] == BZEngineWebKit);
  Check([a preferredEngineForURL:URL(@"https://badexample.test")] == BZEngineChromium);
  Check([a setEngine:BZEngineChromium forSite:sub]);
  Check([a preferredEngineForURL:child] == BZEngineChromium);
  Check([a preferredEngineForURL:root] == BZEngineWebKit);
  Check([a setEngine:BZEngineInherit forSite:sub]);
  Check([a preferredEngineForURL:child] == BZEngineWebKit);
  Check([b preferredEngineForURL:child] == BZEngineChromium);
  Check(![temporary setEngine:BZEngineWebKit forSite:root]);
  Check([[[BZWebKitProfile alloc] initWithIdentifier:a.identifier] preferredEngineForURL:child] == BZEngineWebKit);
  __block BOOL rejected = NO;
  NSWindow *inactive = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 800, 600)
      styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
  [BZWebKitTab reviewURL:root inWindow:inactive profile:a blockedDomains:@[] openChromium:nil
                   accept:^BOOL(BZWebKitTab *tab) {
    rejected = tab == nil;
    return NO;
  }];
  Check(rejected);
  puts("PASS URL validation, inactive handoff, engine precedence and profile rules");
}

// Replace only the interactive response. Production still owns the URL
// checks, tab creation, storage choice and callback dispatch.
static void (^answer)(BOOL);
@interface ReviewFixture : BZWebKitTab
@end
@implementation ReviewFixture
+ (void)confirmURL:(NSURL *)url inWindow:(NSWindow *)window engine:(NSString *)action
            detail:(NSString *)detail completion:(void (^)(BOOL))done {
  answer = [done copy];
}
@end

static void Consent(BZWebKitProfile *profile) {
  __block BZWebKitTab *tab;
  __block BOOL cancelled = NO;
  __block NSURL *sent;
  NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 800, 600)
      styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
  void (^review)(void) = ^{
    [ReviewFixture reviewURL:Page(@"/review?query=1#fragment") inWindow:window profile:profile
        blockedDomains:@[] openChromium:^BOOL(NSURL *url) {
          sent = url;
          return YES;
        } accept:^BOOL(BZWebKitTab *candidate) {
          cancelled = !candidate;
          tab = candidate;
          return YES;
        }];
  };
  review();
  Check(!tab && !cancelled);
  answer(NO);
  Check(cancelled && !tab);
  review();
  answer(YES);
  Await([tab.currentURL isEqual:Page(@"/review?query=1#fragment")]);
  [tab handoff:nil];
  Check(!sent);
  answer(NO);
  Check(!sent);
  [tab handoff:nil];
  JS(tab, @"history.pushState({}, '', '/other')");
  Await([tab.currentURL isEqual:Page(@"/other")]);
  answer(YES);
  Check(!sent);
  [tab handoff:nil];
  answer(YES);
  Check([sent isEqual:Page(@"/other")]);
  answer = nil;
  puts("PASS simulated consent, cancellation and stale URL refusal in native handoff");
}

static void Isolation(BZWebKitProfile *a, BZWebKitProfile *b, BZWebKitProfile *temporary) {
  BZWebKitTab *first = Open(a, @"/", @[]);
  Check([Web(first).configuration.websiteDataStore.identifier isEqual:a.identifier]);
  JS(first, @"localStorage.marker='A';document.cookie='marker=A; SameSite=Strict'");
  __block BOOL busy = NO;
  [a removeWithCompletion:^(NSError *error) { busy = error != nil; }];
  Check(busy);
  BZWebKitTab *second = Open(a, @"/", @[]);
  Check([JS(second, @"localStorage.marker") isEqual:@"A"]);
  Check([JS(second, @"document.cookie") isEqual:@"marker=A"]);
  BZWebKitTab *other = Open(b, @"/", @[]);
  Check([JS(other, @"!localStorage.marker && !document.cookie") boolValue]);
  BZWebKitTab *one = Open(temporary, @"/", @[]);
  Check(!Web(one).configuration.websiteDataStore.persistent);
  Check([JS(one, @"!localStorage.marker && !document.cookie") boolValue]);
  JS(one, @"localStorage.marker='temporary';document.cookie='marker=T'");
  BZWebKitTab *two = Open(temporary, @"/", @[]);
  Check([JS(two, @"!localStorage.marker && !document.cookie") boolValue]);
  Check([JS(first, @"localStorage.marker") isEqual:@"A"]);
  NSMenu *menu = [NSMenu new];
  [one menuNeedsUpdate:menu];
  Check(![menu itemWithTitle:@"Open in Chromium…"]);
  [one handoff:nil];
  [first menuNeedsUpdate:menu];
  Check([menu itemWithTitle:@"Open in Chromium…"]);
  [first handoff:nil];
  Check(!transfers);
  puts("PASS shared profile, distinct profiles, private isolation, disabled handoff");
}

static void Features(BZWebKitProfile *temporary) {
  BZWebKitTab *control = Open(temporary, @"/filter", @[]);
  Check([JS(control, @"!!window.externalScript") boolValue]);
  BZWebKitTab *filtered = Open(temporary, @"/filter", @[@"localhost"]);
  Check([JS(filtered, @"window.finished && !window.externalScript") boolValue]);
  BZWebKitTab *invalid = [[BZWebKitTab alloc] initWithProfile:temporary openChromium:nil];
  [invalid start:Page(@"/") blockedDomains:@[@"bad.*"]];
  Check(!Web(invalid) && [Status(invalid) containsString:@"No page"]);
  puts("PASS actual WebKit request filtering, control and invalid list");

  BZWebKitTab *tab = Open(temporary, @"/", @[]);
  Check([JS(tab, @"document.querySelector('input').value='Pat';document.querySelector('input').value") isEqual:@"Pat"]);
  Check(!Web(tab).inspectable);
  [tab inspect:nil];
  Check(Web(tab).inspectable);
  [tab inspect:nil];
  Check(!Web(tab).inspectable);
  Check([Web(tab) printOperationWithPrintInfo:NSPrintInfo.sharedPrintInfo.copy]);
  __block BOOL denied = NO;
  [tab webView:Web(tab) requestMediaCapturePermissionForOrigin:(id)[NSObject new] initiatedByFrame:(id)[SubframeFixture new]
      type:WKMediaCaptureTypeCamera decisionHandler:^(WKPermissionDecision decision) {
    denied = decision == WKPermissionDecisionDeny;
  }];
  Check(denied);
  __block BOOL cancelled = NO;
  [tab webView:Web(tab) runOpenPanelWithParameters:(id)[NSObject new] initiatedByFrame:(id)[SubframeFixture new] completionHandler:^(NSArray *files) {
    cancelled = files == nil;
  }];
  Check(cancelled);
  puts("PASS forms, inspector state, print operation, capture denial, upload refusal");

  [Web(tab) loadRequest:[NSURLRequest requestWithURL:Page(@"/next")]];
  Await([tab.currentURL isEqual:Page(@"/next")]);
  [tab goBack:nil];
  Await([tab.currentURL isEqual:Page(@"/")]);
  [tab goForward:nil];
  Await([tab.currentURL isEqual:Page(@"/next")]);
  JS(tab, @"history.pushState({}, '', '/changed')");
  Await([tab.currentURL isEqual:Page(@"/changed")]);
  JS(tab, @"location.href='custom-breezer-test://blocked'");
  Await([Status(tab) containsString:@"Blocked"]);
  Check([tab.currentURL isEqual:Page(@"/changed")]);
  [Web(tab) loadRequest:[NSURLRequest requestWithURL:Page(@"/unsupported")]];
  Await(!Web(tab).loading && [tab.currentURL isEqual:Page(@"/changed")]);
  Check([[[tab valueForKey:@"address"] stringValue] isEqual:Page(@"/changed").absoluteString]);
  Check(![Status(tab) isEqual:@"Loading…"]);
  [Web(tab) loadRequest:[NSURLRequest requestWithURL:Page(@"/redirect")]];
  Await(!Web(tab).loading && [tab.currentURL isEqual:Page(@"/changed")]);
  Check([[[tab valueForKey:@"address"] stringValue] isEqual:Page(@"/changed").absoluteString]);
  Check(!Web(tab).URL.isFileURL);
  puts("PASS navigation history, script scheme block, unsupported response and redirect");

  BZWebKitTab *audio = Open(temporary, @"/audio", @[]);
  NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 480, 200)
      styleMask:NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
  panel.contentViewController = audio;
  panel.hidesOnDeactivate = NO;
  [panel orderBack:nil];
  [audio picture:nil];
  Await([Status(audio) containsString:@"Picture"]);
  JS(audio, @"document.querySelector('audio').play().catch(e=>window.err=e.message);void 0");
  Await([JS(audio, @"document.querySelector('audio').currentTime > 0") boolValue]);
  [audio pause:nil];
  Await([JS(audio, @"document.querySelector('audio').paused") boolValue]);
  JS(audio, @"const a=document.querySelector('audio');a.src='/unsupported';a.play().catch(()=>{});void 0");
  Await([Status(audio) containsString:@"Playback failed"]);
  [panel orderOut:nil];
  Check(!transfers);
  puts("PASS unprotected audio play and pause, unavailable PiP, media failure without handoff");
}

#include "MenuTests.inc"

int main(int argc, char **argv) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp finishLaunching];
    setbuf(stdout, NULL);
    base = @(argv[1]);
    if ([@(argv[3]) isEqual:@"menu"]) {
      interactive = YES;
      MenuTest();
      return 0;
    }
    BZWebKitProfile *restart = [[BZWebKitProfile alloc] initWithIdentifier:
        [[NSUUID alloc] initWithUUIDString:@(argv[2])]];
    BOOL seeding = [@(argv[3]) isEqual:@"seed"];
    @autoreleasepool {
      BZWebKitTab *tab = Open(restart, @"/restart", @[]);
      if (seeding) {
        Check([restart setEngine:BZEngineWebKit forSite:tab.currentURL]);
        JS(tab, @"localStorage.marker='restart'");
        __block BOOL persisted = NO;
        [Web(tab).configuration.websiteDataStore
            fetchDataRecordsOfTypes:[NSSet setWithObject:WKWebsiteDataTypeLocalStorage]
            completionHandler:^(NSArray *records) { persisted = records.count > 0; }];
        Await(persisted);
      } else {
        Check([restart preferredEngineForURL:tab.currentURL] == BZEngineWebKit);
        Check([JS(tab, @"localStorage.marker") isEqual:@"restart"]);
      }
    }
    if (seeding) {
      // Simulate a normal tab close before quit. Data-record enumeration
      // includes memory and is not a disk flush barrier.
      restart = nil;
      [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:2]];
      return 0;
    }
    Remove(restart);
    puts("PASS engine preference and website storage across process restart");
    BZWebKitProfile *a = [[BZWebKitProfile alloc] initWithIdentifier:NSUUID.UUID];
    BZWebKitProfile *b = [[BZWebKitProfile alloc] initWithIdentifier:NSUUID.UUID];
    BZWebKitProfile *temporary = [[BZWebKitProfile alloc] initWithIdentifier:nil];
    Policies(a, b, temporary);
    @autoreleasepool { Consent(a); }
    @autoreleasepool { Isolation(a, b, temporary); }
    @autoreleasepool { Features(temporary); }
    Remove(a);
    Remove(b);
    BZWebKitProfile *empty = [[BZWebKitProfile alloc] initWithIdentifier:a.identifier];
    Check(empty.siteRules.count == 0);
    @autoreleasepool {
      BZWebKitTab *fresh = Open(empty, @"/", @[]);
      Check([JS(fresh, @"!localStorage.marker && !document.cookie") boolValue]);
    }
    Remove(empty);
    puts("PASS profile deletion clears rules and website data");
  }
  return 0;
}
