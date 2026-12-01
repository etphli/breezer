# Rust performance on Apple Silicon

The Apple Silicon AI helper handles local Organato view requests and invalid setting values. The framework launches the Rust executable directly at its existing native host path. The helper passes other native messages to the bundled Node host. A first Node frame of up to 512 bytes uses a private pipe to hand the frame to Node while keeping the same process and browser connection. Large first frames use the streaming fallback.

The normal macOS build compiles and packages the helper and the [raw filter compiler](raw-compiler/README.md).

## Package a cross-built browser

Stage the [raw compiler](raw-compiler/README.md#build-and-stage) before building the browser resources on the cross-build host. On an Apple Silicon Mac, build the launcher and package it into the retrieved browser:

```sh
app=/path/to/Breezer.app
target="$PWD/build/rust-performance/host"
CARGO_TARGET_DIR="$target" cargo +1.97.0 build --locked --release \
  --features local-host --target aarch64-apple-darwin \
  --manifest-path features/rust-performance/Cargo.toml
helper="$target/aarch64-apple-darwin/release/breezer-local-host"
python3 script/package_breezer_ai.py "$app" --arch arm64 --rust-local-host "$helper"
```

Sign and verify the launcher, bundled Node and app using the release's signing procedure. Verify native requests on the signed candidate in a disposable profile and run the packaged raw compiler check linked above. The launcher must handle a local validation request, a Node status request, and a larger first frame followed by another request on the same connection. The [handoff tests](../../tests/ai/rust-native-handoff.test.mjs) exercise the same request shapes directly.
