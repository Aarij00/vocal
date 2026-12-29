# Vocal

Press **Option+R** and hear Claude Code's last reply, read aloud on your Mac.

Ordinary sentences are read as Claude wrote them. Code, tables, diffs and stack traces are explained the way a colleague would tell you, so you can follow a reply with your eyes closed.

## Install

You need a Mac with Apple silicon and macOS 14 or later, Claude Code 2.1.358 or later in a terminal, and Apple's command line tools (`xcode-select --install`).

In Claude Code:

```
/plugin install vocal --marketplace Aarij00/vocal
```

Then, once:

```
/vocal-setup
```

This builds a small background program, which takes about a minute, starts it and downloads a natural voice (about 220 MB). The download takes about a minute and a half, and Speak works once the voice is ready. You can keep working meanwhile: a line by the prompt shows the progress, and a message says when it is ready. If the voice cannot be set up, it says why; run `/vocal-setup` again to retry.

## Use

| Keys | What they do |
|---|---|
| Option+R | Read the last reply, pause, resume |
| Option+X | Stop |
| Option+< and Option+> | Back and forward one sentence |
| Option+Down and Option+Up | Slower and faster |

The `<` and `>` shortcuts are the comma and period keys, with or without Shift. The shortcuts work in any app. With several Claude Code tabs open, Option+R reads the one you are in, and each tab remembers where it was paused.

Nothing is read until you ask for it.

In fullscreen mode (`/tui fullscreen`), a yellow **Vocal** row sits under the last reply, and under an older one while you point at it. Press `⏵ Speak` to hear that reply; while it is read the row holds the player controls, each showing its name and shortcut when you point at it, and the sentence being read is highlighted. In the other display mode there is no row, so use the shortcuts.

You can change the shortcuts and the starting speed with `/plugin`, in the settings of Vocal. `/vocal-check` shows what is working and what is missing.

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
/plugin uninstall vocal
rm -rf ~/.claude/plugins/data/vocal-* ~/.vocal
```

The background program stops within 30 minutes, or at once with `pkill -x vocal`.

## Credits

[Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0) and [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) (MIT) make the voice. They are downloaded during setup and are not part of this repository, as is [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (GPL-3.0), which kokoro-onnx uses for pronunciation.

## License

[MIT](LICENSE)
