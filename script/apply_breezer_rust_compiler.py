#!/usr/bin/env python3
"""Enable the experimental raw compiler in a private, prepared Chromium tree."""

import argparse
import base64
import json
from pathlib import Path

from apply_breezer_filter_source_overlays import replace_file, sha


FEATURE = Path(__file__).resolve().parent.parent / 'features/rust-performance/raw-compiler'
STARTUP_SHA = '622950b362dcafea483442e575c00738f79e2dca196561afb034587f2a0c1c60'
VAPI_SHA = '2c1da88bc0f06d6147a69baafcb3a2e8f025fa8441e74b8db6402b26bf60af97'

BRIDGE_START = '// Breezer experimental Rust raw compiler\n'
BRIDGE_END = '// End Breezer experimental Rust raw compiler\n'
COMPILER = 'µb14.compileFilters = function(rawText, details = {}) {\n'
COMPILER_END = '\n};\nµb14.applyCompiledFilters = '
LOOP = '  compiler.start(writer);\n  while (lineIter.eot() === false) {\n'
WASM_LOOP = '''  compiler.start(writer);
  const fast = this.hiddenSettings?.disableWebAssembly === true
    ? undefined
    : breezerCompileHostnames(lineIter.text);
  let fastIndex = 0;
  while (lineIter.eot() === false) {
    if (fast !== undefined && lineIter.offset === fast.offsets[fastIndex * 2]) {
      writer.select("NETWORK_FILTERS:GOOD");
      writer.block.push(fast.records[fastIndex]);
      lineIter.offset = fast.offsets[fastIndex * 2 + 1];
      fastIndex += 1;
      continue;
    }
'''

POLICY = "script-src 'self'; object-src 'self'"
WASM_POLICY = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
VAPI_POLICY = '    const csp = manifest.content_security_policy;'
# Only the experimental compiler should start using Wasm in this build.
VAPI_ORIGINAL_POLICY = f'    const csp = "{POLICY}";'


def replace_once(source, before, after):
    if source.count(before) != 1:
        raise ValueError('Raw compiler overlay anchor drift: ' + before.splitlines()[0])
    return source.replace(before, after, 1)


def rewrite_startup(data, wasm):
    if not 8 < len(wasm) <= 128 * 1024 or not wasm.startswith(b'\0asm\x01\0\0\0'):
        raise ValueError('Expected a release raw-compiler Wasm module under 128 KiB')

    source = data.decode('utf-8')
    if BRIDGE_START in source:
        start = source.index(BRIDGE_START)
        end = source.index(BRIDGE_END, start) + len(BRIDGE_END)
        source = source[:start] + source[end:]
        source = replace_once(source, WASM_LOOP, LOOP)
    if sha(source.encode()) != STARTUP_SHA:
        raise ValueError('Raw compiler requires the pinned post-overlay startup body')

    bridge = (FEATURE / 'bridge.js').read_text()
    bridge = replace_once(bridge, '@BREEZER_RAW_COMPILER_WASM@', base64.b64encode(wasm).decode())
    start = source.index(COMPILER)
    end = source.index(COMPILER_END, start)
    compiler = replace_once(source[start:end], LOOP, WASM_LOOP)
    return (source[:start] + BRIDGE_START + bridge + BRIDGE_END + compiler + source[end:]).encode()


def rewrite_vapi(data):
    source = data.decode('utf-8')
    if VAPI_ORIGINAL_POLICY in source:
        source = replace_once(source, VAPI_ORIGINAL_POLICY, VAPI_POLICY)
    if sha(source.encode()) != VAPI_SHA:
        raise ValueError('Raw compiler requires the pinned post-overlay vAPI background module')
    return replace_once(source, VAPI_POLICY, VAPI_ORIGINAL_POLICY).encode()


def rewrite_manifest(data):
    # Preserve every manifest byte outside the CSP value, including the component key.
    source = data.decode('utf-8')
    manifest = json.loads(source)
    policy = manifest.get('content_security_policy')
    if manifest.get('manifest_version') != 2 or policy not in (POLICY, WASM_POLICY):
        raise ValueError('Unexpected uBlock manifest version or CSP')
    if policy == POLICY:
        source = replace_once(source, '"' + POLICY + '"', '"' + WASM_POLICY + '"')
    if json.loads(source) != {**manifest, 'content_security_policy': WASM_POLICY}:
        raise ValueError('Raw compiler overlay changed another manifest field')
    return source.encode()


def apply(tree, wasm, check=False):
    folder = tree.resolve() / 'third_party/ublock'
    transforms = {
        'js/breezer-startup-body.js': lambda data: rewrite_startup(data, wasm),
        'js/vapi-background.js': rewrite_vapi,
        'manifest.json': rewrite_manifest,
    }
    changes = {}
    for name, transform in transforms.items():
        path = folder / name
        if any(part.is_symlink() for part in (path, *path.parents)):
            raise ValueError('Raw compiler overlay refuses symlink paths')
        original = path.read_bytes()
        updated = transform(original)
        if original != updated:
            changes[path] = updated
    if check and changes:
        raise ValueError('Raw compiler overlay is incomplete or uses a different Wasm module')
    for path, data in changes.items():
        replace_file(path, data)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source_dir', type=Path)
    parser.add_argument('--wasm', required=True, type=Path)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    apply(args.source_dir, args.wasm.read_bytes(), args.check)
    print('Rust raw compiler overlay verified.' if args.check else 'Rust raw compiler overlay applied.')
