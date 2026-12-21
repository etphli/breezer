// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#ifndef CHROME_BROWSER_UI_BREEZER_WEBKIT_WEBKITLIFECYCLE_H_
#define CHROME_BROWSER_UI_BREEZER_WEBKIT_WEBKITLIFECYCLE_H_

#ifdef __cplusplus
extern "C" {
#endif

// Main thread only. Closing for a lock preserves the named store.
void BZCloseWebKitWindows(const char* profile_path);
void BZRemoveWebKitProfile(const char* profile_path);

#ifdef __cplusplus
}
#endif

#endif  // CHROME_BROWSER_UI_BREEZER_WEBKIT_WEBKITLIFECYCLE_H_
