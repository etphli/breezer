// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#ifndef CONTENT_PUBLIC_BROWSER_BREEZER_CONTAINER_H_
#define CONTENT_PUBLIC_BROWSER_BREEZER_CONTAINER_H_

#include <string>
#include <string_view>

#include "base/uuid.h"
#include "content/public/browser/security_principal.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/storage_partition_config.h"
#include "url/gurl.h"

namespace breezer_container {

inline constexpr char kDomain[] = "breezercontainers";
inline constexpr char kSessionKey[] = "breezer.container.v1";

inline bool ValidId(const std::string& id) {
  return base::Uuid::ParseLowercase(id).is_valid() && id[14] == '4' &&
         std::string_view("89ab").find(id[19]) != std::string_view::npos;
}

inline const content::StoragePartitionConfig& Config(content::SiteInstance* site) {
  return site->GetSecurityPrincipal().GetStoragePartitionConfig();
}

inline std::string Id(content::SiteInstance* site) {
  const auto& config = Config(site);
  return config.partition_domain() == kDomain ? config.partition_name() : "";
}

// Called before WebContents creation. Never turn an invalid restore record
// into a navigation in the ordinary cookie jar. Give it a fresh identity.
inline scoped_refptr<content::SiteInstance> Create(
    content::BrowserContext* context,
    const std::string& id) {
  auto config = content::StoragePartitionConfig::Create(
      context, kDomain,
      ValidId(id) ? id : base::Uuid::GenerateRandomV4().AsLowercaseString(),
      /*in_memory=*/false);
  return content::SiteInstance::CreateForFixedStoragePartition(
      context, GURL("about:blank"), config);
}

}  // namespace breezer_container

#endif  // CONTENT_PUBLIC_BROWSER_BREEZER_CONTAINER_H_
