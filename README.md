# Speak It

Press **Option+R** and hear Claude Code's last reply, read aloud on your Mac.

Ordinary sentences are read as Claude wrote them. Code, tables, diffs and stack traces are explained the way a colleague would tell you, so you can follow a reply with your eyes closed.

## Install

You need a Mac with Apple silicon and macOS 14 or later, Claude Code 2.1.358 or later in a terminal, and Apple's command line tools (`xcode-select --install`).

In Claude Code:

```
/plugin install speak-it --marketplace Aarij00/speak-it
```

Then, once:

```
/speak-setup
```

This builds a small background program, which takes about a minute, starts it and downloads a natural voice (about 220 MB). You can keep working while the voice downloads: a line by the prompt shows its progress, and a message says when it is ready. Until then, replies are read in your Mac's own voice. If the voice cannot be set up, it says why; run `/speak-setup` again to retry.

## Use

| Keys | What they do |
|---|---|
| Option+R | Read the last reply, pause, resume |
| Option+X | Stop |
| Option+[ and Option+] | Back and forward one sentence |
| Option+- and Option+= | Slower and faster |

The shortcuts work in any app. With several Claude Code tabs open, Option+R reads the one you are in, and each tab remembers where it was paused.

Nothing is read until you ask for it.

A bar under the prompt does what the shortcuts do, for that session. It shows the play button and its shortcut and, while a reply is being read or is paused, the other controls and the speed. `hide` removes it from every session, and `/speak-bar` brings it back.

In fullscreen mode (`/tui fullscreen`), the sentence being read is highlighted, the bar can be clicked, and pointing at any reply, old or new, shows a `Read aloud` button under it, which pauses and resumes the reply being read. If the end of a long reply is scrolled out of view, the button also shows above the reply. In the other display mode the bar only shows the shortcuts.

You can change the shortcuts and the starting speed with `/plugin`, in the settings of Speak It. `/speak-check` shows what is working and what is missing.

## How it works

When Claude finishes a reply, the plugin asks Claude Haiku, through your own Claude Code session, to put it into words that make sense when heard. The background program turns those words into speech with [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), which runs on your Mac. If Haiku fails or takes too long, the original reply is read instead.

- **Privacy:** replies go only to Claude, the same way the rest of your session does. They are never written to disk or logs. No usage data is collected.

## Numbers

Measured on an M4 Mac with 16 GB, with replies of about 900 characters on average.

| | |
|---|---|
| Cost | about $0.33 per 1,000 replies at the API price of Haiku 5.5 (December 2026). On a Claude plan it counts toward your limits instead. |
| Start | Haiku's first words come in about half a second, and sound about 0.7 seconds after you press play. The rest streams in while you listen. |
| Memory | about 70 MB when idle and 200 to 500 MB while reading, with rare short peaks near 1 GB |
| Disk | about 350 MB, of which 220 MB is downloaded |

Every finished reply is sent to Haiku once, also when you do not play it, so that it is ready when you do. The model and its effort are fixed: Haiku at low effort is the fastest and cheapest, and Sonnet would cost about 20 times as much.

After 10 idle minutes the voice is unloaded, and 30 minutes after the last Claude Code session closes the program stops.

## Limits

- English only.
- Only Claude Code in a terminal on this Mac. The desktop app, VS Code panel and remote sessions are not supported.
- In tmux, turn on `focus-events` so that the right tab is read.

## Uninstall

```
/plugin uninstall speak-it
rm -rf ~/.claude/plugins/data/speak-it-* ~/.speak-it
```

The background program stops within 30 minutes, or at once with `pkill -x speak-it`.

## Credits

[Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0) and [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) (MIT) make the voice. They are downloaded during setup and are not part of this repository, as is [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (GPL-3.0), which kokoro-onnx uses for pronunciation.

## License

[MIT](LICENSE)
