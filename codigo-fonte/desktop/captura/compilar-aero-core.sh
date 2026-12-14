#!/bin/bash
# Aero Core (Fase 2): compila o aero-core PRONTO para ir dentro do app do Linux (AppImage e .deb), para ninguém precisar de compilador.
# O FFmpeg vai embutido (só o pedaço que o aero-core usa: codificador h264_vaapi + filtros buffer/buffersink/scale_vaapi), porque cada
# distribuição tem uma versão diferente dele. O resto (libva, libdrm, EGL, GLES, gbm, GIO, PipeWire) é do sistema, com nomes que não mudam.
# Se no PC da pessoa faltar alguma dessas, o app percebe (aero-core --sonda) e compila na hora como antes.
# Criado por Ryan Victtor.
#   bash desktop/captura/compilar-aero-core.sh <pasta-de-saída> [pasta-de-trabalho]
set -euo pipefail
FINAL=$(realpath -m "${1:?pasta de saída}")
TRAB=$(realpath -m "${2:-${TMPDIR:-/tmp}/aero-core-build}")
AQUI=$(cd "$(dirname "$0")" && pwd)
FF_VER=9.1
FF_SHA=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433 # ffmpeg-9.1.tar.xz (assinado pela chave de lançamentos do FFmpeg FCF9 86EA ... D676 58D8)
SAIDA="$TRAB/saida"; rm -rf "$SAIDA"; mkdir -p "$SAIDA" "$TRAB" # só vai para a pasta final se tudo der certo (inclusive a sonda)
cd "$TRAB"
if [ ! -f "ff/lib/libavcodec.a" ]; then
  [ -f "ffmpeg-$FF_VER.tar.xz" ] || curl -fsSLO "https://ffmpeg.org/releases/ffmpeg-$FF_VER.tar.xz"
  echo "$FF_SHA  ffmpeg-$FF_VER.tar.xz" | sha256sum -c -
  rm -rf "ffmpeg-$FF_VER" && tar xf "ffmpeg-$FF_VER.tar.xz"
  (cd "ffmpeg-$FF_VER" && ./configure --prefix="$TRAB/ff" --enable-static --disable-shared --enable-pic \
    --disable-everything --disable-autodetect --disable-x86asm --disable-programs --disable-doc --disable-network --disable-debug \
    --disable-avdevice --disable-avformat --disable-swresample --disable-swscale \
    --enable-vaapi --enable-libdrm \
    --enable-encoder=h264_vaapi --enable-filter=buffer,buffersink,scale_vaapi,format,null \
    && make -j"$(nproc)" && make install)
fi
# só as bibliotecas do sistema ficam de fora (pelo pkg-config do sistema); o FFmpeg entra estático
SIS="libva libva-drm libdrm egl glesv2 gbm gio-2.0 gio-unix-2.0 libpipewire-0.3"
cc -O2 -pthread -o "$SAIDA/aero-core" "$AQUI/aero-core.c" \
  -I"$TRAB/ff/include" -I"$AQUI/terceiros" $(pkg-config --cflags $SIS) \
  "$TRAB/ff/lib/libavfilter.a" "$TRAB/ff/lib/libavcodec.a" "$TRAB/ff/lib/libavutil.a" \
  $(pkg-config --libs $SIS) -lm -ldl
strip "$SAIDA/aero-core"
# o hash da fonte (o mesmo que o app calcula): o app só usa o pronto se for da mesma versão do código
cat "$AQUI/aero-core.c" "$AQUI/aero-kms.c" "$AQUI/aero-va.c" | sha256sum | cut -c1-16 > "$SAIDA/aero-core.hash"
"$SAIDA/aero-core" --sonda
mkdir -p "$FINAL" && cp "$SAIDA/aero-core" "$SAIDA/aero-core.hash" "$FINAL/"
echo "aero-core pronto: $FINAL/aero-core ($(cat "$SAIDA/aero-core.hash"))"
ldd "$SAIDA/aero-core" | awk '{print "  " $1}'
