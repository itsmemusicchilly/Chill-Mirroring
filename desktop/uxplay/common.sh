# Sourced from a build script in this directory.
commit=026f9ba0a59d41002958e32f594c50d4be12c687 # 1.74 before its release: 1.73.7 refuses every correct code
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git init -q "$work/src"
git -C "$work/src" fetch -q --depth 1 https://github.com/FDH2/UxPlay.git "$commit"
git -C "$work/src" checkout -q FETCH_HEAD
git -C "$work/src" apply "$PWD/chill.patch"

prepare_out() {
    rm -rf out
    mkdir -p out
    cp "$work/src/LICENSE" out/LICENSE
    cp "$work/src/lib/llhttp/LICENSE-MIT" out/LICENSE-llhttp
    cp "$work/src/lib/playfair/LICENSE.md" out/LICENSE-playfair
}
