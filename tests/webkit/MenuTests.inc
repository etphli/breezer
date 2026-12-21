// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

// Only the Chromium side is substituted. Use actual AppKit menu actions,
// alert buttons, windows, WKWebView loads and normal window close events.
#import "WebKitMenu.h"
#import "WebKitLifecycle.h"

static NSButton *FindButton(NSView *view, NSString *title) {
  if ([view isKindOfClass:NSButton.class] && [((NSButton *)view).title isEqual:title])
    return (NSButton *)view;
  for (NSView *child in view.subviews) {
    NSButton *result = FindButton(child, title);
    if (result)
      return result;
  }
  return nil;
}

static void Click(NSWindow *owner, NSString *title) {
  Await(FindButton(owner.attachedSheet.contentView, title) != nil);
  [FindButton(owner.attachedSheet.contentView, title) performClick:nil];
  Await(!owner.attachedSheet);
}

static NSWindow *HostedWindow(void) {
  for (NSWindow *window in NSApp.windows) {
    if (window.visible && [window.contentViewController isKindOfClass:BZWebKitTab.class])
      return window;
  }
  return nil;
}

static void MenuTest(void) {
  NSWindow *owner = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 640, 420)
      styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable backing:NSBackingStoreBuffered defer:NO];
  owner.title = @"Breezer WebKit test";
  owner.releasedWhenClosed = NO;
  [owner center];
  [owner makeKeyAndOrderFront:nil];
  [NSApp activate];
  Await(owner.isKeyWindow);
  __block BOOL selected = YES;
  __block NSURL *returned;
  NSMenu *menu = [NSMenu new];
  NSString *path = [NSHomeDirectory() stringByAppendingPathComponent:@"Mock profile"];
  BZInstallWebKitMenu(menu, ^BZWebKitSource *(NSWindow *window) {
    if (window != owner)
      return nil;
    BZWebKitSource *source = [BZWebKitSource new];
    source.profilePath = path;
    source.creationTime = 5;
    source.url = Page(@"/menu");
    source.stillCurrent = ^BOOL { return selected; };
    source.openChromium = ^BOOL(NSURL *url) { returned = url; return YES; };
    return source;
  });
  [menu update];
  Check(menu.numberOfItems == 2 && menu.itemArray.firstObject.enabled);
  [menu performActionForItemAtIndex:0];
  Click(owner, @"Cancel");
  [owner makeKeyAndOrderFront:nil];
  [NSApp activate];
  Await(owner.isKeyWindow);
  Check(!HostedWindow());
  [menu performActionForItemAtIndex:0];
  Await(owner.attachedSheet != nil);
  BZCloseWebKitWindows(path.UTF8String);
  Await(!owner.attachedSheet);
  Check(!HostedWindow());
  [owner makeKeyAndOrderFront:nil];
  [NSApp activate];
  Await(owner.isKeyWindow);
  [menu performActionForItemAtIndex:0];
  selected = NO;
  Click(owner, @"Open in WebKit");
  [owner makeKeyAndOrderFront:nil];
  [NSApp activate];
  Await(owner.isKeyWindow);
  Check(!HostedWindow());
  selected = YES;
  @autoreleasepool {
    [menu performActionForItemAtIndex:0];
    Click(owner, @"Open in WebKit");
    Await(HostedWindow().isKeyWindow);
    NSWindow *hosted = HostedWindow();
    BZWebKitTab *tab = (BZWebKitTab *)hosted.contentViewController;
    Await([tab.currentURL isEqual:Page(@"/menu")]);
    Check(Web(tab).configuration.websiteDataStore.persistent);
    [tab handoff:nil];
    selected = NO;
    Click(hosted, @"Open in Chromium");
    Await([Status(tab) containsString:@"Couldn’t open"]);
    Check(!returned);
    selected = YES;
    [hosted makeKeyAndOrderFront:nil];
    [NSApp activate];
    Await(hosted.isKeyWindow);
    [tab handoff:nil];
    Click(hosted, @"Open in Chromium");
    Await([returned isEqual:Page(@"/menu")]);
    BZCloseWebKitWindows(path.UTF8String);
    Await(!HostedWindow());
  }
  [owner makeKeyAndOrderFront:nil];
  [NSApp activate];
  Await(owner.isKeyWindow);
  [menu performActionForItemAtIndex:1];
  Click(owner, @"Open in WebKit");
  Await(HostedWindow().isKeyWindow);
  BZWebKitTab *temporary = (BZWebKitTab *)HostedWindow().contentViewController;
  Await([temporary.currentURL isEqual:Page(@"/menu")]);
  Check(!Web(temporary).configuration.websiteDataStore.persistent);
  [owner close];
  Await(!HostedWindow());
  BZRemoveWebKitProfile(path.UTF8String);
  Await(![NSUserDefaults.standardUserDefaults.dictionaryRepresentation.allKeys
      filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"SELF BEGINSWITH 'Breezer.WebKit.'"]].count);
  puts("PASS native menu, consent and cancellation, stale source, URL return, temporary mode, lock, close and deletion");
}
