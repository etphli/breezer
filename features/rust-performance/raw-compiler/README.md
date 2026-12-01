# Rust raw filter compiler

The Apple Silicon build compiles canonical lowercase ASCII hostname rules in
Rust/Wasm. It accepts bare hostnames, `||host.example^`, and the single-host
`0.0.0.0 host.example` and `127.0.0.1 host.example` forms. The existing
preparser runs first. Rust emits the same serialized entries for
`NETWORK_FILTERS:GOOD` and returns the source offsets in JavaScript UTF-16
units. The original loop interleaves those entries with the JavaScript parser's
output in input order.

Eligible lines have no leading whitespace, so the existing continuation code
cannot consume them as continuation lines. JavaScript still handles whitespace,
options, exceptions, extended filters, unknown syntax, CRLF lines and the
CR-only tail of a list. The original compiled-list and snapshot lookups precede
raw compilation. The fast path initializes lazily and falls back if Wasm is
unavailable or disabled in the blocker settings.

## Build and stage

From the repository root:

```sh
output="$PWD/build/rust-performance/compiler"
manifest=features/rust-performance/raw-compiler/Cargo.toml
CARGO_TARGET_DIR="$output/target" cargo +1.97.0 test --locked --manifest-path "$manifest"
CARGO_TARGET_DIR="$output/target" cargo +1.97.0 build --locked --release \
  --target wasm32-unknown-unknown --manifest-path "$manifest"
wasm="$output/target/wasm32-unknown-unknown/release/breezer_raw_compiler.wasm"

python3 -B script/apply_breezer_rust_compiler.py /path/to/private/chromium --wasm "$wasm"
python3 -B script/apply_breezer_rust_compiler.py /path/to/private/chromium --wasm "$wasm" --check
```

The normal macOS build runs this step before Chromium packages the extension
resources. For cross-builds, stage it in the prepared source tree before GN.
The overlay pins both the standard uBlock storage module and the cached Breezer
startup body. It embeds the module in the active compiler, adds the Wasm permission
to the blocker's CSP and preserves uBlock's existing gate for other Wasm paths.
It keeps the component key and resource paths. Source checks for the separate
compiled-list experiment use the original compiler bytes.

## Verify on macOS

```sh
node tests/rust-performance-compiler.mjs --packaged \
  --browser /path/to/Breezer.app/Contents/MacOS/Breezer \
  --wasm "$wasm" --output "$output/verification"
```

The verifier starts the candidate in a disposable headless profile. It checks
that the packaged compiler takes the Wasm path for a canonical hostname, then
compares its output and diagnostics with JavaScript fallback on every bundled
raw list and synthetic cases under both trust settings.

The verifier writes the exact-output check before it starts the timing loop.
The report includes input and output checksums, alternating samples, per-list
timing, and paired differences. The timers cover raw compilation, including
encoding and writer serialization. Wasm initialization is recorded separately.
