// Copyright 2026 The Breezer Authors
// This file is governed by the same license as the Breezer project.

#include "chrome/browser/extensions/api/breezer_private/breezer_private_api.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/base64.h"
#include "base/containers/flat_map.h"
#include "base/functional/bind.h"
#include "base/memory/scoped_refptr.h"
#include "base/notreached.h"
#include "base/strings/stringprintf.h"
#include "base/strings/utf_string_conversions.h"
#include "base/time/time.h"
#include "base/values.h"
#include "chrome/browser/extensions/extension_tab_util.h"
#include "chrome/browser/profiles/profile.h"
#include "content/public/browser/media_session.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "mojo/public/cpp/bindings/receiver.h"
#include "services/media_session/public/cpp/media_image_manager.h"
#include "services/media_session/public/cpp/media_metadata.h"
#include "services/media_session/public/cpp/media_position.h"
#include "services/media_session/public/mojom/media_session.mojom.h"
#include "third_party/skia/include/core/SkBitmap.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/gfx/codec/png_codec.h"

namespace extensions {
namespace {

constexpr char kWorkspacePath[] = "/workspace.html";
constexpr int kArtworkSize = 160;
using MediaAction = media_session::mojom::MediaSessionAction;

content::WebContents* FindMediaTab(Profile* profile,
                                   int tab_id,
                                   const std::string& expected_url) {
  if (!profile->IsRegularProfile()) {
    return nullptr;
  }
  WindowController* window = nullptr;
  content::WebContents* contents = nullptr;
  if (!ExtensionTabUtil::GetTabById(tab_id, profile, /*include_incognito=*/false,
                                   &window, &contents, nullptr) ||
      !window || !contents || contents->GetBrowserContext() != profile ||
      contents->GetLastCommittedURL().spec() != expected_url) {
    return nullptr;
  }
  return contents;
}

struct NamedMediaAction {
  std::string_view name;
  MediaAction action;
};

constexpr NamedMediaAction kMediaActions[] = {
    {"previousTrack", MediaAction::kPreviousTrack},
    {"seekBackward", MediaAction::kSeekBackward},
    {"pause", MediaAction::kPause},
    {"seekForward", MediaAction::kSeekForward},
    {"nextTrack", MediaAction::kNextTrack},
};

std::vector<MediaAction> GetPlaybackActions(content::MediaSession* session) {
  if (!session || session->GetMediaSessionInfoSync()->playback_state !=
                      media_session::mojom::MediaPlaybackState::kPlaying) {
    return {};
  }
  return session->GetMediaSessionActionsSync();
}

}  // namespace

ExtensionFunction::ResponseAction
BreezerPrivateGetTabMediaFunction::RunFunction() {
  if (source_url().GetPath() != kWorkspacePath || !GetCallerBrowser()) {
    return RespondNow(Error("Open playback controls from the Breezer sidebar."));
  }
  EXTENSION_FUNCTION_VALIDATE(args().size() == 2 && args()[0].is_int() &&
                              args()[1].is_string());
  auto* contents =
      FindMediaTab(GetProfile(), args()[0].GetInt(), args()[1].GetString());
  if (!contents) {
    return RespondNow(Error("The tab closed or changed pages."));
  }

  base::DictValue result;
  if (const auto color = contents->GetThemeColor(); color && SkColorGetA(*color)) {
    result.Set("themeColor", base::StringPrintf("#%02x%02x%02x",
                                               SkColorGetR(*color),
                                               SkColorGetG(*color),
                                               SkColorGetB(*color)));
  }
  auto* session = content::MediaSession::GetIfExists(contents);
  const auto actions = GetPlaybackActions(session);
  if (session) {
    const auto& metadata = session->GetMediaSessionMetadata();
    result.Set("title", base::UTF16ToUTF8(metadata.title));
    result.Set("artist", base::UTF16ToUTF8(metadata.artist));
    result.Set("album", base::UTF16ToUTF8(metadata.album));
    const auto position = session->GetMediaSessionPosition();
    if (position && position->duration().is_positive() &&
        !position->duration().is_max()) {
      result.Set("elapsed", position->GetPosition().InSecondsF());
      result.Set("duration", position->duration().InSecondsF());
      result.Set("playbackRate", position->playback_rate());
      result.Set("canSeek", std::ranges::contains(actions, MediaAction::kSeekTo));
    }
  }
  if (std::ranges::contains(actions, MediaAction::kPreviousTrack)) {
    result.Set("previous", "previousTrack");
  } else if (std::ranges::contains(actions, MediaAction::kSeekBackward)) {
    result.Set("previous", "seekBackward");
  }
  if (std::ranges::contains(actions, MediaAction::kNextTrack)) {
    result.Set("next", "nextTrack");
  } else if (std::ranges::contains(actions, MediaAction::kSeekForward)) {
    result.Set("next", "seekForward");
  }
  result.Set("pause", std::ranges::contains(actions, MediaAction::kPause));
  return RespondNow(WithArguments(std::move(result)));
}

ExtensionFunction::ResponseAction
BreezerPrivateControlTabMediaFunction::RunFunction() {
  if (!user_gesture() || source_url().GetPath() != kWorkspacePath ||
      !GetCallerBrowser()) {
    return RespondNow(Error("Use a playback button in the Breezer sidebar."));
  }
  EXTENSION_FUNCTION_VALIDATE(args().size() == 3 && args()[0].is_int() &&
                              args()[1].is_string() && args()[2].is_string());
  const auto requested = std::ranges::find(kMediaActions, args()[2].GetString(),
                                         &NamedMediaAction::name);
  EXTENSION_FUNCTION_VALIDATE(requested != std::end(kMediaActions));

  auto* contents =
      FindMediaTab(GetProfile(), args()[0].GetInt(), args()[1].GetString());
  if (!contents || contents->IsAudioMuted()) {
    return RespondNow(Error("The tab is no longer playing audio."));
  }
  auto* session = content::MediaSession::GetIfExists(contents);
  if (!std::ranges::contains(GetPlaybackActions(session), requested->action)) {
    return RespondNow(Error("This playback action is no longer available."));
  }
  switch (requested->action) {
    case MediaAction::kPreviousTrack:
      session->PreviousTrack();
      break;
    case MediaAction::kSeekBackward:
      session->Seek(base::Seconds(-10));
      break;
    case MediaAction::kPause:
      session->Suspend(content::MediaSession::SuspendType::kUI);
      break;
    case MediaAction::kSeekForward:
      session->Seek(base::Seconds(10));
      break;
    case MediaAction::kNextTrack:
      session->NextTrack();
      break;
    default:
      NOTREACHED();
  }
  return RespondNow(NoArguments());
}

ExtensionFunction::ResponseAction
BreezerPrivateSeekTabMediaFunction::RunFunction() {
  if (!user_gesture() || source_url().GetPath() != kWorkspacePath ||
      !GetCallerBrowser()) {
    return RespondNow(Error("Seek from the Breezer sidebar."));
  }
  EXTENSION_FUNCTION_VALIDATE(args().size() == 4 && args()[0].is_int() &&
                              args()[1].is_string() && args()[2].is_dict() &&
                              (args()[3].is_double() || args()[3].is_int()));
  const auto& track = args()[2].GetDict();
  const auto* title = track.FindString("title");
  const auto* artist = track.FindString("artist");
  const auto* album = track.FindString("album");
  const auto duration = track.FindDouble("duration");
  EXTENSION_FUNCTION_VALIDATE(title && artist && album && duration);
  const double seconds = args()[3].GetDouble();
  if (!std::isfinite(seconds) || seconds < 0) {
    return RespondNow(Error("Invalid playback position."));
  }
  auto* contents =
      FindMediaTab(GetProfile(), args()[0].GetInt(), args()[1].GetString());
  auto* session = contents && !contents->IsAudioMuted()
                      ? content::MediaSession::GetIfExists(contents)
                      : nullptr;
  if (!std::ranges::contains(GetPlaybackActions(session), MediaAction::kSeekTo)) {
    return RespondNow(Error("Seeking is unavailable."));
  }
  const auto& metadata = session->GetMediaSessionMetadata();
  const auto position = session->GetMediaSessionPosition();
  if (!position || position->duration().InSecondsF() != *duration ||
      base::UTF16ToUTF8(metadata.title) != *title ||
      base::UTF16ToUTF8(metadata.artist) != *artist ||
      base::UTF16ToUTF8(metadata.album) != *album) {
    return RespondNow(Error("The track changed. Try seeking again."));
  }
  if (position->duration().is_max() || seconds > *duration) {
    return RespondNow(Error("The playback position is out of range."));
  }
  session->SeekTo(base::Seconds(seconds));
  return RespondNow(NoArguments());
}

class BreezerPrivateGetTabMediaArtworkFunction::ArtworkObserver
    : public media_session::mojom::MediaSessionObserver {
 public:
  explicit ArtworkObserver(
      base::OnceCallback<void(const media_session::MediaImage*)> on_artwork)
      : on_artwork_(std::move(on_artwork)) {}

  auto Bind() { return receiver_.BindNewPipeAndPassRemote(); }

 private:
  void MediaSessionInfoChanged(
      media_session::mojom::MediaSessionInfoPtr) override {}
  void MediaSessionMetadataChanged(
      const std::optional<media_session::MediaMetadata>&) override {}
  void MediaSessionActionsChanged(const std::vector<MediaAction>&) override {}
  void MediaSessionPositionChanged(
      const std::optional<media_session::MediaPosition>&) override {}

  void MediaSessionImagesChanged(
      const base::flat_map<media_session::mojom::MediaSessionImageType,
                           std::vector<media_session::MediaImage>>& images)
      override {
    if (!on_artwork_) {
      return;
    }
    const auto artwork =
        images.find(media_session::mojom::MediaSessionImageType::kArtwork);
    const auto chosen = artwork == images.end()
                            ? std::nullopt
                            : media_session::MediaImageManager(16, kArtworkSize)
                                  .SelectImage(artwork->second);
    std::move(on_artwork_).Run(chosen ? &*chosen : nullptr);
  }

  base::OnceCallback<void(const media_session::MediaImage*)> on_artwork_;
  mojo::Receiver<media_session::mojom::MediaSessionObserver> receiver_{this};
};

BreezerPrivateGetTabMediaArtworkFunction::
    BreezerPrivateGetTabMediaArtworkFunction() = default;
BreezerPrivateGetTabMediaArtworkFunction::
    ~BreezerPrivateGetTabMediaArtworkFunction() = default;

ExtensionFunction::ResponseAction
BreezerPrivateGetTabMediaArtworkFunction::RunFunction() {
  if (source_url().GetPath() != kWorkspacePath || !GetCallerBrowser()) {
    return RespondNow(Error("Open media artwork from the Breezer sidebar."));
  }
  EXTENSION_FUNCTION_VALIDATE(args().size() == 2 && args()[0].is_int() &&
                              args()[1].is_string());
  tab_id_ = args()[0].GetInt();
  expected_url_ = args()[1].GetString();
  auto* contents = FindMediaTab(GetProfile(), tab_id_, expected_url_);
  auto* session = contents ? content::MediaSession::GetIfExists(contents) : nullptr;
  if (!session) {
    return RespondNow(WithArguments(""));
  }
  document_ = contents->GetPrimaryMainFrame()->GetWeakDocumentPtr();
  observer_ = std::make_unique<ArtworkObserver>(base::BindOnce(
      &BreezerPrivateGetTabMediaArtworkFunction::ReadBitmap,
      weak_factory_.GetWeakPtr()));
  timeout_.Start(
      FROM_HERE, base::Seconds(5),
      base::BindOnce(&BreezerPrivateGetTabMediaArtworkFunction::Finish,
                     base::RetainedRef(this), std::string()));
  session->AddObserver(observer_->Bind());
  return RespondLater();
}

void BreezerPrivateGetTabMediaArtworkFunction::OnBrowserContextShutdown() {
  if (timeout_.IsRunning()) {
    Finish({});
  }
}

void BreezerPrivateGetTabMediaArtworkFunction::ReadBitmap(
    const media_session::MediaImage* image) {
  auto* contents = FindMediaTab(GetProfile(), tab_id_, expected_url_);
  if (!image || !contents ||
      contents->GetPrimaryMainFrame() != document_.AsRenderFrameHostIfValid()) {
    Finish({});
    return;
  }
  auto* session = content::MediaSession::GetIfExists(contents);
  if (!session) {
    Finish({});
    return;
  }
  session->GetMediaImageBitmap(
      *image, 16, kArtworkSize,
      base::BindOnce(&BreezerPrivateGetTabMediaArtworkFunction::OnBitmap,
                     weak_factory_.GetWeakPtr()));
}

void BreezerPrivateGetTabMediaArtworkFunction::OnBitmap(const SkBitmap& bitmap) {
  auto* contents = FindMediaTab(GetProfile(), tab_id_, expected_url_);
  if (!contents ||
      contents->GetPrimaryMainFrame() != document_.AsRenderFrameHostIfValid() ||
      bitmap.drawsNothing() || bitmap.width() > kArtworkSize ||
      bitmap.height() > kArtworkSize) {
    Finish({});
    return;
  }
  const auto png = gfx::PNGCodec::EncodeBGRASkBitmap(bitmap, false);
  Finish(png ? "data:image/png;base64," + base::Base64Encode(*png) : "");
}

void BreezerPrivateGetTabMediaArtworkFunction::Finish(std::string artwork) {
  scoped_refptr<BreezerPrivateGetTabMediaArtworkFunction> keep_alive(this);
  timeout_.Stop();
  weak_factory_.InvalidateWeakPtrs();
  Respond(WithArguments(std::move(artwork)));
}

}  // namespace extensions
