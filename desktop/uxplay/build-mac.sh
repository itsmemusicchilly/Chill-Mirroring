#!/usr/bin/env bash
# Needs Xcode command-line tools, brew install cmake libplist openssl@3,
# and the official GStreamer runtime and development framework packages.
set -euo pipefail
cd "$(dirname "$0")"
framework=/Library/Frameworks/GStreamer.framework
arch=$(uname -m)
export HOMEBREW_PREFIX
HOMEBREW_PREFIX=$(brew --prefix)
export PATH="$framework/Commands:$PATH"
. ./common.sh

cmake -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_DEPLOYMENT_TARGET=12.0 -DCMAKE_OSX_ARCHITECTURES="$arch" \
    -DNO_MARCH_NATIVE=ON -DNO_X11_DEPS=ON \
    -DCMAKE_PREFIX_PATH="$(brew --prefix libplist);$(brew --prefix openssl@3)" \
    -DPKG_CONFIG_EXECUTABLE="$framework/Commands/pkg-config"
cmake --build "$work/build" -j"$(sysctl -n hw.logicalcpu)"
prepare_out
mkdir -p out/lib out/gstreamer-1.0 out/licenses
for formula in libplist openssl@3; do
    for license in "$(brew --prefix "$formula")"/LICENSE* "$(brew --prefix "$formula")"/COPYING*; do
        if [[ -f "$license" ]]; then
            mkdir -p "out/licenses/$formula"
            cp "$license" "out/licenses/$formula/"
        fi
    done
done
if [[ -d "$framework/Versions/Current/share/licenses" ]]; then
    cp -RL "$framework/Versions/Current/share/licenses" out/licenses/gstreamer
fi

# Copy the native slice before editing load commands and signing.
copy_native() {
    if [[ $(lipo -archs "$1") == "$arch" ]]; then
        cp -L "$1" "$2"
    else
        lipo "$1" -thin "$arch" -output "$2"
    fi
    chmod u+w "$2"
}

rpaths() {
    otool -arch "$arch" -l "$1" | awk '/cmd LC_RPATH/ {getline; getline; sub(/^ *path /,""); sub(/ \(offset [0-9]+\)$/, ""); print}'
}

resolve_dependency() {
    local dependency=$1 source=$2 path
    case "$dependency" in
        @loader_path/*) printf '%s/%s\n' "$(dirname "$source")" "${dependency#@loader_path/}" ;;
        @executable_path/*) printf '%s/%s\n' "$work/build" "${dependency#@executable_path/}" ;;
        @rpath/*)
            while IFS= read -r path; do
                path=${path/#@loader_path/$(dirname "$source")}
                path=${path/#@executable_path/$work/build}
                if [[ -f "$path/${dependency#@rpath/}" ]]; then
                    printf '%s/%s\n' "$path" "${dependency#@rpath/}"
                    return
                fi
            done < <(rpaths "$source")
            for path in "$(dirname "$source")" "$framework/Libraries" "$framework/Versions/Current" "$HOMEBREW_PREFIX/lib"; do
                if [[ -f "$path/${dependency#@rpath/}" ]]; then
                    printf '%s/%s\n' "$path" "${dependency#@rpath/}"
                    return
                fi
            done
            echo "Cannot resolve $dependency from $source" >&2
            return 1
            ;;
        *) printf '%s\n' "$dependency" ;;
    esac
}

bundle_dependencies() {
    local source=$1 dest=$2 relative=$3 dep resolved name id='' path dependencies
    if [[ "$dest" == *.dylib ]]; then
        id=$(otool -arch "$arch" -D "$source" | sed -n '2p')
    fi
    dependencies=$(otool -arch "$arch" -L "$source")
    while IFS= read -r dep; do
        [[ "$dep" != "$id" ]] || continue
        case "$dep" in /usr/lib/*|/System/Library/*) continue ;; esac
        resolved=$(resolve_dependency "$dep" "$source")
        name=$(basename "$resolved")
        if [[ ! -f "out/lib/$name" ]]; then
            copy_native "$resolved" "out/lib/$name"
            bundle_dependencies "$resolved" "out/lib/$name" '@loader_path'
        fi
        install_name_tool -change "$dep" "$relative/$name" "$dest"
    done < <(sed -n '2,$s/^[[:space:]]*\(.*\) (compatibility version.*$/\1/p' <<< "$dependencies")
    if [[ -n "$id" ]]; then
        install_name_tool -id "@rpath/$(basename "$dest")" "$dest"
    fi
    while IFS= read -r path; do
        install_name_tool -delete_rpath "$path" "$dest"
    done < <(rpaths "$source")
    codesign --force --sign - "$dest"
}

copy_native "$work/build/uxplay" out/uxplay
chmod +x out/uxplay
bundle_dependencies "$work/build/uxplay" out/uxplay '@loader_path/lib'
scanner="$framework/Libraries/gstreamer-1.0/gst-plugin-scanner"
if [[ ! -f "$scanner" ]]; then
    scanner="$framework/Versions/Current/libexec/gstreamer-1.0/gst-plugin-scanner"
fi
copy_native "$scanner" out/gst-plugin-scanner
chmod +x out/gst-plugin-scanner
bundle_dependencies "$scanner" out/gst-plugin-scanner '@loader_path/lib'
while IFS= read -r plugin; do
    source="$framework/Libraries/gstreamer-1.0/libgst$plugin.dylib"
    dest="out/gstreamer-1.0/libgst$plugin.dylib"
    copy_native "$source" "$dest"
    bundle_dependencies "$source" "$dest" '@loader_path/../lib'
done < plugins.txt
