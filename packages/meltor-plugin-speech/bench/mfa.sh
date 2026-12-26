#!/usr/bin/env bash
# mfa.sh models | align: Montreal Forced Aligner, the reference for word times. On the processor.
set -euo pipefail
cd "${SPEECH_BENCH:?}"
export MAMBA_ROOT_PREFIX="$PWD/env/mamba/root" MFA_ROOT_DIR="$PWD/env/mfa"
mkdir -p "$MFA_ROOT_DIR"
here="$OLDPWD"
mfa() { env/mamba/micromamba run -n mfa mfa "$@"; }
case "$1" in
  models) mfa version; mfa model download acoustic english_mfa; mfa model download dictionary english_mfa; mfa model download g2p english_us_mfa;;
  align) mfa align data/mfa-corpus english_mfa english_mfa results/mfa --g2p_model_path english_us_mfa --output_format json --clean --overwrite \
      --beam 100 --retry_beam 400 --num_jobs 6 --single_speaker;;
esac
