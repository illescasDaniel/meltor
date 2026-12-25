#!/usr/bin/env bash
# get.sh <what>: models and tools, from their authors' pages, into $SPEECH_BENCH
cd "${SPEECH_BENCH:?}" || exit 1
export HF_HUB_DISABLE_TELEMETRY=1
hf() { uvx -q hf download "$@" 2>&1 | grep -v Warning; }
case "$1" in
  cohere) hf CohereLabs/cohere-transcribe-2.0 --include '*.json' --include '*.jinja' --include '*.safetensors' --include 'alignment_tokenizer/*' --local-dir models/cohere2;;
  turbo) env/a/bin/python -c "import faster_whisper as f; print(f.download_model('turbo', output_dir='models/fw-turbo'))";;
  large) hf Systran/faster-whisper-large-v3 --local-dir models/fw-large-v3;;
  gguf) hf handy-computer/cohere-transcribe-2.0-gguf cohere-transcribe-2.0-Q8_0.gguf --local-dir models/gguf
    hf handy-computer/cohere-transcribe-2.0-nano-gguf --include '*Q8_0.gguf' --local-dir models/gguf
    hf handy-computer/parakeet-tdt-0.6b-v2-gguf --include '*F16.gguf' --local-dir models/gguf
    hf handy-computer/parakeet-ultra-gguf --include '*F16.gguf' --local-dir models/gguf
    hf ggerganov/whisper.cpp ggml-large-v3-turbo.bin --local-dir models/gguf;;
  qwen) hf Qwen/Qwen3-ForcedAligner-0.6B --local-dir models/qwen3-fa
    hf Qwen/Qwen3-ASR-1.7B --local-dir models/qwen3-asr;;
  mfa) export MAMBA_ROOT_PREFIX="$PWD/env/mamba/root"
    env/mamba/micromamba create -y -q -n mfa -c conda-forge montreal-forced-aligner python=3.11;;
esac
echo "done $1"
