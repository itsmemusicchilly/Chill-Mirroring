#!/bin/sh

video_pid= audio_pid=
cleanup() {
    trap - TERM INT EXIT
    [ -z "$video_pid" ] || kill "$video_pid" 2>/dev/null
    [ -z "$audio_pid" ] || kill "$audio_pid" 2>/dev/null
    wait
}
trap 'cleanup; exit 0' TERM INT
trap cleanup EXIT

sink() {
    case "${TRANSPORT:-udp}" in
        udp) printf '%s\n' "udpsink host=127.0.0.1 port=$1" ;;
        tcp) printf '%s\n' "rtpstreampay ! tcpclientsink host=127.0.0.1 port=$1" ;;
    esac
}

gst-launch-1.0 -q videotestsrc is-live=true pattern=ball ! \
    video/x-raw,width=1080,height=2340,framerate=30/1,format=I420 ! \
    x264enc key-int-max=${KEYINT:-100000} tune=zerolatency speed-preset=ultrafast bitrate=8000 dct8x8=true ! \
    video/x-h264,profile=high ! h264parse ! rtph264pay config-interval=1 pt=96 ! $(sink "${VPORT:-5500}") &
video_pid=$!

gst-launch-1.0 -q audiotestsrc is-live=true freq=440 ! \
    audio/x-raw,format=S16BE,rate=44100,channels=2 ! \
    rtpL16pay pt=96 ! rtpL16depay ! audioconvert ! audioresample ! \
    opusenc ! rtpopuspay pt=111 ! $(sink "${APORT:-5502}") &
audio_pid=$!

wait
