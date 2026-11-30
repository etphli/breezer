# Rust performance options for macOS

The Apple Silicon AI helper handles local Organato view requests and invalid setting values. The framework launches the Rust executable directly at its existing native host path. The helper passes other native messages to the bundled Node host. A first Node frame of up to 512 bytes uses a private pipe to hand the frame to Node while keeping the same process and browser connection. Large first frames use the streaming fallback.

## Build the local helper

Run these commands from the repository root on an Apple Silicon Mac with the pinned Rust toolchain installed.

```sh
export CARGO_TARGET_DIR="$PWD/build/rust-performance/host"
cargo +1.97.0 build --locked --release --features local-host \
  --manifest-path features/rust-performance/Cargo.toml \
  --target aarch64-apple-darwin
helper="$CARGO_TARGET_DIR/aarch64-apple-darwin/release/breezer-local-host"
BREEZER_RUST_HOST_TEST_BINARY="$helper" node --test tests/ai/rust-native-handoff.test.mjs
```

Build a disposable bundle with `BREEZER_RUST_LOCAL_HOST="$helper" ./script/build_and_run.sh --build-only`. To package an already built Apple Silicon bundle, use `script/package_breezer_ai.py --rust-local-host "$helper"` with the app path. Sign the bundle after packaging.

The blocker fast path has its own preparation and verification steps. [Raw filter compiler](raw-compiler/README.md)
