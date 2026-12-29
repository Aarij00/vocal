#!/bin/bash
# Sets up Vocal. /vocal-setup runs this, and so can anyone in a shell.
#
#   setup.sh check                  changes nothing; says what this Mac lacks
#   setup.sh program <data folder>  builds the background program and puts it there
#   setup.sh [all [data folder]]    both, then downloads the voice
#
# It never installs Apple's tools. A failure prints why and exits with 1.
# Running it again reuses the voice that is already there.
set -u
# Only what macOS itself has, however this was started.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
root=$(cd "$(dirname "$0")" && pwd)

fail() {
  echo "error: $1"
  exit 1
}

check() {
  local version lacking=0
  version=$(sw_vers -productVersion)
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ]; then
    echo "Vocal needs a Mac with Apple silicon."
    lacking=1
  fi
  if [ "${version%%.*}" -lt 14 ]; then
    echo "Vocal needs macOS 14 or later. This Mac has $version."
    lacking=1
  fi
  # Asked in this order: without the tools, xcrun opens an install window.
  if ! { xcode-select --print-path && xcrun --find swift; } >/dev/null 2>&1; then
    echo "Apple's command line tools are needed and are not installed. Run \`xcode-select --install\`, then set up again."
    lacking=1
  fi
  [ $lacking = 0 ] && echo "This Mac has what Vocal needs: Apple silicon, macOS $version and Apple's command line tools."
  return $lacking
}

program() { # data folder
  local data=$1 output why bin version file
  local build=(xcrun swift build --configuration release --product vocal
    --package-path "$root/helper" --scratch-path "$data/build")
  # One setup at a time: they would share the build folder and the new files.
  mkdir -p "$data" && exec 9>"$data/lock" || fail "Cannot write to $data"
  if ! lockf -s -t 0 9; then
    echo "Waiting for another setup to finish"
    lockf 9
  fi
  if ! output=$("${build[@]}" 2>&1); then
    # Without the colors, which the compiler uses even here. Its own complaint
    # names a place in a file, and says more than the build's "a step failed".
    output=$(printf '%s\n' "$output" | sed $'s/\x1b\\[[0-9;]*m//g')
    why=$(printf '%s\n' "$output" | grep -m1 ':[0-9]*:[0-9]*: error:' || printf '%s\n' "$output" | grep -m1 'error:')
    why=${why#"$root/"}
    why=${why:0:300}
    fail "Vocal did not build. ${why:-Run \`swift build\` in $root/helper to see why.}"
  fi
  bin=$("${build[@]}" --show-bin-path 2>/dev/null) && version=$("$bin/vocal" --version) ||
    fail "Vocal was built but does not run."
  # The program is moved into place, because writing over a program that ran
  # stops macOS from running it again. Beside it go the files the program needs
  # to download the voice, moved into place too: an install may be running them.
  mkdir -p "$data/bin" "$data/voice" || fail "Vocal was built but could not be copied to $data."
  for file in install.sh worker.py requirements.txt; do
    cp "$root/kokoro/$file" "$data/voice/$file.new" && mv -f "$data/voice/$file.new" "$data/voice/$file" ||
      fail "Vocal was built but could not be copied to $data."
  done
  cp "$bin/vocal" "$data/bin/vocal.new" &&
    mv -f "$data/bin/vocal.new" "$data/bin/vocal" &&
    printf '{"version":%s}' "$version" >"$data/installed.json" ||
    fail "Vocal was built but could not be copied to $data."
  # Large, and only needed again after an update.
  rm -rf "$data/build"
  exec 9>&-
}

# Asks a program that is running, which may be an older one or one without the
# voice, to stop. Open sessions start the new one. Nothing happens when none runs.
stop_running() {
  curl -q -s --max-time 5 --unix-socket "$HOME/.vocal/vocal.sock" -X POST http://vocal/shutdown >/dev/null 2>&1
}

all() { # data folder
  echo "Checking this Mac"
  check || exit 1
  echo "Building the program. This takes about a minute."
  program "$1"
  echo "Setting up the voice. This downloads about 220 MB."
  # Not \`install\`, which stops as soon as its input closes.
  local voice=0
  /bin/bash "$1/voice/install.sh" work </dev/null || voice=$?
  # Also without the voice: the program itself is new.
  stop_running
  if [ $voice != 0 ]; then
    echo "The program is installed and can use the Mac's own voice. Run this again to retry the better one."
    exit 1
  fi
  echo "Vocal is set up. Open a new Claude Code session, or type /reload-plugins."
}

case ${1:-all} in
check) check ;;
program) program "${2:?usage: setup.sh program <data folder>}" ;;
# The default is the folder Claude Code gives the plugin installed as vocal@vocal.
all) all "${2:-${CLAUDE_CODE_PLUGIN_CACHE_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins}/data/vocal-vocal}" ;;
*)
  echo "usage: setup.sh [check | program <data folder> | all [data folder]]" >&2
  exit 64
  ;;
esac
