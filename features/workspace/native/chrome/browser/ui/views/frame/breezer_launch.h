// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#ifndef CHROME_BROWSER_UI_VIEWS_FRAME_BREEZER_LAUNCH_H_
#define CHROME_BROWSER_UI_VIEWS_FRAME_BREEZER_LAUNCH_H_

#include "base/time/time.h"

class BrowserWindowInterface;

namespace content {
class WebContents;
}  // namespace content

// The first launch on macOS. The very first window is held out of sight while
// first-run.html loads. The same page then opens over the desktop in a clear,
// click-through window, and its orb grows into the exact frame of the browser
// window, which appears underneath it. A timer shows the browser whatever
// happens to the page. Everywhere else the page plays its opening by itself.
namespace breezer_launch {

// Call just before a browser window is first shown.
void HoldFirstWindow(BrowserWindowInterface* browser);

// Starts the opening for the held window, in time with the page inside it.
// Returns when it starts, or a null time if the page should play it alone.
base::Time Begin(BrowserWindowInterface* browser);

// Reports from the opening's own page. False for any other sender.
bool ShowBrowser(const content::WebContents* sender);
bool End(const content::WebContents* sender);

}  // namespace breezer_launch

#endif  // CHROME_BROWSER_UI_VIEWS_FRAME_BREEZER_LAUNCH_H_
