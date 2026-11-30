# Rust raw filter compiler experiment

This opt-in source overlay compiles canonical lowercase ASCII hostname rules in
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
output="$PWD/build/rust-experiments/raw-compiler"
manifest=features/rust-performance/raw-compiler/Cargo.toml
CARGO_TARGET_DIR="$output/target" cargo test --locked --offline --manifest-path "$manifest"
CARGO_TARGET_DIR="$output/target" cargo build --locked --offline --release \
  --target wasm32-unknown-unknown --manifest-path "$manifest"
wasm="$output/target/wasm32-unknown-unknown/release/breezer_raw_compiler.wasm"

python3 -B script/apply_breezer_rust_compiler.py /path/to/private/chromium --wasm "$wasm"
python3 -B script/apply_breezer_rust_compiler.py /path/to/private/chromium --wasm "$wasm" --check
```

Stage this experiment after the regular filter source overlays and generated
filter artifacts have been checked and staged, before Chromium packages the
extension resources. The overlay pins the Breezer 1.3.6 startup body and
vAPI background module. It embeds the module in the existing startup body,
adds the Wasm permission to the blocker's CSP, and preserves the original
vAPI gate for uBlock's other Wasm paths. The extension key and resource paths
stay the same. The standard source-hash check should run before the experiment
because the final packaging inputs intentionally contain these edits.

## Verify on macOS

```sh
node tests/rust-performance-compiler.mjs \
  --wasm "$wasm" --output "$output/verification"
```

The verifier starts installed Breezer 1.3.6 in a disposable headless profile.
It stages the overlay against the packaged source, then compares the original
compiler with the staged compiler function using the same bundled parser,
preparser and writers. It measures the JavaScript fallback under the installed
CSP and uses a fresh local frame with DevTools CSP bypass for the Wasm trial.
It checks every packaged raw list, synthetic fixtures under both trust settings
and compiler diagnostics.

The verifier writes the exact-output check before it starts the timing loop.
The report includes input and output checksums, alternating samples, per-list
timing, and paired differences. The timers cover raw compilation, including
encoding and writer serialization. Wasm initialization is recorded separately.

For an app with the experimental resources already packaged, pass
`--packaged --browser /path/to/Breezer.app/Contents/MacOS/Breezer`. This times
the installed compiler with and without its Rust path under the packaged CSP.
