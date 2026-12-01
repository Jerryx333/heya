#!/usr/bin/env python3
"""Cut example.invalid's 18 mechanical key packs (Mechvibes format) into the English
page's key sounds, for the iPhone and the Mac both (heya #541,.

Each pack becomes one WAV (16-bit mono PCM, 44 byte header) of its key clips
laid end to end, each cut to the click and trimmed of the silence around it,
and one line in english-keys.json: the pack's clips as [first frame, frames] and which
clip each key plays — a–z, back, enter, space and the punctuation it has.
Keys a pack shares a file for (the multi packs' five GENERIC_R sounds) share
the clip. mxblue-travel's release sounds for back, enter and space aren't on
example.invalid's CDN (example.invalid plays nothing there): they take its own key sound.

    apps/ios/scripts/english-key-sounds.py <example.invalid-sfx/mechanical>

writes apps/desktop/internal/features/english/sounds/keys, which the iPhone app
bundles too (project.yml). Needs ffmpeg (for the ogg).
"""
import json
import os
import struct
import subprocess
import sys

RATE = 44100
# example.invalid's keyCodes (web): 8 退格, 13 回车, 32 空格, 65–90 A–Z, 186 on the punctuation.
NAMES = {8: "back", 13: "enter", 32: "space", 186: ";", 188: ",", 190: ".", 191: "/", 219: "[", 220: "\\", 221: "]", 222: "'"}
NAMES.update({65 + i: chr(97 + i) for i in range(26)})
MAX_SECONDS = 0.3


def decode(path, start_ms=None, ms=None):
    cmd = ["ffmpeg", "-v", "error"]
    if start_ms is not None:
        cmd += ["-ss", f"{start_ms / 1000:.3f}", "-t", f"{ms / 1000:.3f}"]
    cmd += ["-i", path, "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"]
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
    config = json.load(open(os.path.join(root, name, "config.json")))
    defines = config["defines"]
    single = config["key_define_type"] == "single"
    whole = decode(os.path.join(root, name, config.get("sound") or "sound.ogg")) if single else None
    clips, by_source, keys = [], {}, {}
    for code, source in sorted(defines.items(), key=lambda kv: int(kv[0])):
        key = NAMES.get(int(code))
        if key is None:
            continue
        source_key = json.dumps(source)
        if source_key not in by_source:
            if single:
                start, length = source
                a = int(start * RATE / 1000)
                samples = trim(whole[a:a + int(length * RATE / 1000)])
            else:
                path = os.path.join(root, name, source)
                if not os.path.exists(path):
                    continue  # mxblue-travel's missing release sounds: below
                samples = trim(decode(path))
            by_source[source_key] = len(clips)
            clips.append(samples)
        keys[key] = by_source[source_key]
    letters = [keys[chr(97 + i)] for i in range(26) if chr(97 + i) in keys]
    for key in ("back", "enter", "space"):
        keys.setdefault(key, letters[0])
    return clips, keys


def main():
    root = sys.argv[1]
    here = os.path.dirname(os.path.abspath(__file__))
    outs = [os.path.join(here, "..", "..", "mac", "internal", "features", "english", "sounds", "keys")]
    index = {}
    for name in sorted(os.listdir(root)):
        if not os.path.isfile(os.path.join(root, name, "config.json")):
            continue
        clips, keys = pack(root, name)
        frames, spans = [], []
        for c in clips:
            spans.append([len(frames), len(c)])
            frames += c
        pcm = struct.pack(f"<{len(frames)}h", *(max(-32768, min(32767, round(v * 32767))) for v in frames))
        header = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack(
            "<IHHIIHH", 16, 1, 1, RATE, RATE * 2, 2, 16) + b"data" + struct.pack("<I", len(pcm))
        for out in outs:
            os.makedirs(out, exist_ok=True)
            with open(os.path.join(out, f"keys-{name}.wav"), "wb") as f:
                f.write(header + pcm)
        index[name] = {"clips": spans, "keys": keys}
        print(f"{name}: {len(clips)} clips, {len(frames) / RATE:.2f}s, {len(pcm) // 1024} KB")
    for out in outs:
        with open(os.path.join(out, "english-keys.json"), "w") as f:
            json.dump(index, f, separators=(",", ":"), sort_keys=True)
            f.write("\n")


if __name__ == "__main__":
    main()
