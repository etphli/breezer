// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#import "WebKitMenu.h"
#import "WebKitLifecycle.h"

@implementation BZWebKitSource
@end

// The path distinguishes copied profiles and alternate user-data roots.
// Chromium persists profile creation time, so reusing a directory after
// deletion cannot silently reconnect a new profile to the old website data.
static NSString *OwnerKey(NSString *path) {
  return [@"Breezer.WebKit.owner." stringByAppendingString:path];
}

static NSString *const kRemovalPrefix = @"Breezer.WebKit.removing.";

API_AVAILABLE(macos(14.0))
static NSMapTable<NSUUID *, BZWebKitProfile *> *Profiles(void) {
  static NSMapTable *profiles;
  if (!profiles)
    profiles = [NSMapTable strongToWeakObjectsMapTable];
  return profiles;
}

API_AVAILABLE(macos(14.0))
static BZWebKitProfile *Profile(NSUUID *identifier) {
  BZWebKitProfile *profile = [Profiles() objectForKey:identifier];
  if (!profile) {
    profile = [[BZWebKitProfile alloc] initWithIdentifier:identifier];
    if (profile)
      [Profiles() setObject:profile forKey:identifier];
  }
  return profile;
}

API_AVAILABLE(macos(14.0))
@interface BZWebKitWindow : NSWindow
@property(nonatomic, copy) NSString *ownerPath;

@end

API_AVAILABLE(macos(14.0))
static NSMutableSet<BZWebKitWindow *> *Windows(void) {
  static NSMutableSet *windows;
  if (!windows)
    windows = [NSMutableSet set];
  return windows;
}

@implementation BZWebKitWindow
- (void)sourceClosed:(NSNotification *)notification {
  [self close];
}

- (void)close {
  [NSNotificationCenter.defaultCenter removeObserver:self];
  if (self.attachedSheet)
    [self endSheet:self.attachedSheet returnCode:NSModalResponseCancel];
  self.contentViewController = nil;
  [super close];
  [Windows() removeObject:self];
}
@end

API_AVAILABLE(macos(14.0))
static NSMapTable<BZWebKitSource *, NSWindow *> *PendingReviews(void) {
  static NSMapTable *reviews;
  if (!reviews)
    reviews = [NSMapTable strongToStrongObjectsMapTable];
  return reviews;
}

void BZCloseWebKitWindows(const char *profile_path) {
  if (@available(macOS 14.0, *)) {
    NSString *path = @(profile_path);
    for (BZWebKitSource *source in PendingReviews().keyEnumerator.allObjects) {
      if ([source.profilePath isEqual:path]) {
        NSWindow *sheet = [PendingReviews() objectForKey:source];
        [PendingReviews() removeObjectForKey:source];
        [sheet.sheetParent endSheet:sheet returnCode:NSModalResponseCancel];
      }
    }
    for (BZWebKitWindow *window in Windows().copy) {
      if ([window.ownerPath isEqual:path])
        [window close];
    }
  }
}

API_AVAILABLE(macos(14.0))
static void Purge(NSUUID *identifier) {
  // The process can exit during asynchronous deletion. Retry outstanding
  // identifiers on the next launch, without ever reopening them in a tab.
  NSString *key = [kRemovalPrefix stringByAppendingString:identifier.UUIDString];
  [NSUserDefaults.standardUserDefaults setBool:YES forKey:key];
  dispatch_async(dispatch_get_main_queue(), ^{
    [Profile(identifier) removeWithCompletion:^(NSError *error) {
      if (!error)
        [NSUserDefaults.standardUserDefaults removeObjectForKey:key];
      else
        NSLog(@"Breezer will retry removing WebKit data at next startup.");
    }];
  });
}

void BZRemoveWebKitProfile(const char *profile_path) {
  if (@available(macOS 14.0, *)) {
    BZCloseWebKitWindows(profile_path);
    NSString *key = OwnerKey(@(profile_path));
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    NSString *uuid = [defaults dictionaryForKey:key][@"uuid"];
    NSUUID *identifier = uuid ? [[NSUUID alloc] initWithUUIDString:uuid] : nil;
    if (identifier)
      Purge(identifier);
    [defaults removeObjectForKey:key];
  }
}

API_AVAILABLE(macos(14.0))
static BZWebKitProfile *NamedProfile(BZWebKitSource *source, BOOL create) {
  NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
  NSString *key = OwnerKey(source.profilePath);
  NSDictionary *record = [defaults dictionaryForKey:key];
  NSUUID *identifier;
  if ([record[@"created"] isEqual:@(source.creationTime)] && record[@"uuid"])
    identifier = [[NSUUID alloc] initWithUUIDString:record[@"uuid"]];
  if (!identifier && create) {
    if (record)
      BZRemoveWebKitProfile(source.profilePath.UTF8String);
    identifier = NSUUID.UUID;
    [defaults setObject:@{@"uuid":identifier.UUIDString, @"created":@(source.creationTime)} forKey:key];
  }
  return identifier ? Profile(identifier) : nil;
}

API_AVAILABLE(macos(14.0))
@interface BZWebKitMenu : NSObject <NSMenuItemValidation>
@property(nonatomic, copy) BZWebKitSource *(^source)(NSWindow *);
@end

@implementation BZWebKitMenu
- (BOOL)validateMenuItem:(NSMenuItem *)item {
  BZWebKitSource *source = NSApp.keyWindow ? self.source(NSApp.keyWindow) : nil;
  if (item.action == @selector(open:)) {
    BOOL preferred = source && [NamedProfile(source, NO) preferredEngineForURL:source.url] == BZEngineWebKit;
    item.title = preferred ? @"Open in WebKit (Preferred)…" : @"Open in WebKit…";
  }
  return source && [BZWebKitTab canOpenURL:source.url];
}

- (void)open:(id)sender {
  [self reviewTemporary:NO];
}

- (void)openTemporary:(id)sender {
  [self reviewTemporary:YES];
}

- (void)reviewTemporary:(BOOL)temporary {
  NSWindow *owner = NSApp.keyWindow;
  BZWebKitSource *source = owner ? self.source(owner) : nil;
  if (!source || owner.attachedSheet || ![BZWebKitTab canOpenURL:source.url])
    return;
  BZWebKitProfile *profile = temporary ? [[BZWebKitProfile alloc] initWithIdentifier:nil]
                                      : NamedProfile(source, YES);
  [BZWebKitTab reviewURL:source.url inWindow:owner profile:profile blockedDomains:@[]
      openChromium:^BOOL(NSURL *url) {
    return source.stillCurrent() && source.openChromium(url);
  } accept:^BOOL(BZWebKitTab *tab) {
    BOOL pending = [PendingReviews() objectForKey:source] != nil;
    [PendingReviews() removeObjectForKey:source];
    if (!pending || !tab || !owner.isMainWindow || !source.stillCurrent())
      return NO;
    BZWebKitWindow *window = [[BZWebKitWindow alloc] initWithContentRect:NSMakeRect(0, 0, 960, 700)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                  NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    window.restorable = NO;
    window.tabbingMode = NSWindowTabbingModeDisallowed;
    window.title = temporary ? @"Breezer — Temporary WebKit" : @"Breezer — WebKit";
    window.contentMinSize = NSMakeSize(440, 260);
    window.ownerPath = source.profilePath;
    [Windows() addObject:window];
    window.contentViewController = tab;
    [NSNotificationCenter.defaultCenter addObserver:window selector:@selector(sourceClosed:)
        name:NSWindowWillCloseNotification object:owner];
    [window center];
    [window makeKeyAndOrderFront:nil];
    return YES;
  }];
  if (owner.attachedSheet)
    [PendingReviews() setObject:owner.attachedSheet forKey:source];
}
@end

void BZInstallWebKitMenu(NSMenu *menu, BZWebKitSource *(^source)(NSWindow *)) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    for (NSString *key in NSUserDefaults.standardUserDefaults.dictionaryRepresentation) {
      if ([key hasPrefix:kRemovalPrefix]) {
        NSUUID *identifier = [[NSUUID alloc] initWithUUIDString:[key substringFromIndex:kRemovalPrefix.length]];
        if (identifier)
          Purge(identifier);
      }
    }
  });
  BZWebKitMenu *target = [BZWebKitMenu new];
  target.source = source;
  for (NSString *title in @[@"Open in WebKit…", @"Open in Temporary WebKit…"]) {
    NSMenuItem *item = [menu addItemWithTitle:title
        action:[title containsString:@"Temporary"] ? @selector(openTemporary:) : @selector(open:)
        keyEquivalent:@""];
    item.representedObject = target;  // NSMenuItem.target is weak.
    item.target = target;
  }
}
