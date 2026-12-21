"""Build the offline assistant payload from a fixed set of first-party modules."""
import base64
import hashlib
import json
import zlib

MODULES = ('claude.mjs', 'cli.mjs', 'codex.mjs', 'context-controller.mjs',
           'context-summary.mjs', 'controller.mjs', 'image-generation.mjs', 'recallos.mjs')
ARCHIVE = 'assistant.json'


def payload(host):
    modules = {}
    for name in MODULES:
        path = host / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f'Expected regular assistant module: {path}')
        modules[name] = path.read_bytes().decode('utf-8')
    return json.dumps(modules, ensure_ascii=False, separators=(',', ':')).encode()


def metadata(data):
    return {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}


def pack(host):
    data = payload(host)
    archive = {**metadata(data), 'data': base64.b64encode(zlib.compress(data, 9)).decode()}
    (host / ARCHIVE).write_text(json.dumps(archive), encoding='ascii')
    for name in MODULES:
        (host / name).unlink()


def unpack(path):
    archive = json.loads(path.read_text(encoding='ascii'))
    try:
        decoder = zlib.decompressobj()
        data = decoder.decompress(base64.b64decode(archive['data'], validate=True), 256 * 1024)
    except (zlib.error, KeyError, TypeError) as error:
        raise ValueError('Invalid assistant archive') from error
    if not decoder.eof or decoder.unused_data or metadata(data) != {key: archive.get(key) for key in ('sha256', 'bytes')}:
        raise ValueError('Assistant package does not match its checksum')
    modules = json.loads(data)
    if tuple(modules) != MODULES:
        raise ValueError('Unexpected assistant module set')
    return modules


def build_config(root):
    info = metadata(payload(root / 'features/ai/host'))
    return f'export const ASSISTANT_BUILD = {json.dumps(info)};\n'.encode()
