"""Turns text into speech with Kokoro, as a process that stays loaded.

Requests are JSON lines on stdin:
    {"id": 1, "text": "..."}
    {"cancel": 1}
A new request ends any earlier one. The process exits when stdin closes.

stdout carries one JSON line per message. A line with "samples" is followed by
that many little-endian float32 mono samples, and "rest" is the part of the text
they and the ones before them do not cover:
    {"ready": true, "rate": 24000}
    {"id": 1, "samples": 48000, "rest": "..."}
    {"id": 1, "done": true}          also the answer to a cancelled request
    {"id": 1, "error": "..."}

The model and voices are in models/ next to this file.
"""

import json
import os
import queue
import re
import sys
import threading

# onnxruntime sends usage data to Microsoft and keeps a device identifier in the
# user's Library unless this is set before it is imported.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"

import numpy as np
import onnxruntime as rt
from kokoro_onnx import SAMPLE_RATE, Kokoro

FOLDER = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(FOLDER, "models", "kokoro-v1.0.int8.onnx")
VOICES = os.path.join(FOLDER, "models", "voices-v1.0.bin")
VOICE = "af_heart"
THREADS = 4

# A mark only ends a piece when a space follows it, so "1:00" and "client.ts"
# stay whole.
SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
CLAUSE_END = re.compile(r"(?<=[,;:])\s+")
SENTENCE_PAUSE = 0.25
CLAUSE_PAUSE = 0.1
# Memory grows with the length of what is generated at once.
MAX_WORDS = 30
# A first piece shorter than this sounds clipped on its own.
MIN_FIRST_WORDS = 3


def shorten(part, pause):
    """Cuts a long sentence near its middle, at a mark if there is one."""
    words = part.split()
    if len(words) <= MAX_WORDS:
        return [(part, pause)]
    cuts = [i for i in range(1, len(words)) if words[i - 1][-1] in ",;:"] or range(1, len(words))
    cut = min(cuts, key=lambda i: abs(i - len(words) / 2))
    head, tail = " ".join(words[:cut]), " ".join(words[cut:])
    return shorten(head, CLAUSE_PAUSE) + shorten(tail, pause)


def pieces(text):
    """The parts to generate one after another, each with the silence after it."""
    # A part with no letter or digit has nothing to say and the model rejects it.
    parts = [(s, SENTENCE_PAUSE) for s in SENTENCE_END.split(text.strip()) if any(c.isalnum() for c in s)]
    # The first clause on its own, so that sound starts sooner.
    if parts:
        first = parts[0][0]
        for mark in CLAUSE_END.finditer(first):
            head, tail = first[: mark.start()], first[mark.end() :]
            if len(head.split()) >= MIN_FIRST_WORDS and tail:
                parts[0:1] = [(head, CLAUSE_PAUSE), (tail, SENTENCE_PAUSE)]
                break
    return [piece for part in parts for piece in shorten(*part)]


class Session:
    """The model's session, run with the options of the request being made, so
    that cancelling a request also stops the inference it is in."""

    def __init__(self, session):
        self.session, self.options = session, None

    def run(self, outputs, inputs):
        return self.session.run(outputs, inputs, self.options)

    def __getattr__(self, name):
        return getattr(self.session, name)


def load():
    options = rt.SessionOptions()
    options.intra_op_num_threads = THREADS
    # Idle threads would otherwise busy-wait between requests.
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    # The arena keeps the memory of the longest sentence so far for good.
    options.enable_cpu_mem_arena = False
    # A cancelled inference would otherwise be logged as an error.
    options.log_severity_level = 4
    session = Session(rt.InferenceSession(MODEL, options, providers=["CPUExecutionProvider"]))
    return session, Kokoro.from_session(session, VOICES)


def read_requests(requests):
    """Reads on its own thread, so that a cancel is seen during an inference."""
    ident = options = None
    for line in sys.stdin:
        try:
            message = json.loads(line)
            if options and ("id" in message or message["cancel"] == ident):
                options.terminate = True
            if "id" in message:
                ident, options = message["id"], rt.RunOptions()
                requests.put((ident, message["text"], options))
        except (ValueError, KeyError, TypeError):
            print("ignored a request that could not be read", file=sys.stderr)
    if options:
        options.terminate = True
    requests.put(None)


def send(out, message, samples=b""):
    out.write(json.dumps(message).encode() + b"\n" + samples)
    out.flush()


def main():
    # macOS keeps large freed blocks for reuse, which leaves hundreds of MB held
    # after each sentence. The setting is only read when a process starts.
    if os.environ.get("MallocLargeCache") != "0":
        os.environ["MallocLargeCache"] = "0"
        os.execv(sys.executable, [sys.executable, *sys.orig_argv[1:]])

    # Keep stdout for the protocol; anything a library prints goes to stderr.
    out = os.fdopen(os.dup(1), "wb")
    os.dup2(2, 1)

    # Started before loading, so that stdin closing is never missed.
    requests = queue.Queue()
    threading.Thread(target=read_requests, args=(requests,), daemon=True).start()

    session, kokoro = load()
    # The first generation is slower than the rest, so spend it here.
    kokoro.create("Ready.", voice=VOICE)
    send(out, {"ready": True, "rate": SAMPLE_RATE})

    while (request := requests.get()) is not None:
        ident, text, session.options = request
        try:
            parts = pieces(text)
            for index, (part, pause) in enumerate(parts):
                if session.options.terminate:
                    break
                audio, _ = kokoro.create(part, voice=VOICE, lang="en-us")
                silence = np.zeros(int(pause * SAMPLE_RATE), dtype=np.float32)
                audio = np.concatenate([audio.astype(np.float32), silence])
                if not session.options.terminate:
                    rest = " ".join(p for p, _ in parts[index + 1 :])
                    send(out, {"id": ident, "samples": len(audio), "rest": rest}, audio.astype("<f4").tobytes())
        except Exception as error:  # One bad text must not end the process.
            if not session.options.terminate:
                send(out, {"id": ident, "error": f"{type(error).__name__}: {error}"})
                continue
        send(out, {"id": ident, "done": True})


if __name__ == "__main__":
    main()
