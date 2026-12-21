#!/usr/bin/env python3
"""Build and exercise the macOS host in a disposable AppKit bundle."""

import argparse
import http.server
import io
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
import threading
import uuid
import wave

ROOT = Path(__file__).resolve().parents[1]


class Fixture(http.server.BaseHTTPRequestHandler):
    def handle(self):
        # WebKit cancels speculative connections when a tab closes.
        try:
            super().handle()
        except (ConnectionResetError, BrokenPipeError):
            pass

    def log_message(self, *_):
        pass

    def do_GET(self):
        mime = 'text/html; charset=utf-8'
        body = b'<title>Local document</title><input id="name" autocomplete="given-name">'
        if self.path == '/filter':
            body += (f'<script src="http://localhost:{self.server.server_port}/script"></script>'
                     '<script>window.finished = true</script>').encode()
        elif self.path == '/script':
            mime = 'application/javascript'
            body = b'window.externalScript = true'
        elif self.path == '/audio':
            body += b'<audio controls src="/silent.wav"></audio>'
        elif self.path == '/silent.wav':
            mime = 'audio/wav'
            output = io.BytesIO()
            with wave.open(output, 'wb') as stream:
                stream.setparams((1, 2, 8000, 0, 'NONE', 'NONE'))
                stream.writeframes(bytes(8000 * 2 * 15))
            body = output.getvalue()
        elif self.path == '/unsupported':
            mime = 'application/octet-stream'
        elif self.path == '/redirect':
            self.send_response(302)
            self.send_header('Location', 'file:///nonexistent-webkit-fixture')
            self.end_headers()
            return
        if self.path == '/silent.wav' and self.headers.get('Range', '').startswith('bytes='):
            start, end = self.headers['Range'][6:].split('-')
            start = int(start)
            end = min(int(end) if end else len(body) - 1, len(body) - 1)
            self.send_response(206)
            self.send_header('Content-Range', f'bytes {start}-{end}/{len(body)}')
            self.send_header('Accept-Ranges', 'bytes')
            body = body[start:end + 1]
        else:
            self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--menu', action='store_true',
                        help='Show disposable AppKit windows and exercise native consent buttons')
    args = parser.parse_args()
    (ROOT / 'build').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='breezer-webkit-', dir=ROOT / 'build') as scratch, \
            http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
        contents = Path(scratch) / 'Test.app/Contents'
        binary = contents / 'MacOS/WebKitTest'
        binary.parent.mkdir(parents=True)
        info = {
            'CFBundleExecutable': binary.name,
            'CFBundleIdentifier': 'io.github.breezer.WebKitTest.' + uuid.uuid4().hex,
            'CFBundlePackageType': 'APPL',
            'LSUIElement' if args.menu else 'LSBackgroundOnly': True,
            'NSAppTransportSecurity': {'NSAllowsLocalNetworking': True},
        }
        (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
        subprocess.run([
            'xcrun', 'clang', '-mmacosx-version-min=14.0', '-fobjc-arc', '-fmodules',
            '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter', '-Ifeatures/webkit',
            'features/webkit/BreezerWebKit.m', 'features/webkit/WebKitMenu.m',
            # Exercise the same C linkage as the Chromium Objective-C++ caller.
            '-x', 'objective-c++', 'tests/webkit/HostTests.m', '-lc++',
            '-framework', 'Cocoa', '-framework', 'WebKit', '-o', binary,
        ], cwd=ROOT, check=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            profile = str(uuid.uuid4())
            env = {**os.environ, 'CFFIXED_USER_HOME': scratch, 'HOME': scratch}
            for stage in (('menu',) if args.menu else ('seed', 'verify')):
                subprocess.run([binary, f'http://127.0.0.1:{server.server_port}', profile, stage],
                               check=True, timeout=100, env=env)
        finally:
            server.shutdown()


if __name__ == '__main__':
    main()
