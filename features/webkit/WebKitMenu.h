// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#import "BreezerWebKit.h"

NS_ASSUME_NONNULL_BEGIN

// Recreated from the browser’s native key window for each command. No
// renderer or extension can supply a URL or choose a profile.
API_AVAILABLE(macos(14.0))
@interface BZWebKitSource : NSObject
@property(nonatomic, copy) NSString *profilePath;
@property(nonatomic) int64_t creationTime;
@property(nonatomic, copy) NSURL *url;
@property(nonatomic, copy) BOOL (^stillCurrent)(void);
@property(nonatomic, copy) BZOpenChromium openChromium;
@end

API_AVAILABLE(macos(14.0))
FOUNDATION_EXPORT void BZInstallWebKitMenu(NSMenu *menu,
                         BZWebKitSource *_Nullable (^source)(NSWindow *window));

NS_ASSUME_NONNULL_END
