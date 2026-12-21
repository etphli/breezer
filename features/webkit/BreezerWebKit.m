// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#import "BreezerWebKit.h"

#import <WebKit/WebKit.h>
#import <arpa/inet.h>

// Use exactly the ASCII authority we reviewed. Reject alternate IP spellings,
// userinfo, percent-encoded hosts, escaped separators and relative URLs.
static BOOL DNSName(NSString *host) {
  if (!host.length || host.length > 253 || ![host canBeConvertedToEncoding:NSASCIIStringEncoding])
    return NO;
  NSString *pattern = @"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$";
  for (NSString *part in [host componentsSeparatedByString:@"."]) {
    if (!part.length || [part rangeOfString:pattern options:NSRegularExpressionSearch].length != part.length)
      return NO;
  }
  NSString *last = [host componentsSeparatedByString:@"."].lastObject;
  return [last rangeOfString:@"^(0x[0-9a-f]*|[0-9]+)$" options:NSRegularExpressionSearch].location == NSNotFound;
}

static NSString *Site(NSURL *url) {
  if (!url || url.baseURL || url.absoluteString.length > 16384)
    return nil;
  NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
  NSString *host = parts.percentEncodedHost.lowercaseString;
  NSString *scheme = parts.scheme.lowercaseString;
  if (!host.length || parts.user || parts.password ||
      (parts.port && (parts.port.integerValue <= 0 || parts.port.integerValue > 65535)))
    return nil;

  BOOL loopback = [host isEqual:@"localhost"] || [host isEqual:@"127.0.0.1"] || [host isEqual:@"[::1]"];
  if (![scheme isEqual:@"https"] && !(loopback && [scheme isEqual:@"http"]))
    return nil;
  struct in_addr address;
  if (!loopback && !DNSName(host) && inet_pton(AF_INET, host.UTF8String, &address) != 1)
    return nil;
  return host;
}

@interface BZWebKitProfile ()
@property(nonatomic, readonly) BOOL retired;
@property(nonatomic, readonly) NSHashTable<BZWebKitTab *> *tabs;
@property(nonatomic, strong) WKWebsiteDataStore *persistentStore;
- (WKWebsiteDataStore *)storeForTab;
@end

// WebKit may still be releasing the network process after the purge.
API_AVAILABLE(macos(14.0))
static void RemoveStore(NSUUID *identifier, NSInteger attempts, void (^done)(NSError *)) {
  [WKWebsiteDataStore removeDataStoreForIdentifier:identifier completionHandler:^(NSError *error) {
    if (!error || attempts == 1) {
      done(error);
      return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      RemoveStore(identifier, attempts - 1, done);
    });
  }];
}

@implementation BZWebKitProfile
- (instancetype)initWithIdentifier:(NSUUID *)identifier {
  if ([identifier.UUIDString isEqual:@"00000000-0000-0000-0000-000000000000"])
    return nil;
  if ((self = [super init])) {
    _identifier = [identifier copy];
    _tabs = NSHashTable.weakObjectsHashTable;
  }
  return self;
}

- (WKWebsiteDataStore *)storeForTab {
  if (!_identifier)
    return WKWebsiteDataStore.nonPersistentDataStore;
  if (!_persistentStore)
    _persistentStore = [WKWebsiteDataStore dataStoreForIdentifier:_identifier];
  return _persistentStore;
}

- (NSString *)rulesKey {
  return [@"Breezer.WebKit.sites." stringByAppendingString:_identifier.UUIDString];
}

- (NSDictionary *)siteRules {
  if (!_identifier || _retired)
    return @{};
  return [NSUserDefaults.standardUserDefaults dictionaryForKey:self.rulesKey] ?: @{};
}

- (BZEngine)preferredEngineForURL:(NSURL *)url {
  NSDictionary *rules = self.siteRules;
  NSString *name = Site(url);
  while (name.length) {
    NSNumber *rule = rules[name];
    NSInteger value = [rule isKindOfClass:NSNumber.class] ? rule.integerValue : BZEngineInherit;
    if (value == BZEngineWebKit || value == BZEngineChromium)
      return value;
    NSRange dot = [name rangeOfString:@"."];
    if (dot.location == NSNotFound)
      break;
    name = [name substringFromIndex:NSMaxRange(dot)];
  }
  return BZEngineChromium;
}

- (BOOL)setEngine:(BZEngine)engine forSite:(NSURL *)url {
  NSString *name = Site(url);
  if (!name || !_identifier || _retired || engine < BZEngineInherit || engine > BZEngineWebKit)
    return NO;
  NSMutableDictionary *rules = self.siteRules.mutableCopy;
  rules[name] = engine == BZEngineInherit ? nil : @(engine);
  [NSUserDefaults.standardUserDefaults setObject:rules forKey:self.rulesKey];
  return YES;
}

- (void)removeWithCompletion:(void (^)(NSError *))completion {
  if (_tabs.anyObject) {
    completion([NSError errorWithDomain:@"Breezer.WebKit" code:1
        userInfo:@{NSLocalizedDescriptionKey : @"Close all WebKit tabs before deleting this profile."}]);
    return;
  }
  _retired = YES;
  if (!_identifier) {
    completion(nil);
    return;
  }
  [NSUserDefaults.standardUserDefaults removeObjectForKey:self.rulesKey];
  // On macOS 26 the network process can retain a session cookie after
  // removing the store. Purge the named store first, then release it before
  // asking WebKit to remove the identifier.
  NSUUID *identifier = _identifier;
  @autoreleasepool {
    WKWebsiteDataStore *store = [self storeForTab];
    [store removeDataOfTypes:WKWebsiteDataStore.allWebsiteDataTypes modifiedSince:NSDate.distantPast
           completionHandler:^{
      self.persistentStore = nil;
      dispatch_async(dispatch_get_main_queue(), ^{
        RemoveStore(identifier, 21, completion);
      });
    }];
  }
}
@end

// A dedicated store keeps compiled filters out of the default store. Delete
// the scratch directory once WebKit has mapped the compiled list.
static void CompileBlockList(NSArray<NSString *> *domains, void (^done)(WKContentRuleList *)) {
  if (!domains.count || domains.count > 1000) {
    done(nil);
    return;
  }
  NSMutableArray *rules = [NSMutableArray array];
  for (NSString *value in domains) {
    if (![value isKindOfClass:NSString.class] || !DNSName(value.lowercaseString)) {
      done(nil);
      return;
    }
    NSString *escaped = [value.lowercaseString stringByReplacingOccurrencesOfString:@"." withString:@"\\."];
    NSString *pattern = [NSString stringWithFormat:@"^https?://([^/]*@)?([a-z0-9-]+\\.)*%@\\.?[:/]", escaped];
    [rules addObject:@{@"trigger" : @{@"url-filter" : pattern}, @"action" : @{@"type" : @"block"}}];
  }
  NSData *data = [NSJSONSerialization dataWithJSONObject:rules options:0 error:nil];
  NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  NSURL *directory = [NSFileManager.defaultManager.temporaryDirectory
      URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
  if (![NSFileManager.defaultManager createDirectoryAtURL:directory withIntermediateDirectories:NO
                                             attributes:@{NSFilePosixPermissions : @0700} error:nil]) {
    done(nil);
    return;
  }
  WKContentRuleListStore *store = [WKContentRuleListStore storeWithURL:directory];
  [store compileContentRuleListForIdentifier:@"domains" encodedContentRuleList:json
                           completionHandler:^(WKContentRuleList *list, NSError *error) {
    [NSFileManager.defaultManager removeItemAtURL:directory error:nil];
    done(error ? nil : list);
  }];
}

// Never give page scripts a bridge to native actions. An isolated-world
// listener can only post an advisory playback error from the main frame.
@interface BZMediaNotice : NSObject <WKScriptMessageHandler>
@property(nonatomic, copy) void (^notify)(void);
@end

@implementation BZMediaNotice
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  if (message.frameInfo.isMainFrame)
    self.notify();
}
@end

@interface BZWebKitTab () <WKNavigationDelegate, WKUIDelegate, NSMenuDelegate>
@end

@implementation BZWebKitTab {
  BZWebKitProfile *_profile;
  BZOpenChromium _openChromium;
  WKWebView *_web;
  NSTextField *_address;
  NSTextField *_status;
  NSButton *_back;
  NSButton *_forward;
  NSButton *_reload;
  NSURL *_initialURL;
  NSURL *_committedURL;
  NSUInteger _generation;
}

+ (BOOL)canOpenURL:(NSURL *)url {
  return Site(url) != nil;
}

+ (void)confirmURL:(NSURL *)url inWindow:(NSWindow *)window engine:(NSString *)action
            detail:(NSString *)detail completion:(void (^)(BOOL))done {
  if (!window.isKeyWindow || window.attachedSheet || !Site(url)) {
    done(NO);
    return;
  }
  NSAlert *alert = [NSAlert new];
  alert.messageText = [NSString stringWithFormat:@"%@ in %@?", Site(url), action];
  alert.informativeText = detail;
  NSTextView *address = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, 400, 100)];
  address.verticallyResizable = YES;
  address.maxSize = NSMakeSize(400, CGFLOAT_MAX);
  address.textContainer.widthTracksTextView = YES;
  address.editable = NO;
  address.richText = NO;
  address.string = url.absoluteString;
  address.font = [NSFont monospacedSystemFontOfSize:12 weight:NSFontWeightRegular];
  NSScrollView *scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(0, 0, 400, 100)];
  scroll.hasVerticalScroller = YES;
  scroll.documentView = address;
  alert.accessoryView = scroll;
  [alert addButtonWithTitle:@"Cancel"];
  [alert addButtonWithTitle:[@"Open in " stringByAppendingString:action]];
  [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse result) {
    done(result == NSAlertSecondButtonReturn && window.isVisible);
  }];
}

+ (void)reviewURL:(NSURL *)url
         inWindow:(NSWindow *)window
          profile:(BZWebKitProfile *)profile
   blockedDomains:(NSArray<NSString *> *)blockedDomains
     openChromium:(BZOpenChromium)openChromium
           accept:(BOOL (^)(BZWebKitTab *))accept {
  if (!profile || profile.retired) {
    accept(nil);
    return;
  }
  NSArray *domains = [[NSArray alloc] initWithArray:blockedDomains copyItems:YES];
  NSString *mode = profile.identifier ? @"WebKit keeps its own sign-ins for this profile."
                                      : @"This temporary tab starts with empty website data.";
  NSString *detail = [mode stringByAppendingString:
      @" Only the address opens. It may include private information. Chromium extensions do not run here."];
  [self confirmURL:url inWindow:window engine:@"WebKit" detail:detail completion:^(BOOL approved) {
    if (!approved || profile.retired) {
      accept(nil);
      return;
    }
    BZWebKitTab *tab = [[self alloc] initWithProfile:profile openChromium:openChromium];
    if (accept(tab) && !profile.retired)
      [tab start:url blockedDomains:domains];
  }];
}

- (instancetype)initWithProfile:(BZWebKitProfile *)profile openChromium:(BZOpenChromium)openChromium {
  if ((self = [super initWithNibName:nil bundle:nil])) {
    _profile = profile;
    [profile.tabs addObject:self];
    _openChromium = profile.identifier ? [openChromium copy] : nil;
  }
  return self;
}

- (NSButton *)button:(NSString *)symbol title:(NSString *)title action:(SEL)action {
  NSImage *image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:title];
  NSButton *button = [NSButton buttonWithImage:image target:self action:action];
  button.bezelStyle = NSBezelStyleToolbar;
  button.toolTip = title;
  button.enabled = NO;
  return button;
}

- (void)loadView {
  self.view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 960, 700)];
  _back = [self button:@"chevron.left" title:@"Back" action:@selector(goBack:)];
  _forward = [self button:@"chevron.right" title:@"Forward" action:@selector(goForward:)];
  _reload = [self button:@"arrow.clockwise" title:@"Reload" action:@selector(reloadPage:)];
  NSTextField *mode = [NSTextField labelWithString:_profile.identifier ? @"WebKit" : @"WebKit · Temporary"];
  mode.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
  mode.textColor = NSColor.controlAccentColor;
  _address = [NSTextField labelWithString:@""];
  _address.selectable = YES;
  _address.lineBreakMode = NSLineBreakByTruncatingTail;
  [_address setContentHuggingPriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
  [_address setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
  [_address setAccessibilityLabel:@"Page address"];
  NSPopUpButton *tools = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:YES];
  tools.menu.delegate = self;
  [tools addItemWithTitle:@"Page"];
  NSStackView *bar = [NSStackView stackViewWithViews:@[mode, _back, _forward, _reload, _address, tools]];
  bar.detachesHiddenViews = NO;
  bar.translatesAutoresizingMaskIntoConstraints = NO;
  [self.view addSubview:bar];
  _status = [NSTextField wrappingLabelWithString:@"Preparing WebKit…"];
  _status.font = [NSFont systemFontOfSize:NSFont.smallSystemFontSize];
  _status.textColor = NSColor.secondaryLabelColor;
  _status.translatesAutoresizingMaskIntoConstraints = NO;
  [self.view addSubview:_status];
  [NSLayoutConstraint activateConstraints:@[
    [bar.topAnchor constraintEqualToAnchor:self.view.topAnchor constant:6],
    [bar.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor constant:12],
    [bar.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor constant:-12],
    [_status.topAnchor constraintEqualToAnchor:bar.bottomAnchor constant:3],
    [_status.leadingAnchor constraintEqualToAnchor:bar.leadingAnchor],
    [_status.trailingAnchor constraintEqualToAnchor:bar.trailingAnchor],
  ]];
}

- (void)start:(NSURL *)url blockedDomains:(NSArray<NSString *> *)domains {
  [self loadViewIfNeeded];
  if (!Site(url) || _profile.retired || _initialURL) {
    _status.stringValue = @"This address or profile is unavailable.";
    return;
  }
  _initialURL = url;
  if (!domains.count) {
    [self attachWithList:nil];
    return;
  }
  __weak BZWebKitTab *weakTab = self;
  CompileBlockList(domains, ^(WKContentRuleList *list) {
    BZWebKitTab *tab = weakTab;
    if (!tab)
      return;
    if (list)
      [tab attachWithList:list];
    else
      tab->_status.stringValue = @"Couldn’t apply site blocking. No page was loaded.";
  });
}

- (void)attachWithList:(WKContentRuleList *)list {
  if (_profile.retired)
    return;
  WKWebViewConfiguration *config = [WKWebViewConfiguration new];
  config.websiteDataStore = [_profile storeForTab];
  config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
  config.preferences.fraudulentWebsiteWarningEnabled = YES;
  config.preferences.elementFullscreenEnabled = YES;
  config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
  if (list)
    [config.userContentController addContentRuleList:list];
  BZMediaNotice *notice = [BZMediaNotice new];
  __weak BZWebKitTab *weakTab = self;
  notice.notify = ^{
    [weakTab showMediaError];
  };
  WKContentWorld *world = WKContentWorld.defaultClientWorld;
  [config.userContentController addScriptMessageHandler:notice contentWorld:world name:@"playbackError"];
  NSString *source =
      @"document.addEventListener('error', e => {"
       " if (e.isTrusted && e.target instanceof HTMLMediaElement && e.target.error)"
       "   window.webkit.messageHandlers.playbackError.postMessage(null);"
       "}, true);";
  [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:source
      injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES inContentWorld:world]];

  _web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
  _web.navigationDelegate = self;
  _web.UIDelegate = self;
  _web.allowsBackForwardNavigationGestures = YES;
  _web.allowsLinkPreview = NO;
  _web.translatesAutoresizingMaskIntoConstraints = NO;
  [self.view addSubview:_web];
  [NSLayoutConstraint activateConstraints:@[
    [_web.topAnchor constraintEqualToAnchor:_status.bottomAnchor constant:4],
    [_web.bottomAnchor constraintEqualToAnchor:self.view.bottomAnchor],
    [_web.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor],
    [_web.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor],
  ]];
  [_web addObserver:self forKeyPath:@"URL" options:0 context:NULL];
  [_web loadRequest:[NSURLRequest requestWithURL:_initialURL]];
}

- (void)dealloc {
  [_web removeObserver:self forKeyPath:@"URL"];
  _web.navigationDelegate = nil;
  _web.UIDelegate = nil;
  [_web stopLoading];
}

- (NSURL *)currentURL {
  return !_profile.retired && !_web.loading && [_committedURL isEqual:_web.URL]
      ? _committedURL : nil;
}

- (void)refresh {
  // A provisional load can change WKWebView.URL before replacing the
  // document. Only follow same-document changes in committed history.
  if (_committedURL && !_web.loading && Site(_web.URL) &&
      [_web.backForwardList.currentItem.URL isEqual:_web.URL])
    _committedURL = _web.URL;
  _address.stringValue = _committedURL.absoluteString ?: @"";
  _back.enabled = _web.canGoBack;
  _forward.enabled = _web.canGoForward;
  _reload.enabled = !_profile.retired;
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object
                        change:(NSDictionary *)change context:(void *)context {
  if (object == _web && [keyPath isEqual:@"URL"]) {
    [self refresh];
    return;
  }
  [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
}

- (void)goBack:(id)sender { [_web goBack]; }
- (void)goForward:(id)sender { [_web goForward]; }
- (void)reloadPage:(id)sender {
  if (_web.URL && Site(_web.URL))
    [_web reload];
  else
    [_web loadRequest:[NSURLRequest requestWithURL:_initialURL]];
}

- (void)menuNeedsUpdate:(NSMenu *)menu {
  [menu removeAllItems];
  [menu addItemWithTitle:@"Page" action:NULL keyEquivalent:@""];
  NSURL *url = self.currentURL;
  if (!url)
    return;
  if (_openChromium)
    [menu addItemWithTitle:@"Open in Chromium…" action:@selector(handoff:) keyEquivalent:@""].target = self;
  if (_profile.identifier) {
    NSMenuItem *parent = [menu addItemWithTitle:[@"Preferred engine for " stringByAppendingString:Site(url)]
                                       action:NULL keyEquivalent:@""];
    parent.submenu = [NSMenu new];
    NSArray *choices = @[@"Inherit", @"Chromium", @"WebKit"];
    for (NSInteger engine = BZEngineInherit; engine <= BZEngineWebKit; ++engine) {
      NSMenuItem *item = [parent.submenu addItemWithTitle:choices[engine]
                                                 action:@selector(prefer:) keyEquivalent:@""];
      item.tag = engine;
      item.target = self;
      item.representedObject = url;
      item.state = [_profile.siteRules[Site(url)] integerValue] == engine ? NSControlStateValueOn : NSControlStateValueOff;
    }
  }
  [menu addItemWithTitle:@"Pause all media" action:@selector(pause:) keyEquivalent:@""].target = self;
  [menu addItemWithTitle:@"Toggle Picture in Picture" action:@selector(picture:) keyEquivalent:@""].target = self;
  [menu addItemWithTitle:@"Print…" action:@selector(printPage:) keyEquivalent:@""].target = self;
  NSMenuItem *inspect = [menu addItemWithTitle:@"Allow Safari Web Inspector"
                                       action:@selector(inspect:) keyEquivalent:@""];
  inspect.target = self;
  inspect.state = _web.inspectable ? NSControlStateValueOn : NSControlStateValueOff;
}

- (void)prefer:(NSMenuItem *)item {
  if ([self.currentURL isEqual:item.representedObject])
    [_profile setEngine:item.tag forSite:self.currentURL];
}

- (void)handoff:(id)sender {
  NSURL *url = self.currentURL;
  if (!_openChromium || !url || self.view.isHiddenOrHasHiddenAncestor)
    return;
  NSUInteger generation = _generation;
  NSString *detail = @"Only the address opens. It may include private information. You may need to sign in again.";
  [self.class confirmURL:url inWindow:self.view.window engine:@"Chromium" detail:detail completion:^(BOOL approved) {
    if (approved && (generation != self->_generation || ![self.currentURL isEqual:url] ||
                     !self->_openChromium(url)))
      self->_status.stringValue = @"Couldn’t open this address in Chromium. Check the tab and try again.";
  }];
}

- (void)inspect:(id)sender {
  _web.inspectable = !_web.inspectable;
  _status.stringValue = _web.inspectable ? @"Select this page in Safari’s Develop menu. Inspection stays on for this tab." : @"";
}

- (void)printPage:(id)sender {
  if (self.currentURL && self.view.window.isKeyWindow)
    [[_web printOperationWithPrintInfo:NSPrintInfo.sharedPrintInfo.copy]
        runOperationModalForWindow:self.view.window delegate:nil didRunSelector:NULL contextInfo:NULL];
}

- (void)pause:(id)sender {
  [_web pauseAllMediaPlaybackWithCompletionHandler:nil];
}

- (void)picture:(id)sender {
  NSString *source =
      @"(() => {const videos = Array.from(document.querySelectorAll('video'));"
       " const current = videos.find(v => v.webkitPresentationMode === 'picture-in-picture');"
       " const video = current || videos.find(v => !v.paused && v.webkitSupportsPresentationMode?.('picture-in-picture'));"
       " if (!video) return false;"
       " video.webkitSetPresentationMode(current ? 'inline' : 'picture-in-picture'); return true;})()";
  NSUInteger generation = _generation;
  [_web evaluateJavaScript:source inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
         completionHandler:^(id result, NSError *error) {
    if (generation == self->_generation && (error || ![result boolValue]))
      self->_status.stringValue = @"Picture in Picture needs a supported video playing on this page.";
  }];
}

- (void)showMediaError {
  _status.stringValue = _openChromium
      ? @"Playback failed. To try this address in Chromium, choose Page → Open in Chromium."
      : @"Playback failed. Check the connection and the site’s playback requirements.";
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
     decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
  if (_profile.retired || !action.targetFrame || action.shouldPerformDownload ||
      !Site(action.request.URL)) {
    if (!action.targetFrame || action.targetFrame.isMainFrame)
      _status.stringValue = @"Blocked a pop-up, download or unsupported address.";
    decide(WKNavigationActionPolicyCancel);
    return;
  }
  decide(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response
     decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
  if (_profile.retired || !response.canShowMIMEType || !Site(response.response.URL)) {
    if (response.isForMainFrame)
      _status.stringValue = @"WebKit can’t display this response.";
    decide(WKNavigationResponsePolicyCancel);
    return;
  }
  decide(WKNavigationResponsePolicyAllow);
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)navigation {
  ++_generation;
  _status.stringValue = @"Loading…";
  [self refresh];
}

- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
  _committedURL = Site(webView.URL) ? webView.URL : nil;
  _status.stringValue = @"";
  [self refresh];
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  [self refresh];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation
      withError:(NSError *)error {
  if ([error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCancelled) {
    if ([_status.stringValue isEqual:@"Loading…"])
      _status.stringValue = @"";
  } else {
    _status.stringValue = @"Page couldn’t load. Check the address, site filters and connection.";
  }
  [self refresh];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  [self webView:webView didFailProvisionalNavigation:navigation withError:error];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
  _committedURL = nil;
  _status.stringValue = @"The page stopped responding. Reload to try again.";
  [self refresh];
}

- (void)webView:(WKWebView *)webView requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
    initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type
    decisionHandler:(void (^)(WKPermissionDecision))decide {
  _status.stringValue = @"Camera and microphone access are off in WebKit tabs.";
  decide(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))done {
  NSURL *url = self.currentURL;
  NSWindow *window = self.view.window;
  if (!url || !frame.isMainFrame || ![frame.request.URL isEqual:url] ||
      self.view.isHiddenOrHasHiddenAncestor ||
      !window.isKeyWindow || window.attachedSheet || parameters.allowsDirectories) {
    _status.stringValue = @"Only the active page can request individual files.";
    done(nil);
    return;
  }
  NSUInteger generation = _generation;
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.message = [@"Choose files to share with " stringByAppendingString:Site(url)];
  panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
  panel.canChooseDirectories = NO;
  panel.canChooseFiles = YES;
  [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
    BOOL valid = response == NSModalResponseOK && generation == self->_generation &&
                 [self.currentURL isEqual:url] && self.view.window == window && window.isVisible &&
                 !self.view.isHiddenOrHasHiddenAncestor;
    done(valid ? panel.URLs : nil);
  }];
}
@end
