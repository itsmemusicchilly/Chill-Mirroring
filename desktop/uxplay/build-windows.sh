#!/usr/bin/env bash
# Needs MSYS2 UCRT64: git, mingw-w64-ucrt-x86_64-{gcc,cmake,ninja,pkgconf,libplist,openssl,gstreamer,gst-plugins-base,gst-plugins-good,gst-plugins-bad,gst-libav}
set -euo pipefail
cd "$(dirname "$0")"
: "${MINGW_PREFIX:?Run in the MSYS2 UCRT64 shell}"
[[ "$MINGW_PREFIX" == /ucrt64 ]]
. ./common.sh

cmake -S "$work/src" -B "$work/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DNO_MARCH_NATIVE=ON -DUSE_DNS_SD=OFF
jobs=$(nproc)
cmake --build "$work/build" -j"$jobs"
prepare_out
mkdir -p out/gstreamer-1.0 out/licenses
cp "$work/build/uxplay.exe" out/
cp "$MINGW_PREFIX/libexec/gstreamer-1.0/gst-plugin-scanner.exe" out/

copy_licenses() {
    local package file files relative
    package=$(pacman -Qoq "$1")
    files=$(pacman -Qlq "$package")
    while IFS= read -r file; do
        if [[ "$file" == "$MINGW_PREFIX/share/licenses/"* && -f "$file" ]]; then
            relative=${file#"$MINGW_PREFIX/share/licenses/"}
            mkdir -p "out/licenses/$package/$(dirname "$relative")"
            cp "$file" "out/licenses/$package/$relative"
        fi
    done <<< "$files"
}

copy_dependencies() {
    local dll source imports
    imports=$(objdump -p "$1" | awk '/DLL Name:/ {print $3}')
    while IFS= read -r dll; do
        [[ -n "$dll" ]] || continue
        source="$MINGW_PREFIX/bin/$dll"
        # Windows supplies imports that are absent from UCRT64.
        if [[ -f "$source" && ! -f "out/$dll" ]]; then
            cp "$source" "out/$dll"
            copy_licenses "$source"
            copy_dependencies "out/$dll"
        fi
    done <<< "$imports"
}
copy_licenses "$MINGW_PREFIX/libexec/gstreamer-1.0/gst-plugin-scanner.exe"
# app, playback, opus: gst-plugins-base; videoparsersbad: gst-plugins-bad;
# libav: gst-libav. Check every plugin and report its installed package.
while IFS= read -r plugin || [[ -n "$plugin" ]]; do
    source="$MINGW_PREFIX/lib/gstreamer-1.0/libgst$plugin.dll"
    if [[ ! -f "$source" ]]; then
        echo "Missing GStreamer plugin: $source" >&2
        exit 1
    fi
    pacman -Qo "$source"
    cp "$source" out/gstreamer-1.0/
    copy_licenses "$source"
done < plugins.txt
for binary in out/uxplay.exe out/gst-plugin-scanner.exe out/gstreamer-1.0/*.dll; do
    copy_dependencies "$binary"
done
