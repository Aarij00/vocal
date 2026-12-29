#!/bin/bash
# Installs Kokoro into the folder this script is in, and nowhere else: its own
# uv and Python, the packages in requirements.txt, and the model.
#
#   install.sh check     exits 0 when what is installed matches these files
#   install.sh install   installs. Prints a line per step, and "error: <why>"
#                        when it fails. Stops as soon as its input closes, so
#                        that it never outlives the program that started it.
#
# Running it again reuses everything that is already there and valid.
set -u
# Only what macOS itself has, however the program that runs this was started.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
dir=$(cd "$(dirname "$0")" && pwd)

UV_RELEASE=0.14.0
UV_SHA=9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1
PYTHON=3.12.12
MODELS=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1
MODEL=kokoro-v1.0.int8.onnx
MODEL_SHA=ae315a79b623f244700e4afb9246c46a26066782e049ba174bf3ba433970ee9c
VOICES=voices-v1.0.bin
VOICES_SHA=bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d

# What `installed` holds: a change to any of these files means installing again.
stamp() {
  cat "$dir/install.sh" "$dir/requirements.txt" "$dir/worker.py" | shasum -a 256 | cut -d' ' -f1
}

check() {
  [ -x "$dir/venv/bin/python" ] && [ -f "$dir/models/$MODEL" ] && [ -f "$dir/models/$VOICES" ] &&
    [ "$(cat "$dir/installed" 2>/dev/null)" = "$(stamp)" ]
}

fail() {
  echo "error: $1"
  exit 1
}

matches() { # file sha256
  [ -f "$1" ] && [ "$(shasum -a 256 <"$1" | cut -d' ' -f1)" = "$2" ]
}

# A file is put in its place only once its checksum matches. A download that was
# cut off continues where it stopped.
fetch() { # url file sha256 name
  matches "$2" "$3" && return
  if ! matches "$2.part" "$3"; then
    status=0
    curl -q -fsSL --retry 3 --connect-timeout 30 --speed-limit 1000 --speed-time 60 \
      -C - -o "$2.part" "$1" || status=$?
    if [ $status != 0 ]; then
      # 22 and 33: the server will not continue from what is there.
      case $status in 22 | 33) rm -f "$2.part" ;; esac
      fail "Could not download $4 (curl error $status)"
    fi
    if ! matches "$2.part" "$3"; then
      rm -f "$2.part"
      fail "The download of $4 did not match its checksum, so it was deleted"
    fi
  fi
  mv -f "$2.part" "$2"
}

work() {
  cd "$dir" || fail "Cannot open $dir"
  # Of the files as they are now, before any is read: replaced meanwhile, they
  # are installed again.
  local installing
  installing=$(stamp)
  # One install at a time. The lock is let go when this process ends.
  exec 9>lock
  if ! lockf -s -t 0 9; then
    echo "Waiting for another install to finish"
    lockf 9
  fi
  check && return
  rm -f installed
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] || fail "Kokoro needs a Mac with Apple silicon"
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 14 ] || fail "Kokoro needs macOS 14 or later"

  mkdir -p bin models tmp || fail "Cannot write to $dir"
  exec 2>install.log
  # Nothing of the user's own uv or Python setup applies here.
  for name in $(compgen -e); do
    case $name in UV_* | PIP_* | PYTHON* | VIRTUAL_ENV | CONDA_*) unset "$name" ;; esac
  done
  export TMPDIR="$dir/tmp" XDG_CACHE_HOME="$dir/cache" XDG_DATA_HOME="$dir/data" XDG_CONFIG_HOME="$dir/config"
  export UV_CACHE_DIR="$dir/cache" UV_PYTHON_INSTALL_DIR="$dir/python" UV_PYTHON_PREFERENCE=only-managed
  export UV_PYTHON_INSTALL_BIN=0 UV_NO_CONFIG=1 UV_NO_MODIFY_PATH=1

  if [ "$(bin/uv --version 2>/dev/null | cut -d' ' -f2)" != $UV_RELEASE ]; then
    echo "Downloading uv (the Python installer)"
    fetch "https://github.com/astral-sh/uv/releases/download/$UV_RELEASE/uv-aarch64-apple-darwin.tar.gz" \
      tmp/uv.tar.gz $UV_SHA uv
    tar -xzf tmp/uv.tar.gz -C tmp && mv -f tmp/uv-aarch64-apple-darwin/uv bin/uv || fail "Could not unpack uv"
  fi

  if ! venv/bin/python -c "import platform, sys; sys.exit(platform.python_version() != '$PYTHON')" 2>/dev/null; then
    echo "Downloading Python"
    bin/uv python install --no-bin $PYTHON && bin/uv venv --clear --python $PYTHON venv ||
      fail "Could not install Python (see install.log)"
  fi

  echo "Downloading Kokoro's packages"
  bin/uv pip sync --python venv/bin/python --require-hashes --only-binary :all: requirements.txt ||
    fail "Could not install Kokoro's packages (see install.log)"

  echo "Downloading the voice model (114 MB)"
  fetch $MODELS/$MODEL models/$MODEL $MODEL_SHA "the voice model"
  echo "Downloading the voices (28 MB)"
  fetch $MODELS/$VOICES models/$VOICES $VOICES_SHA "the voices"

  echo "Checking that the voice starts"
  if ! venv/bin/python -I -X utf8 worker.py </dev/null >/dev/null; then
    # Whatever is wrong with it, the next try starts from new packages.
    rm -rf venv
    fail "The voice did not start (see install.log)"
  fi

  rm -rf cache data config tmp/*
  echo "$installing" >installed.new && mv -f installed.new installed
}

case ${1:-} in
check) check ;;
work) work ;;
install)
  # Each background job gets its own process group, so that it can be ended
  # with everything it started.
  set -m
  exec 3<&0
  /bin/bash "$dir/install.sh" work </dev/null &
  job=$!
  (
    cat <&3 >/dev/null
    kill -TERM -- -$job
  ) >/dev/null 2>&1 &
  watcher=$!
  wait $job
  status=$?
  kill -TERM -- -$watcher 2>/dev/null
  exit $status
  ;;
*)
  echo "usage: install.sh check|install" >&2
  exit 64
  ;;
esac
