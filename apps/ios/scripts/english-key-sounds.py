#!/usr/bin/env python3
"""Cut the eight Mechvibes Electron v2.3.6 Cherry MX packs into per-key clips.

Usage: english-key-sounds.py <Mechvibes src/audio> <output directory>

Requires ffmpeg. Writes 44.1 kHz mono 16-bit WAVs and english-keys.json.
Encode the WAVs with oggenc -q 8 for desktop and ffmpeg -c:a alac for iOS CAF.
"""
import json
import os
import struct
import subprocess
import sys

RATE = 44100
# Keep clip order compatible with the original web key-code index.
NAMES = {8: "back", 13: "enter", 32: "space", 186: ";", 188: ",", 190: ".", 191: "/", 219: "[", 220: "\\", 221: "]", 222: "'"}
NAMES.update({65 + i: chr(97 + i) for i in range(26)})
MAX_SECONDS = 0.3
# Upstream uses scan codes and may have separate "-up" entries. Use key-down sounds.
SCAN_TO_WEB = {14: 8, 28: 13, 57: 32, 39: 186, 51: 188, 52: 190, 53: 191,
               26: 219, 43: 220, 27: 221, 40: 222}
for start, row in [(16, "qwertyuiop"), (30, "asdfghjkl"), (44, "zxcvbnm")]:
    SCAN_TO_WEB.update({start + i: ord(letter.upper()) for i, letter in enumerate(row)})


def decode(path):
    cmd = ["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    return list(struct.unpack(f"<{len(raw) // 4}f", raw))


def trim(x):
    """The click: from just before it starts to where it has died away, faded out."""
    if not x:
        return x
    peak = max(abs(v) for v in x) or 1
    first = next(i for i, v in enumerate(x) if abs(v) > peak * 0.05)
    win = int(RATE * 0.005)
    last = first
    for i in range(first, len(x), win):
        chunk = x[i:i + win]
        if max(abs(v) for v in chunk) > peak * 0.02:
            last = i + len(chunk)
    start = max(0, first - int(RATE * 0.002))
    end = min(len(x), last, start + int(RATE * MAX_SECONDS))
    out = x[start:end]
    fade = min(len(out), int(RATE * 0.008))
    for k in range(fade):
        out[len(out) - fade + k] *= 1 - (k + 1) / fade
    return out


def pack(root, name):
    config_path = os.path.join(root, name, "config.json")
    with open(config_path) as f:
        config = json.load(f)
    if "sound" not in config:
        raise SystemExit(f'{config_path}: missing required "sound" field')
    whole = decode(os.path.join(root, name, config["sound"]))
    clips, by_source, keys = [], {}, {}
    for scan, web in sorted(SCAN_TO_WEB.items(), key=lambda item: item[1]):
        source = config["defines"].get(str(scan))
        if source is None:
            continue
        start, length = source
        source_key = (start, length)
        if source_key not in by_source:
            a = int(start * RATE / 1000)
            by_source[source_key] = len(clips)
            clips.append(trim(whole[a:a + int(length * RATE / 1000)]))
        keys[NAMES[web]] = by_source[source_key]
    letters = [keys[chr(97 + i)] for i in range(26) if chr(97 + i) in keys]
    for key in ("back", "enter", "space"):
        keys.setdefault(key, letters[0])
    return clips, keys


def main():
    root, out = sys.argv[1:]
    os.makedirs(out, exist_ok=True)
    index = {}
    for switch in ("black", "blue", "brown", "red"):
        for material in ("abs", "pbt"):
            name = f"cherrymx-{switch}-{material}"
            clips, keys = pack(root, name)
            frames, spans = [], []
            for c in clips:
                spans.append([len(frames), len(c)])
                frames += c
            pcm = struct.pack(f"<{len(frames)}h", *(max(-32768, min(32767, round(v * 32767))) for v in frames))
            header = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack(
                "<IHHIIHH", 16, 1, 1, RATE, RATE * 2, 2, 16) + b"data" + struct.pack("<I", len(pcm))
            with open(os.path.join(out, f"keys-{name}.wav"), "wb") as f:
                f.write(header + pcm)
            index[name] = {"clips": spans, "keys": keys}
            print(f"{name}: {len(clips)} clips, {len(frames) / RATE:.2f}s, {len(pcm) // 1024} KB")
    with open(os.path.join(out, "english-keys.json"), "w") as f:
        json.dump(index, f, separators=(",", ":"), sort_keys=True)
        f.write("\n")


if __name__ == "__main__":
    main()
