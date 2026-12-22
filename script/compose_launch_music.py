"""Make the launch sound. It is synthesized here, so Breezer owns every part of it.

One sound that keeps evolving, with no notes struck and no beat. Loose voices drift
in the wind, lean toward each other as the orb gathers, open out as it opens into the
window, then change color slowly and thin back into air. The crest sits on BEATS.burst
to BEATS.open in features/ai/extension/launch.js; change them together.

    python3 -m venv /tmp/music && /tmp/music/bin/pip install numpy soundfile
    /tmp/music/bin/python script/compose_launch_music.py features/ai/extension/launch.mp3
"""
import sys

import numpy as np
import soundfile

RATE = 48000
LENGTH = 19.0
N = int(RATE * LENGTH)
T = np.arange(N) / RATE
rng = np.random.default_rng(1410)
dry, wet = np.zeros((N, 2)), np.zeros((N, 2))


def curve(points):
    """A smooth line through (seconds, value) points: no corners, so no audible edges."""
    t, v = (np.array(x, float) for x in zip(*points))
    grid = np.linspace(0, LENGTH, 1901)
    line = np.interp(grid, t, v)
    pad = 60
    kernel = np.hanning(2 * pad + 1)
    line = np.convolve(np.pad(line, pad, mode='edge'), kernel / kernel.sum(), 'valid')
    return np.interp(T, grid, line)


def drift(speed, depth):
    """A slow wander around zero."""
    knots = np.arange(0, LENGTH + 2 / speed, 1 / speed) + rng.uniform(0, 1 / speed)
    return curve(list(zip(knots - 1 / speed, rng.normal(0, depth, len(knots)))))


def hz(note):
    name, octave = note[:-1], int(note[-1])
    return 440 * 2 ** ((dict(C=-9, D=-7, E=-5, F=-4, G=-2, A=0, B=2)[name[0]] + name.count('#')) / 12 + octave - 4)


def place(sound, pan, gain, send):
    """`pan` and `gain` may both move."""
    angle = (np.clip(pan, -1, 1) + 1) * np.pi / 4
    both = np.stack([sound * np.cos(angle), sound * np.sin(angle)], 1) * np.reshape(gain, (-1, 1))
    dry[:] += both
    wet[:] += both * send


# How open the sound is: 0 closed and dark, 1 at the crest.
OPEN = curve([(0, .05), (1.2, .12), (2.8, .3), (4.1, 1), (5.2, .86), (7, .62), (9.5, .42), (13, .24), (19, .06)])
LOUD = curve([(0, 0), (.9, .16), (2.4, .4), (3.1, .56), (4.15, 1), (5.4, .92), (7.5, .74), (10, .54), (13, .32), (16, .13), (18.4, 0), (19, 0)])

# Each voice wanders near one pitch, settles into the open chord, then slides a step
# or stays for the second color. Middle column: where it lives when the orb opens.
VOICES = [
    # before,  open,  after, level, first heard
    ('A2', 'D2', 'G1', .95, 1.6), ('D3', 'D3', 'G2', .85, 0), ('A3', 'A3', 'D3', .8, 0), ('B3', 'A3', 'B3', .6, .4),
    ('D4', 'D4', 'D4', .72, .2), ('G4', 'F#4', 'F#4', .7, .5), ('F#4', 'E4', 'E4', .46, .9), ('A4', 'A4', 'G4', .6, .3),
    ('D4', 'D5', 'B4', .5, 1.3), ('E5', 'E5', 'D5', .4, .8), ('G4', 'F#5', 'F#5', .4, 1.7), ('B4', 'A5', 'A5', .3, 2.0),
    ('A5', 'D6', 'B5', .2, 2.3), ('E5', 'E6', 'D6', .15, 2.6), ('D5', 'F#6', 'F#6', .1, 2.8),
]
for index, (before, opened, after, level, heard) in enumerate(VOICES):
    for player in range(4):
        loose = rng.normal(0, .55)                     # semitones away while the wind is loose
        path = [(0, np.log2(hz(before)) + loose / 12), (1.5, np.log2(hz(before)) - loose / 30),
                (2.7 + rng.uniform(-.2, .2), np.log2(hz(before))), (4.1 + rng.uniform(-.15, .25), np.log2(hz(opened))),
                (6.2 + rng.uniform(-.5, .5), np.log2(hz(opened))), (8.8 + rng.uniform(-.8, .9), np.log2(hz(after))), (19, np.log2(hz(after)))]
        pitch = curve(path) + (drift(.7, 3.2) + rng.normal(0, 4.5)) / 1200
        f = 2 ** pitch
        phase = 2 * np.pi * np.cumsum(f) / RATE
        shine = 180 + 1500 * OPEN ** 1.3                # how far up the harmonics reach
        sound = np.zeros(N)
        for h in range(1, 9):
            if h * f.min() > 7000:
                break
            sound += np.sin(h * phase + rng.uniform(0, 6.3)) * h ** -.85 * np.exp(-(h - 1) * f / shine)
        swell = curve([(0, 0), (heard, 0), (heard + 2.2, 1), (19, 1)]) * np.exp(drift(.45, .32))
        place(sound, rng.uniform(-.75, .75) + drift(.25, .25), level * swell * .055, .95)

# Air: wind moving through the sound, brightest as the orb opens and last to leave.
size, hop = 4096, 512
window = np.hanning(size)
bins = np.fft.rfftfreq(size, 1 / RATE) + 1
centre = 420 + 2600 * curve([(0, .06), (2, .3), (3.9, 1), (6, .5), (10, .25), (19, .12)])
breath = curve([(0, .1), (.8, .5), (2.8, .85), (3.9, 1.05), (5.5, .5), (9, .3), (14, .26), (17, .1), (18.6, 0), (19, 0)]) * np.exp(drift(.8, .22))
air = np.zeros((N + size, 2))
for a in range(0, N, hop):
    color = np.exp(-.5 * (np.log2(bins / centre[a]) / .75) ** 2)
    for side in (0, 1):
        grain = np.fft.irfft(np.fft.rfft(rng.normal(0, 1, size)) * color)
        air[a:a + size, side] += grain / (np.sqrt(np.mean(grain ** 2)) + 1e-9) * window * breath[a]
dry += air[:N] * .011
wet += air[:N] * .02

# A floor under the crest that swells in rather than landing.
deep = 2 ** curve([(0, np.log2(hz('D1'))), (6.5, np.log2(hz('D1'))), (9, np.log2(hz('G1'))), (19, np.log2(hz('G1')))])
place(np.sin(2 * np.pi * np.cumsum(deep) / RATE) + .35 * np.sin(4 * np.pi * np.cumsum(deep) / RATE), 0 * T,
      .17 * curve([(0, 0), (2.2, .06), (4.3, 1), (6, .8), (10, .45), (15, .1), (18, 0), (19, 0)]), .1)

# The hall: long, soft and darker with time.
n = int(6.5 * RATE)
t = np.arange(n) / RATE
hall = np.zeros((n, 2))
noise = np.fft.rfft(rng.normal(0, 1, (n, 2)), axis=0)
f = np.fft.rfftfreq(n, 1 / RATE)[:, None] + 1
for low, high, life in ((80, 450, 2.1), (450, 2000, 1.8), (2000, 7000, 1.0)):
    hall += np.fft.irfft(noise / (1 + (f / high) ** 4) * (1 - 1 / (1 + (f / low) ** 4)), n, axis=0) * np.exp(-t / life * 1.5)[:, None]
hall *= (1 - np.exp(-t / .06))[:, None]
hall /= np.sqrt((hall ** 2).sum(0))
room = np.fft.irfft(np.fft.rfft(wet, N + n, axis=0) * np.fft.rfft(hall, N + n, axis=0), N + n, axis=0)[:N]

mix = (dry * .55 + room) * LOUD[:, None]
mix = np.tanh(mix / np.abs(mix).max() * 1.25)
mix *= .8 / np.abs(mix).max()
options = {'format': 'MP3', 'subtype': 'MPEG_LAYER_III', 'bitrate_mode': 'VARIABLE', 'compression_level': .45} if sys.argv[1].endswith('.mp3') else {}
soundfile.write(sys.argv[1], mix.astype(np.float32), RATE, **options)
