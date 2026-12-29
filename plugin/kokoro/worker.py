"""Turns text into speech with Kokoro, as a process that stays loaded.

Requests are JSON lines on stdin:
    {"id": 1, "text": "...", "voice": "af_heart"}
    {"cancel": 1}
A new request ends any earlier one. The process exits when stdin closes.

stdout carries one JSON line per message. A line with "samples" is followed by
that many little-endian float32 mono samples:
    {"ready": true, "rate": 24000}
    {"id": 1, "samples": 48000}
    {"id": 1, "done": true}
    {"id": 1, "error": "..."}
"""

import argparse
import json
import os
import queue
import re
import sys
import threading

import numpy as np
import onnxruntime as rt
from kokoro_onnx import SAMPLE_RATE, Kokoro

# A mark only ends a piece when a space follows it, so "1:00", "$1,249.99" and
# "client.ts" stay whole.
SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
CLAUSE_END = re.compile(r"(?<=[,;:])\s+")
SENTENCE_PAUSE = 0.25
CLAUSE_PAUSE = 0.1
# Memory grows with the length of what is generated at once.
MAX_WORDS = 30
# A first piece shorter than this sounds clipped on its own.
MIN_FIRST_WORDS = 3


def _money(match):
    dollars, cents = match[1].replace(",", ""), match[2]
    words = f"{dollars} dollar" + ("" if dollars == "1" else "s")
    if cents and cents != "00":
        words += f" and {int(cents)} cent" + ("" if int(cents) == 1 else "s")
    return words


def _time(match):
    hour, minute = match[1], match[2]
    if minute == "00":
        return hour if match[3] else f"{hour} o'clock"
    return f"{hour} {'oh ' + minute[1] if minute[0] == '0' else minute}"


def normalize(text):
    """Writes out what Kokoro's espeak front end reads wrongly."""
    # A magnitude after the amount ("$5 million") is left alone.
    text = re.sub(
        r"\$(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d\d))?(?![\d,]*\d|\.\d|[KMBkmb]\b| (?:thousand|million|billion))",
        _money,
        text,
    )
    text = re.sub(r"\b([01]?\d|2[0-3]):([0-5]\d)\b(?!:)(?=(\s*[AaPp]\.?[Mm]\b)?)", _time, text)
    text = re.sub(
        r"\bv(\d+(?:\.\d+)+)\b", lambda m: "version " + m[1].replace(".", " point "), text
    )
    # A file name: "client.ts" is "client dot T S".
    return re.sub(
        r"\b(\w+)\.(ts|tsx|js|jsx|py|md|sh|rs|go|yml)\b",
        lambda m: f"{m[1]} dot {' '.join(m[2].upper())}",
        text,
    )


def shorten(part, pause):
    """Cuts a long sentence near its middle, at a mark if there is one."""
    words = part.split()
    if len(words) <= MAX_WORDS:
        return [(part, pause)]
    cuts = [i for i in range(1, len(words)) if words[i - 1][-1] in ",;:"] or range(1, len(words))
    cut = min(cuts, key=lambda i: abs(i - len(words) / 2))
    head, tail = " ".join(words[:cut]), " ".join(words[cut:])
    return shorten(head, CLAUSE_PAUSE) + shorten(tail, pause)


def pieces(text, split_first):
    """The parts to generate one after another, each with the silence after it."""
    # A part with no letter or digit has nothing to say and the model rejects it.
    parts = [(s, SENTENCE_PAUSE) for s in SENTENCE_END.split(text.strip()) if any(c.isalnum() for c in s)]
    if split_first and parts:
        first = parts[0][0]
        for mark in CLAUSE_END.finditer(first):
            head, tail = first[: mark.start()], first[mark.end() :]
            if len(head.split()) >= MIN_FIRST_WORDS and tail:
                parts[0:1] = [(head, CLAUSE_PAUSE), (tail, SENTENCE_PAUSE)]
                break
    return [piece for part in parts for piece in shorten(*part)]


def load(model, voices, threads):
    options = rt.SessionOptions()
    options.intra_op_num_threads = threads
    # Idle threads would otherwise busy-wait between requests.
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    # The arena keeps the memory of the longest sentence so far for good.
    options.enable_cpu_mem_arena = False
    provider = os.environ.get("ONNX_PROVIDER", "CPUExecutionProvider")
    session = rt.InferenceSession(model, options, providers=[provider])
    return Kokoro.from_session(session, voices)


def read_requests(requests, latest):
    for line in sys.stdin:
        try:
            message = json.loads(line)
            if "cancel" in message:
                if latest[0] == message["cancel"]:
                    latest[0] = None
                continue
            latest[0] = message["id"]
            requests.put(message)
        except (ValueError, KeyError, TypeError):
            print("ignored a request that could not be read", file=sys.stderr)
    latest[0] = None
    requests.put(None)


def send(out, message, samples=b""):
    out.write(json.dumps(message).encode() + b"\n" + samples)
    out.flush()


def main():
    # macOS keeps large freed blocks for reuse, which leaves hundreds of MB held
    # after each sentence. The setting is only read when a process starts.
    if os.environ.get("MallocLargeCache") != "0":
        os.environ["MallocLargeCache"] = "0"
        os.execv(sys.executable, [sys.executable, *sys.argv])

    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--voices", required=True)
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--no-split-first", action="store_true")
    args = parser.parse_args()

    # Keep stdout for the protocol; anything a library prints goes to stderr.
    out = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)

    kokoro = load(args.model, args.voices, args.threads)
    # The first generation is slower than the rest, so spend it here.
    kokoro.create("Ready.", voice="af_heart")
    send(out, {"ready": True, "rate": SAMPLE_RATE})

    requests, latest = queue.Queue(), [None]
    threading.Thread(target=read_requests, args=(requests, latest), daemon=True).start()
    while (request := requests.get()) is not None:
        ident = request["id"]
        try:
            voice = request.get("voice", "af_heart")
            lang = "en-gb" if voice.startswith("b") else "en-us"
            for text, pause in pieces(normalize(request["text"]), not args.no_split_first):
                if latest[0] != ident:
                    break
                audio, _ = kokoro.create(text, voice=voice, lang=lang)
                silence = np.zeros(int(pause * SAMPLE_RATE), dtype=np.float32)
                audio = np.concatenate([audio.astype(np.float32), silence])
                if latest[0] == ident:
                    send(out, {"id": ident, "samples": len(audio)}, audio.astype("<f4").tobytes())
            else:
                send(out, {"id": ident, "done": True})
        except Exception as error:  # One bad text must not end the process.
            send(out, {"id": ident, "error": f"{type(error).__name__}: {error}"})


if __name__ == "__main__":
    main()
