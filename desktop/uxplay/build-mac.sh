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

libplist_prefix=$(brew --prefix libplist)
openssl_prefix=$(brew --prefix openssl@3)
jobs=$(sysctl -n hw.logicalcpu)
cmake -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 -DCMAKE_OSX_ARCHITECTURES="$arch" \
    -DNO_MARCH_NATIVE=ON -DNO_X11_DEPS=ON \
    -DCMAKE_PREFIX_PATH="$libplist_prefix;$openssl_prefix" \
    -DPKG_CONFIG_EXECUTABLE="$framework/Commands/pkg-config"
cmake --build "$work/build" -j"$jobs"
prepare_out
mkdir -p out/lib out/gstreamer-1.0 out/licenses
for formula in libplist openssl@3; do
    prefix=$(brew --prefix "$formula")
    for license in "$prefix"/LICENSE* "$prefix"/COPYING*; do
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
    local slices
    slices=$(lipo -archs "$1")
    if [[ "$slices" == "$arch" ]]; then
        cp -L "$1" "$2"
    else
        lipo "$1" -thin "$arch" -output "$2"
    fi
    chmod u+w "$2"
}

rpaths() {
    otool -arch "$arch" -l "$1" | awk '/cmd LC_RPATH/ {getline; getline; sub(/^[[:space:]]*path /,""); sub(/ \(offset [0-9]+\)$/, ""); print}'
}

dylib_id() {
    otool -arch "$arch" -l "$1" | awk '/cmd LC_ID_DYLIB/ {getline; getline; sub(/^[[:space:]]*name /,""); sub(/ \(offset [0-9]+\)$/, ""); print}'
}

dependencies() {
    otool -arch "$arch" -L "$1" | sed -n '2,$s/^[[:space:]]*\(.*\) (compatibility version.*$/\1/p'
}

# Follow library symlinks for resolving relative load paths, but keep the
# dependency's original basename when copying it into out/lib.
real_source() {
    local file=$1 target directory
    while [[ -L "$file" ]]; do
        target=$(readlink "$file") || return 1
        case "$target" in
            /*) file=$target ;;
            *) file="$(dirname "$file")/$target" ;;
        esac
    done
    directory=$(cd -P "$(dirname "$file")" && pwd) || return 1
    printf '%s/%s\n' "$directory" "$(basename "$file")"
}

resolve_dependency() {
    local dependency=$1 source=$2 path paths
    case "$dependency" in
        @loader_path/*) printf '%s/%s\n' "$(dirname "$source")" "${dependency#@loader_path/}" ;;
        @executable_path/*) printf '%s/%s\n' "$work/build" "${dependency#@executable_path/}" ;;
        @rpath/*)
            paths=$(rpaths "$source") || return 1
            while IFS= read -r path; do
                [[ -n "$path" ]] || continue
                path=${path/#@loader_path/$(dirname "$source")}
                path=${path/#@executable_path/$work/build}
                if [[ -f "$path/${dependency#@rpath/}" ]]; then
                    printf '%s/%s\n' "$path" "${dependency#@rpath/}"
                    return
                fi
            done <<< "$paths"
            for path in "$(dirname "$source")" "$framework/Libraries" "$framework/Versions/Current" /Library/Frameworks "$HOMEBREW_PREFIX/lib"; do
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
    local source=$1 dest=$2 relative=$3 dep resolved name id path deps paths
    source=$(real_source "$source")
    id=$(dylib_id "$source")
    deps=$(dependencies "$source")
    while IFS= read -r dep; do
        [[ -n "$dep" && "$dep" != "$id" ]] || continue
        case "$dep" in /usr/lib/*|/System/Library/*) continue ;; esac
        resolved=$(resolve_dependency "$dep" "$source")
        name=$(basename "$resolved")
        if [[ ! -f "out/lib/$name" ]]; then
            copy_native "$resolved" "out/lib/$name"
            bundle_dependencies "$resolved" "out/lib/$name" '@loader_path'
        fi
        install_name_tool -change "$dep" "$relative/$name" "$dest"
    done <<< "$deps"
    if [[ -n "$id" ]]; then
        install_name_tool -id "@rpath/$(basename "$dest")" "$dest"
    fi
    paths=$(rpaths "$source")
    while IFS= read -r path; do
        [[ -n "$path" ]] || continue
        install_name_tool -delete_rpath "$path" "$dest"
    done <<< "$paths"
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
while IFS= read -r plugin || [[ -n "$plugin" ]]; do
    source="$framework/Libraries/gstreamer-1.0/libgst$plugin.dylib"
    dest="out/gstreamer-1.0/libgst$plugin.dylib"
    copy_native "$source" "$dest"
    bundle_dependencies "$source" "$dest" '@loader_path/../lib'
done < plugins.txt

# Ensure the native code can run without the build machine's libraries.
for binary in out/uxplay out/gst-plugin-scanner out/lib/* out/gstreamer-1.0/*; do
    id=$(dylib_id "$binary")
    deps=$(dependencies "$binary")
    while IFS= read -r dep; do
        [[ -n "$dep" && "$dep" != "$id" ]] || continue
        case "$dep" in
            /usr/lib/*|/System/Library/*) ;;
            @loader_path/*)
                if [[ ! -f "$(dirname "$binary")/${dep#@loader_path/}" ]]; then
                    echo "$binary: missing bundled dependency $dep" >&2
                    exit 1
                fi
                ;;
            *) echo "$binary: unbundled dependency $dep" >&2; exit 1 ;;
        esac
    done <<< "$deps"
    otool -arch "$arch" -l "$binary" | awk -v file="$binary" '
        $1 == "cmd" { command = $2 }
        (command == "LC_BUILD_VERSION" && $1 == "minos") ||
        (command == "LC_VERSION_MIN_MACOSX" && $1 == "version") {
            found = 1
            split($2, version, ".")
            if (version[1] + 0 > 15 || (version[1] + 0 == 15 && (version[2] + 0 > 0 || version[3] + 0 > 0))) {
                print file ": requires macOS " $2 > "/dev/stderr"
                failed = 1
            }
        }
        END {
            if (!found) print file ": missing macOS deployment target" > "/dev/stderr"
            exit (failed || !found)
        }'
done
