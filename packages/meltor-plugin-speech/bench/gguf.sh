#!/usr/bin/env bash
# gguf.sh <kind> [part of a file name]: models of transcribe.cpp
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
one() { if [[ "$2" == *"${want:-}"* ]]; then node tcpp.mjs "$1" "$2" "$3"; fi; }
want="${2:-}"
one "$1" cohere-transcribe-2.0-Q8_0.gguf tcpp-cohere2-q8
one "$1" cohere-transcribe-2.0-nano-Q8_0.gguf tcpp-nano-q8
one "$1" parakeet-tdt-0.6b-v2-F16.gguf tcpp-parakeet-v2
one "$1" parakeet-ultra-F16.gguf tcpp-parakeet-ultra
