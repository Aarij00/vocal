

https://github.com/user-attachments/assets/6c7ee4b8-92d9-4b22-8ffd-1aa81daa8b61

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo-light.svg" height="72" alt="Vocal">
  </picture>
</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FFD23F" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B-black?logo=apple" alt="macOS 14 or later">
  <img src="https://img.shields.io/badge/Apple_silicon-only-555" alt="Apple silicon only">
  <img src="https://img.shields.io/badge/Claude_Code-2.1.358%2B-D97757" alt="Claude Code 2.1.358 or later">
</p>

<p align="center"><strong>Hear Claude Code's replies read aloud on your Mac. Code is explained, not spelled out.</strong></p>

<p align="center">
  <img src="assets/demo.gif" width="760" alt="Speak is pressed under a reply about a crash. Each sentence is highlighted as it is read. Then the stack trace and the code change are explained in words.">
</p>

Press **Option+R** and hear Claude Code's last reply, or turn on autospeak and hear every one. Ordinary sentences are read as Claude wrote them. Code, tables, diffs and stack traces are explained the way a colleague would tell you, so you can follow a reply with your eyes closed.

## Install

Paste this into Claude Code in a terminal:

```
Set up Vocal for me: https://github.com/Aarij00/vocal
```

Claude checks your Mac, asks before it installs anything, and says when Vocal is ready.

You need a Mac with Apple silicon and macOS 14 or later, Claude Code 2.1.358 or later in a terminal, and Apple's command line tools (`xcode-select --install`).

### Or do it yourself

In Claude Code:

```
/plugin install vocal --marketplace Aarij00/vocal
```

Confirm when it asks, and choose "Install for you". Then, once:

```
/vocal-setup
```

This builds a small background program, starts it and downloads a natural voice (about 220 MB). Together that takes about two minutes, and Speak works once it is done. You can keep working meanwhile: a line by the prompt shows the progress, and a message says when it is ready. If the voice cannot be set up, it says why; run `/vocal-setup` again to retry.

The Vocal row and the highlighting need fullscreen mode (`/tui fullscreen`). Classic mode has the shortcuts only.

Claude Code may warn that a hook could approve or rewrite tool calls. It says this about any plugin of this kind, because it does not check what the code does. Vocal has no hook on tool calls or permissions; everything it hooks into is in [register.tsx](plugin/hooks/register.tsx) and [rows.tsx](plugin/hooks/rows.tsx).

## Use

| Keys | What they do |
|---|---|
| Option+R | Read the last reply, pause, resume |
| Option+X | Stop |
| Option+< and Option+> | Back and forward one sentence |
| Option+Down and Option+Up | Slower and faster |

The `<` and `>` shortcuts are the comma and period keys, with or without Shift. The shortcuts work in any app. With several Claude Code tabs open, Option+R reads the one you are in, and each tab remembers where it was paused.

Nothing is read until you ask for it, unless you turn on autospeak.

A yellow **Vocal** row sits under the last reply, and under an older one while you point at it. Press `⏵ Speak` to hear that reply; while it is read the row holds the player controls, each showing its name and shortcut when you point at it, and the sentence being read is highlighted.

### Autospeak

`/vocal-autospeak on` reads each new reply aloud as soon as it is finished, also while you are in another window. It counts for the session you type it in, until you close that session or type `/vocal-autospeak off`. It never talks over another session that is being read.

### Settings

You can change the shortcuts and the starting speed with `/plugin`, in the settings of Vocal. `/vocal-check` shows what is working and what is missing.

## What you hear

<p align="center">
  <img src="assets/code-and-speech.png" width="700" alt="On screen: a stack trace. Vocal says: The error was a type error: it could not read the country property of something undefined. It happened in the shipping cost calculation, which was called from creating an order.">
</p>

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

## Update

Updates are not automatic. In a shell:

```
claude plugin update vocal@vocal
```

Then start a new session. If Vocal then says it needs setup, run `/vocal-setup`.

## Uninstall

Close your Claude Code sessions. Then, in a shell:

```
claude plugin uninstall vocal@vocal
claude plugin marketplace remove vocal
rm -rf ~/.claude/plugins/data/vocal-vocal ~/.claude/plugins/cache/vocal ~/.vocal
pkill -x vocal
```

The last line stops the background program, if it is still running.

## Credits

[Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0) and [kokoro-onnx](https://github.com/thewh1teagle/kokoro-onnx) (MIT) make the voice. They are downloaded during setup and are not part of this repository, as is [eSpeak NG](https://github.com/espeak-ng/espeak-ng) (GPL-3.0), which kokoro-onnx uses for pronunciation.

## License

[MIT](LICENSE)

## For Claude

Follow these steps when someone asks you to set up Vocal.

1. Check that your shell runs on the user's own Mac. In a remote or cloud session, or on another system, stop and say that Vocal cannot be set up from there.
2. Tell the user what will be installed: the plugin, a small background program built on this Mac, and a voice of about 220 MB. It all goes under `~/.claude/plugins`, except a `vocal` entry in Claude Code's settings and a small `~/.vocal` folder. Get one yes before installing.
3. Install the plugin:

   ```
   claude plugin install vocal --marketplace Aarij00/vocal
   ```

   If it says Vocal is already installed, update it:

   ```
   claude plugin update vocal@vocal
   ```

4. Find the installed copy. In the output of this command, take `installPath` of the entry whose `id` is `vocal@vocal`, and use it in place of `INSTALL_PATH` below:

   ```
   claude plugin list --json
   ```

5. Check the Mac. This changes nothing:

   ```
   /bin/bash "INSTALL_PATH/setup.sh" check
   ```

6. If Apple's command line tools are missing, ask the user before you run `xcode-select --install`. It opens a macOS window. Wait until the user says it has finished, then check again. If anything else is missing, stop and tell the user.
7. Set up. It takes about two minutes, so give it a 10 minute timeout or run it in the background:

   ```
   /bin/bash "INSTALL_PATH/setup.sh"
   ```

   If it prints a line that starts with `error:`, tell the user what it says. Running it again is safe.
8. Tell the user to open a new session or type `/reload-plugins`, that Option+R reads the last reply, and that `/tui fullscreen` shows the Vocal row.
