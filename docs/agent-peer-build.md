# macOS Agent Control peer helper

Run from the repository root on macOS 11 or later with Xcode Command Line Tools and Node installed.

```sh
node --test tests/ai/agent-peer.test.mjs
```

The test compiles in a private, disposable directory under the home directory. On the development Mac, launching the same executable in either /tmp or the per-user temporary directory returned EACCES even with mode 0755 and an ad hoc signature. The socket can still live in /tmp.

## Release staging

Set HOST_STAGE to the absolute path of the staged host directory containing agent-peer.mjs and SIGN_IDENTITY to the release Developer ID Application identity. Build for the host's target architecture using the release deployment target (minimum macOS 11). Sign this nested executable before signing the enclosing app.

```sh
: "${HOST_STAGE:?}" "${SIGN_IDENTITY:?}"
xcrun clang -O2 -Wall -Wextra -Werror -fobjc-arc features/ai/host/agent-peer.m \
  -framework Foundation -framework Security -lbsm -o "$HOST_STAGE/agent-peer"
chmod 755 "$HOST_STAGE/agent-peer"
codesign --force --options runtime --timestamp --sign "$SIGN_IDENTITY" "$HOST_STAGE/agent-peer"
codesign --verify --strict --verbose "$HOST_STAGE/agent-peer"
```

Keep the module and helper together in the trusted, signed host distribution. The host checks file type, owner and write permissions. Packaging must protect both files against replacement and verify the expected signing identity. No helper path override is provided. Missing helpers retain the source checkout's unknown-peer consent flow with no reusable program ID. Failed launches and malformed reports reject identification.

The helper checks the socket's audit token and effective UID, then validates the running guest against the Developer ID Application requirement. Parent paths are display context only. Only explicitly reviewed direct team and signing identifier pairs in agent-peer.mjs get reusable IDs. The initial pair comes from the local Codex binary's designated requirement (inspect with `codesign -dr - /path/to/binary`). A Node CLI remains an intermediary even under a signed agent. A timed decision with an empty ID cannot authorize another independent connection by program name. Session-token handling belongs to the engine.
