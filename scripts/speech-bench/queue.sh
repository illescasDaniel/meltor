#!/usr/bin/env bash
# queue.sh <label> <MiB> <command...>: a short job with a model through the shared slots of $SLOT
exec "${SLOT:?slot.sh}" "${KIND:-model}" -v "$2" -r 12 -t 15 "captions: $1" -- "${@:3}"
