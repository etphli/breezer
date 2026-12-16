"""Desktop HTTP cache sizing and PDF tab ancestry for Chromium 156."""

HEADER = "net/disk_cache/cache_util.h"
CACHE = "net/disk_cache/cache_util.cc"
BLOCKFILE = "net/disk_cache/blockfile/backend_impl.cc"
PDF = "chrome/browser/resources/pdf/navigator.ts"


def replacements():
    # Simple and SQL use the path helper. Blockfile has already accounted for
    # its existing index and supplies available space directly. All three
    # bypass these calls for explicit sizes. Keep Chromium's raw sizing model
    # intact for non-backend callers and its field-trial tests.
    declaration = "// Returns the preferred max cache size given a cache path and type."
    path_function = "base::ByteSize PreferredCacheSizeForPath(const base::FilePath& path,"
    return_size = """  return PreferredCacheSize(
      disk_space ? std::make_optional(disk_space->available) : std::nullopt,
      type);"""
    block_size = "  max_size_ = PreferredCacheSize(available, GetCacheType()).InBytes();"
    return {
        HEADER: [(declaration, """// Automatic backend size after applying Breezer's HTTP disk cache limit.
NET_EXPORT_PRIVATE base::ByteSize PreferredBackendCacheSize(
    std::optional<base::ByteSize> available,
    net::CacheType type);

""" + declaration)],
        CACHE: [
            (path_function, """base::ByteSize PreferredBackendCacheSize(std::optional<base::ByteSize> available,
                                         net::CacheType type) {
  const auto preferred = PreferredCacheSize(available, type);
  return type == net::DISK_CACHE ? std::min(preferred, base::MiB(512))
                                 : preferred;
}

""" + path_function),
            (return_size, return_size.replace("PreferredCacheSize", "PreferredBackendCacheSize")),
        ],
        BLOCKFILE: [(block_size, block_size.replace("PreferredCacheSize", "PreferredBackendCacheSize"))],
        PDF: [("      chrome.tabs.create({url: url, active: active});", """      const {tabId} = this.browserApi_.getStreamInfo();
      if (tabId >= 0) {
        chrome.tabs.create({url, active, openerTabId: tabId});
      } else {
        chrome.tabs.create({url, active});
      }""")],
    }
