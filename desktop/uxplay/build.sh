#!/bin/sh
# Builds the UxPlay (GPLv3) that iPhone support runs as a separate program. The result goes to uxplay/out/.
# Needs: git cmake g++ pkg-config libssl-dev libplist-dev libavahi-compat-libdnssd-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
set -eu
cd "$(dirname "$0")"
. ./common.sh
# NO_MARCH_NATIVE: the program must also run on other processors than this one.
cmake -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release -DNO_MARCH_NATIVE=ON -DNO_X11_DEPS=ON
cmake --build "$work/build" -j"$(nproc)"
prepare_out
install -s "$work/build/uxplay" out/uxplay
