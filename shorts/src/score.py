"""Original score, sound design and final mix for a Breezer short.

    python3 score.py unwatched out.wav cues.json

Everything except the ElevenLabs voice is synthesised here from the same voice
timings the visuals use, so hits and swells land on the same frames as the cuts.
The mix ducks the music under the voice and is mastered to -14 LUFS, -1 dBTP.
"""
import json, os, re, subprocess, sys, tempfile
from pathlib import Path
import numpy as np
from scipy import signal

SR = 48000
HERE = Path(__file__).parent
FFMPEG = os.environ.get('FFMPEG', 'ffmpeg')
name, out_path, cues_path = sys.argv[1], sys.argv[2], sys.argv[3]
VO = json.loads(re.sub(r'^window\.VO = |;\s*$', '', (HERE / 'voice' / f'{name}.js').read_text().strip()))
CUES = json.loads(Path(cues_path).read_text())
DUR = VO['duration']
N = int(DUR * SR)
rng = np.random.default_rng(5)


def norm(w):
    return re.sub(r"[^a-z']", '', w.lower())


def T(word, n=1, end=False):
    hits = [w for w in VO['words'] if norm(w[0]) == norm(word)]
    return hits[n - 1][2 if end else 1] + VO['offset']


def hz(note):
    names = {'C': -9, 'D': -7, 'E': -5, 'F': -4, 'G': -2, 'A': 0, 'B': 2}
    m = re.match(r'([A-G])([#b]?)(\d)', note)
    semi = names[m[1]] + {'#': 1, 'b': -1, '': 0}[m[2]] + (int(m[3]) - 4) * 12
    return 440 * 2 ** (semi / 12)


L = np.zeros(N); R = np.zeros(N)


def add(x, t0, gain=1.0, pan=0.0):
    i = int(t0 * SR)
    if i >= N: return
    if i < 0: x = x[-i:]; i = 0
    x = x[:N - i]
    L[i:i + len(x)] += x * gain * np.sqrt(.5 * (1 - pan))
    R[i:i + len(x)] += x * gain * np.sqrt(.5 * (1 + pan))


def env(n, a, r, sus=1.0):
    t = np.arange(n) / SR
    e = np.minimum(1, t / max(a, 1e-4)) * sus
    rel = np.clip((n / SR - t) / max(r, 1e-4), 0, 1)
    return e * rel


def pad(notes, t0, t1, gain=.06, bright=4, attack=1.5, release=2.0, detune=7, lp=2200):
    n = int((t1 - t0 + release) * SR)
    t = np.arange(n) / SR
    for note in notes:
        f = hz(note)
        for v, cents in enumerate((-detune, 0, detune)):
            ff = f * 2 ** (cents / 1200)
            x = sum(np.sin(2 * np.pi * ff * h * t + v * 1.3 + h) / h ** 1.6 for h in range(1, bright + 1))
            x *= 1 + .15 * np.sin(2 * np.pi * (.13 + .05 * v) * t)
            sos = signal.butter(2, lp, 'low', fs=SR, output='sos')
            x = signal.sosfilt(sos, x)
            e = np.minimum(1, t / attack) * np.clip((t1 - t0 + release - t) / release, 0, 1)
            add(x * e, t0, gain / len(notes), pan=(v - 1) * .6)


def pluck(note, t0, gain=.12, decay=1.4, pan=0.0, wobble=0.0, bell=False):
    f = hz(note) if isinstance(note, str) else note
    n = int((decay * 3) * SR)
    t = np.arange(n) / SR
    vib = 1 + wobble * np.sin(2 * np.pi * 5.5 * t)
    parts = [(1, 1, 1), (2, .45, 1.8), (3, .2, 2.8), (4.01, .12, 4)] if not bell else [(1, 1, 1), (2.76, .5, 1.6), (5.4, .25, 2.6), (8.9, .1, 4)]
    x = sum(a * np.sin(2 * np.pi * f * m * vib * t) * np.exp(-t * k / decay) for m, a, k in parts)
    x *= np.minimum(1, t / .004)
    add(x, t0, gain, pan)


def noise_sweep(t0, dur, f0, f1, gain=.2, q=1.2, shape='swell'):
    n = int(dur * SR)
    x = rng.standard_normal(n)
    f, tt, Z = signal.stft(x, SR, nperseg=2048)
    k = np.linspace(0, 1, Z.shape[1])
    centre = f0 * (f1 / f0) ** k
    bw = centre / q
    Z *= np.exp(-((f[:, None] - centre[None, :]) / bw[None, :]) ** 2)
    _, y = signal.istft(Z, SR, nperseg=2048)
    y = y[:n]
    tn = np.arange(len(y)) / len(y)
    e = np.sin(np.pi * tn) ** 1.5 if shape == 'swell' else (tn ** 2.5 if shape == 'rise' else np.exp(-tn * 6))
    y = y / (np.abs(y).max() + 1e-9) * e
    add(y, t0, gain, -.3); add(np.roll(y, 300), t0, gain, .3)


def boom(t0, gain=.6, f0=95, f1=32, decay=1.6):
    n = int(decay * 2.5 * SR)
    t = np.arange(n) / SR
    f = f1 + (f0 - f1) * np.exp(-t * 9)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / decay * 1.2)
    click = rng.standard_normal(n) * np.exp(-t * 60) * .4
    click = signal.sosfilt(signal.butter(2, 1800, 'low', fs=SR, output='sos'), click)
    add(x + click, t0, gain)


def thud(t0, gain=.3, f=120):
    n = int(.5 * SR)
    t = np.arange(n) / SR
    x = np.sin(2 * np.pi * (f * (1 + 1.2 * np.exp(-t * 40))) * t) * np.exp(-t * 14)
    x += signal.sosfilt(signal.butter(2, 3000, 'low', fs=SR, output='sos'), rng.standard_normal(n)) * np.exp(-t * 90) * .5
    add(x, t0, gain, rng.uniform(-.4, .4))


def heartbeat(t0, gain=.35):
    for dt, g in ((0, 1), (.26, .7)):
        n = int(.4 * SR); t = np.arange(n) / SR
        x = np.sin(2 * np.pi * 52 * t) * np.exp(-t * 16) + .3 * np.sin(2 * np.pi * 104 * t) * np.exp(-t * 30)
        add(x, t0 + dt, gain * g)


def tick(t0, gain=.05):
    n = int(.06 * SR); t = np.arange(n) / SR
    add(np.sin(2 * np.pi * 3200 * t) * np.exp(-t * 160), t0, gain, .2)


def reverb(x, seconds=2.6, wet=.28, seed=1):
    r = np.random.default_rng(seed)
    n = int(seconds * SR); t = np.arange(n) / SR
    ir = r.standard_normal(n) * np.exp(-t * 6.9 / seconds)
    ir = signal.sosfilt(signal.butter(1, 5000, 'low', fs=SR, output='sos'), ir)
    ir /= np.sqrt((ir ** 2).sum())
    return x + wet * signal.fftconvolve(x, ir)[:len(x)]


# ---------------------------------------------------------------- the films
if name == 'unwatched':
    tCrowd, tNotes, tHow, tWe, tNormal = T('crowd'), T('notes', end=True), T('how'), T('we'), T('normal', end=True)
    tB, tTele, tJust, tEnd = T('breezer'), T('telemetry'), T('just'), T('breezer', 2)
    # Night: a low drone that tightens as the strangers gather.
    pad(['D2', 'A2'], 0, tB, gain=.16, bright=6, attack=3, release=.3, lp=600)
    pad(['F3', 'A3', 'D4'], 1.0, tWe, gain=.05, attack=2.5, release=1.5, lp=1400)
    pad(['Eb4', 'D4', 'A3'], tWe - .5, tB, gain=.055, attack=2, release=.25, lp=1800, detune=14)
    # A slow pulse, quickening.
    t = tCrowd
    while t < tB - .5:
        heartbeat(t, .22 + .3 * (t - tCrowd) / (tB - tCrowd))
        t += 1.0 - .25 * (t - tCrowd) / (tB - tCrowd)
    # Time on page: a clock.
    for i in range(int((tWe - tHow) / .25)):
        tick(tHow + i * .25, .05 * (1 - i / ((tWe - tHow) / .25)))
    # Note-taking blips while the trackers arrive.
    for i in range(26):
        tt = tCrowd + i * (tNotes - tCrowd + .6) / 26 + rng.uniform(0, .08)
        pluck(rng.choice([1760, 1975, 2349, 2637]), tt, .018, .18, pan=rng.uniform(-.8, .8), bell=True)
    noise_sweep(tNormal - 1.6, tB - tNormal + 1.6, 300, 6000, .22, 1.5, 'rise')
    # Breezer: the hit.
    boom(tB - .02, .75)
    noise_sweep(tB - .05, 1.8, 7000, 300, .2, 1, 'fall')
    for i, n_ in enumerate(['D4', 'F#4', 'A4', 'E5', 'A5']):
        pluck(n_, tB + i * .012, .06, 2.6, pan=(i - 2) * .25, bell=True)
    pad(['D3', 'A3', 'F#4', 'E4'], tB, tEnd + .3, gain=.075, attack=.6, release=1.4, lp=2600)
    pad(['D2', 'A2'], tB, DUR, gain=.12, attack=.4, release=2, lp=500)
    for h in CUES['hits']:
        pluck(rng.choice(['D6', 'E6', 'F#6', 'A6', 'B6']), h, .03, .5, pan=rng.uniform(-.7, .7), bell=True)
    # Warm arpeggio once the page is ours again.
    beat = 60 / 92 / 2
    seq = ['D4', 'A4', 'F#4', 'E5', 'D5', 'A4', 'F#4', 'B4']
    t, i = tTele - .2, 0
    while t < tEnd - .1:
        g = .05 * (1 - .5 * (tJust < t < tEnd))
        pluck(seq[i % 8], t, g, 1.1, pan=.35 * np.sin(i), wobble=.0015)
        t += beat; i += 1
    # The sting.
    noise_sweep(tEnd - 1.0, 1.4, 400, 5000, .12, 1.2, 'rise')
    boom(tEnd - .02, .35, 70, 36, 2.2)
    for i, n_ in enumerate(['D5', 'A5', 'F#5', 'D6']):
        pluck(n_, tEnd + i * .09, .07, 3.2, pan=(i - 1.5) * .3, bell=True)
    pad(['D3', 'A3', 'E4', 'F#4', 'A4'], tEnd, DUR - .6, gain=.08, attack=.3, release=1.6, lp=3200)

else:
    tPop, tGust, tYour, tAssist, tQuiet = T('pop-ups'), CUES['gust'], T('your'), T('assistant'), T('quiet')
    tEvery, tAsk, tEnd, tThat = T('everything'), T('ask'), T('breezer', 2), T('that', end=True)
    # Nostalgic music box over a warm pad.
    beat = 60 / 100 / 2
    seq = ['A4', 'E5', 'C#5', 'E5', 'B4', 'E5', 'C#5', 'A5']
    t, i = .15, 0
    while t < tGust:
        k = np.clip((t - tPop) / (tThat - tPop), 0, 1)
        # As the clutter piles up the music box detunes and slows down a little.
        f = hz(seq[i % 8]) * 2 ** (-k * .6 / 12 * np.sin(i * 1.7))
        pluck(f, t, .08 * (1 - .55 * k), 1.2, pan=.4 * np.sin(i * .9), wobble=.003 + .01 * k)
        t += beat * (1 + .25 * k); i += 1
    pad(['A3', 'E4', 'C#4'], 0, tGust + .1, gain=.07, attack=1.2, release=.4, lp=2400)
    pad(['A1', 'Bb2', 'E2'], tPop, tGust + .05, gain=.12, attack=3.5, release=.2, lp=320, detune=18)
    for t0 in CUES['lands']:
        thud(t0, .32, rng.uniform(90, 150))
        pluck(rng.uniform(500, 900), t0, .025, .12)
    noise_sweep(tThat - .3, tGust - tThat + .3, 200, 900, .07, 1, 'rise')
    # The gust.
    noise_sweep(tGust - .25, 2.2, 250, 7000, .38, 1.3, 'swell')
    noise_sweep(tGust + .15, 1.6, 900, 3500, .2, 2, 'swell')
    for i, n_ in enumerate(['A4', 'C#5', 'E5', 'G#5', 'B5', 'E6']):
        pluck(n_, tGust + .5 + i * .07, .05, 2, pan=(i - 2.5) * .25, bell=True)
    # Open, bright and light.
    pad(['A3', 'E4', 'G#4', 'B4', 'C#5'], tGust + .3, tEnd + .2, gain=.075, attack=1, release=1.5, lp=3400)
    pad(['A2', 'E3'], tGust + .3, DUR, gain=.09, attack=1, release=2, lp=700)
    seq = ['A5', 'E5', 'B5', 'C#6', 'E5', 'G#5', 'B5', 'E6']
    t, i = tGust + 1.6, 0
    while t < tEnd - .1:
        g = .045 * (1 - .6 * (tQuiet + .1 < t < T('everything') - .2))
        pluck(seq[i % 8], t, g, 1.3, pan=.45 * np.sin(i * .8), wobble=.002)
        t += beat; i += 1
    noise_sweep(tYour - .15, .9, 600, 3000, .1, 1.5)
    noise_sweep(tAssist - .2, .9, 700, 3500, .1, 1.5)
    noise_sweep(tQuiet - .05, 1.1, 3000, 500, .08, 1.5)
    for i in range(4):
        pluck(['E6', 'G#6', 'B6', 'E7'][i], tEvery - .1 + i * .16, .035, .9, pan=(i - 1.5) * .4, bell=True)
    noise_sweep(tAsk - .2, 1.3, 400, 6000, .22, 1.3)
    noise_sweep(tEnd - .6, 1.6, 300, 6000, .16, 1.3)
    for i, n_ in enumerate(['A5', 'E6', 'C#6', 'A6']):
        pluck(n_, tEnd + i * .09, .07, 3.2, pan=(i - 1.5) * .3, bell=True)
    boom(tEnd - .02, .25, 80, 40, 2)
    pad(['A3', 'E4', 'B4', 'C#5', 'E5'], tEnd, DUR - .6, gain=.08, attack=.3, release=1.6, lp=3600)

# ---------------------------------------------------------------- mix
music = np.stack([L, R])
music = np.stack([reverb(music[0], seed=1), reverb(music[1], seed=2)])

with tempfile.TemporaryDirectory() as d:
    raw = Path(d) / 'vo.wav'
    # Voice chain: rumble cut, gentle presence lift, light compression.
    subprocess.run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-i', str(HERE / 'voice' / f'{name}.mp3'),
                    '-af', 'highpass=f=75,equalizer=f=3200:t=q:w=1:g=2,equalizer=f=220:t=q:w=1:g=-1.5,'
                           'acompressor=threshold=-20dB:ratio=2.5:attack=8:release=120:makeup=2',
                    '-ac', '1', '-ar', str(SR), '-f', 'f32le', str(raw)], check=True)
    voice = np.fromfile(raw, dtype='<f4').astype(float)
v = np.zeros(N)
i0 = int(VO['offset'] * SR)
v[i0:i0 + len(voice)] = voice[:N - i0]
# A touch of room on the voice so it sits in the score.
v = reverb(v, 1.2, .07, 9)

# Duck the music under speech.
envv = np.abs(v)
envv = signal.sosfilt(signal.butter(1, 6, 'low', fs=SR, output='sos'), envv)
envv /= envv.max()
duck = 1 - .55 * np.clip(envv * 4, 0, 1)
duck = signal.sosfiltfilt(signal.butter(1, 3, 'low', fs=SR, output='sos'), duck)
music *= duck

# Set the music level against the voice, measured above 150 Hz (closer to what the ear hears).
speech = envv > .08
hp = signal.butter(2, 150, 'high', fs=SR, output='sos')
rms = lambda x: 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-12)
gap = rms(signal.sosfilt(hp, v)[speech]) - rms(signal.sosfilt(hp, music[0])[speech])
music *= 10 ** ((gap - 12) / 20)
print(f'{name}: music set 12 dB under the voice (was {gap:.1f} dB)')
mix = music + np.stack([v, v])
fade = np.clip((DUR - np.arange(N) / SR) / .5, 0, 1)
mix *= fade
mix /= np.abs(mix).max() / .7

with tempfile.TemporaryDirectory() as d:
    pre = Path(d) / 'pre.wav'
    import wave
    with wave.open(str(pre), 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((mix.T * 32767).astype('<i2').tobytes())
    meas = subprocess.run([FFMPEG, '-hide_banner', '-i', str(pre), '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-'],
                          capture_output=True, text=True).stderr
    m = json.loads(meas[meas.rindex('{'):meas.rindex('}') + 1])
    subprocess.run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-y', '-i', str(pre), '-af',
                    f"loudnorm=I=-14:TP=-1:LRA=11:measured_I={m['input_i']}:measured_TP={m['input_tp']}:"
                    f"measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true",
                    '-ar', str(SR), out_path], check=True)
print(f'{name}: mixed {DUR:.1f}s, input {m["input_i"]} LUFS -> -14 LUFS')
