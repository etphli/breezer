// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

typedef NS_ENUM(NSInteger, BZEngine) {
  BZEngineInherit,
  BZEngineChromium,
  BZEngineWebKit,
};

// Main thread only. Allocate one profile per regular browser profile with a
// stable random UUID. A nil UUID makes a temporary profile, with a fresh
// nonpersistent website data store per tab.
API_AVAILABLE(macos(14.0))
@interface BZWebKitProfile : NSObject
- (instancetype)init NS_UNAVAILABLE;
- (nullable instancetype)initWithIdentifier:(nullable NSUUID *)identifier;
@property(nonatomic, readonly, nullable) NSUUID *identifier;

// Recommendations for an explicit open action. Never redirect requests.
- (BZEngine)preferredEngineForURL:(NSURL *)url;
- (BOOL)setEngine:(BZEngine)engine forSite:(NSURL *)url;
@property(nonatomic, readonly) NSDictionary<NSString *, NSNumber *> *siteRules;

// Refuses deletion with live tabs. Release all tabs first, retry on error,
// and only then discard the profile-to-UUID mapping.
- (void)removeWithCompletion:(void (^)(NSError *_Nullable error))completion;
@end

// The owner must revalidate the source profile, tab and policy before
// accepting either direction of handoff. Return NO if no tab could open.
typedef BOOL (^BZOpenChromium)(NSURL *url);

API_AVAILABLE(macos(14.0))
@interface BZWebKitTab : NSViewController
- (instancetype)init NS_UNAVAILABLE;
- (instancetype)initWithNibName:(nullable NSNibName)name
                         bundle:(nullable NSBundle *)bundle NS_UNAVAILABLE;
- (instancetype)initWithCoder:(NSCoder *)coder NS_UNAVAILABLE;

+ (BOOL)canOpenURL:(NSURL *)url;

// Call only from a native user gesture. Review the full URL in an AppKit
// sheet before creating the view. A nil result means cancel or unavailable.
// Return YES from accept to attach and start the tab. No requests on refusal.
// blockedDomains is a reviewed, tab-wide list of DNS names (including children).
+ (void)reviewURL:(NSURL *)url
         inWindow:(NSWindow *)window
          profile:(BZWebKitProfile *)profile
   blockedDomains:(NSArray<NSString *> *)blockedDomains
     openChromium:(nullable BZOpenChromium)openChromium
           accept:(BOOL (^)(BZWebKitTab *_Nullable tab))accept;

@property(nonatomic, readonly, nullable) NSURL *currentURL;
@end

NS_ASSUME_NONNULL_END
