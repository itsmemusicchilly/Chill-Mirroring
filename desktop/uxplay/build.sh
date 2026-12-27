#!/bin/sh
# Builds the UxPlay (GPLv3) that iPhone support runs as a separate program. The result goes to uxplay/out/.
# Needs: git cmake g++ pkg-config libssl-dev libplist-dev libavahi-compat-libdnssd-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
set -eu
cd "$(dirname "$0")"
commit=df67c212a433cf6dda3676dd40c097900d24e645 # v1.73.7
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git init -q "$work/src"
git -C "$work/src" fetch -q --depth 1 https://github.com/FDH2/UxPlay.git "$commit"
git -C "$work/src" checkout -q FETCH_HEAD
git -C "$work/src" apply "$PWD/chill.patch"
# NO_MARCH_NATIVE: the program must also run on other processors than this one.
cmake -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release -DNO_MARCH_NATIVE=ON -DNO_X11_DEPS=ON
cmake --build "$work/build" -j"$(nproc)"
mkdir -p out
install -s "$work/build/uxplay" out/uxplay
cp "$work/src/LICENSE" out/LICENSE
