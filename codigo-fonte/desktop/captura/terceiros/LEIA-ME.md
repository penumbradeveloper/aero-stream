# Arquivos de terceiros (só para compilar)

- `ffnvcodec/nvEncodeAPI.h`: a descrição da API do codificador da NVIDIA (NVENC), do projeto nv-codec-headers do FFmpeg
  (https://github.com/FFmpeg/nv-codec-headers, versão n11.1.5.3, commit 43d91706e097565f57b311e567f0219838bcc2f6). Licença MIT da
  NVIDIA, no começo do próprio arquivo. Usado pelo Aero Core no Linux com placa NVIDIA (aero-core.c, "NVENC"). Nada disso é baixado no
  PC de quem usa: a biblioteca do codificador (libnvidia-encode) já vem com o driver da NVIDIA e só é aberta se existir.
