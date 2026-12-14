# Aero Core — o motor próprio de transmissão do Aero

**Objetivo:** compartilhar a tela igual para todos sem a pessoa que transmite perceber (no máximo ~5 fps a menos num jogo pesado), com 4+ pessoas
assistindo, tela inteira OU janela, Windows e Linux, sem pedir senha. Quem assiste só precisa de internet. Tudo P2P (nada passa pelo worker).

**Como:** um programa nativo nosso captura a imagem sem cópia (fica na memória da placa), converte e codifica UMA vez no chip de vídeo da placa
e entrega os mesmos quadros para todo mundo pela conexão WebRTC de sempre. O Chromium não codifica nada: só empacota (trilha 16x16 +
RTCRtpScriptTransform, o mesmo encaixe da captura direta — veja `app/js/kms.js` e `desktop/captura/kms.js`).

Escolhido em 2026-12-13. Linux primeiro (é onde está o PC de testes), depois Windows.

---

## Onde estamos

**Fase 0 — feita. Fase 1 — pronta. Fase 2 — feita no código (CI roda no próximo lançamento).**

## Fase 0 — a régua (feita em 2026-12-12)
- `testes/desempenho/carga-gpu.c`: "jogo de mentira" que ocupa a placa e conta fps. `medir-fase0.cjs`: mede cada jeito de transmitir.
- Resultados em `testes/desempenho/resultados-fase0.md`. Resumo (RX 580, KDE Wayland):
  - sem transmitir 236–240 fps; captura direta KMS −14% (1 codificador) / −16% (2); Chromium 1 pessoa −4%, 4 pessoas −6% mas **cada um cai para
    25 fps** (limite do processador).
  - Lição: codificar no chip é barato; o que pesa no jogo é **ler e converter** a tela (no KMS, a cópia 16→8 bits no OpenGL); o que pesa com
    várias pessoas é o Chromium codificar uma vez por pessoa.
- Achados no caminho (corrigidos para a 1.0.25): decodificação pela placa desligada à toa depois de uma queda no Wayland (`main.js pelaX11`);
  atualização que voltava para a versão antiga por causa da sonda / 2ª cópia (`atualizador.js`).
- Antes da Fase 0 (também 1.0.25): só quem está vendo recebe imagem e som, indicador de quem assiste, volta rápida da qualidade.

## Fase 1 — Linux sem senha, tela e janela (pronta)
Programa `desktop/captura/aero-core.c`: inclui o `aero-kms.c` sem mudá-lo (`#define main aero_kms_main`; mudar o aero-kms.c mudaria o hash e
pediria a senha de novo a quem já tem a captura direta) e troca a fonte da imagem. Mesma saída "AK" e mesmos comandos.
Compilar: `cc -O2 -pthread -o aero-core aero-core.c $(pkg-config --cflags --libs libavfilter libavcodec libavutil libdrm egl glesv2 gbm gio-2.0 gio-unix-2.0 libpipewire-0.3)`
Medir: `SO=core CORE=<binário> node testes/desempenho/medir-fase0.cjs 20` (o token da escolha fica em /tmp/aero-core-token).
- [x] Fonte nova: portal ScreenCast + PipeWire em DMA-BUF. Sem senha. Seletor do sistema uma vez (token; `persist_mode=2`). Testado: 1920x1080 a
      60 fps, imagem certa (2026-12-13).
- [x] Os quadros chegam em 8 bits (BGRx) — sem a conversão de 16 bits do KMS.
- [x] Só desenha/codifica quando chega quadro novo (1 por segundo de reserva): imagem parada não gasta placa.
- [x] Medido com o caminho do OpenGL: jogo −4,6% (KMS: −14%), MAS a imagem caía para 40 fps (26 com 4 canais): o desenho e a conversão
      esperavam atrás da fila do jogo (o KMS escapa com prioridade alta, que precisa de permissão especial).
- [x] Caminho SEM OpenGL: o quadro do sistema vira direto uma imagem do VA-API (`av_hwframe_map` DRM_PRIME → VAAPI); tamanho/cor no
      scale_vaapi e H.264 no bloco de vídeo, fora da fila de desenho. Volta sozinho para o OpenGL se a placa não aceitar. Imagem conferida.
- [x] Medido o caminho sem OpenGL (RX 580, jogo de 238 fps): 1 canal **−3,2% e 58 fps**; 2 canais −4,3% e 51 fps cada; 4 canais −3,5% e 30
      fps cada. (KMS: −14% com 1 canal.) Meta de ~5 fps a menos cumprida com 1–2 canais.
- [x] Ligado no app: `captura/kms.js` compila o aero-core na pasta do usuário quando o app abre (`prepararCore`, sem senha) e o abre com o
      token (`iniciar({ core })`); o token fica na configuração do app do PC (`coreToken`), nunca na interface nem no registro.
      `app/js/kms.js`: `coreDisponivel`, `iniciar({ core })`, a troca de resolução reabre com a mesma escolha. `app/js/sala.js`: no Linux com o
      seletor do sistema (fonte.portal), usa o aero-core para tela e janela; cancelar o seletor cancela o compartilhar; se falhar, captura normal.
- [x] Teste real `testes/electron/aero-core-real.cjs` (app + placa + portal, com o token): compila sozinho (7 s), abre a tela, 1920x1080 a
      55 fps do outro lado da conexão. Passou em 2026-12-13.
- [x] Janela de verdade testada (2026-12-13): 5 min trocando de tamanho a cada 4 s (~76 trocas, inclusive tamanho ímpar), sempre 60 fps,
      17.847 quadros sem nenhum erro de decodificação. Achado e corrigido: o aero-core caía depois de algumas trocas (devolvia ao PipeWire um
      quadro que ele já tinha apagado) — agora esquece os quadros removidos (`aoRemover`). O token lembra a janela mesmo depois de reaberta.
- [x] 3+ canais: testado um fio por canal (AERO_CORE_PARALELO=1). Os canais ganham fps (2: 51→58; 4: 30→38), mas o jogo perde muito mais
      (2 canais −18,5%, 4 canais −33%, contra −4,3% e −3,5% um por vez). O jogo vem primeiro: o padrão continua um canal por vez. Com 4
      canais cada um sai a ~30 fps; no uso normal são 1 ou 2 (o app junta quem tem a mesma qualidade). Fica como está.
- [x] Modo jogo passou para o aero-core (decidido pelo usuário em 2026-12-13): tenta o aero-core primeiro; a captura direta KMS fica de
      reserva se ele falhar. Na 1ª vez o seletor do sistema aparece; depois a escolha fica lembrada.
- [ ] O tamanho da janela mudando no meio: avisar a interface (hoje `info.larg/alt` fica o do começo; só afeta números do painel).

## Fase 2 — vem pronto no app (feita no código; falta ver o CI rodar no próximo lançamento)
- [x] `compilar-aero-core.sh`: baixa o FFmpeg 9.1 (conferido pelo SHA-256), compila só o pedaço usado (h264_vaapi + buffer/buffersink/
      scale_vaapi) e embute no aero-core. Do sistema ficam só bibliotecas de nome estável (libva, libdrm, EGL, GLES, gbm, GIO, PipeWire).
      ~20 s, 1 MB. Testado aqui: captura e o vídeo decodifica sem erro.
- [x] CI (release.yml, máquina do Linux): roda o script e o electron-builder leva em `resources/nativo` (AppImage e .deb). O passo tem
      `continue-on-error`: se falhar, o pacote sai sem ele e nada trava.
- [x] O app usa o que veio pronto se for da mesma versão do código (`aero-core.hash`) e abrir neste PC (`aero-core --sonda`); senão compila
      na pasta do usuário como antes (Fase 1). Sem senha em nenhum caso. Testado com um pacote de verdade (electron-builder --dir).
- [ ] Ver o passo rodar no CI de verdade (só no próximo lançamento) e o pacote abrir com ele.
- [ ] Distribuições bem antigas (glibc mais velha que a do Ubuntu do CI) não abrem o pronto e caem na compilação: ver se vale compilar
      numa base mais antiga.

## Decisão (2026-12-13): o aero-core vira peça do Aero, em Rust
- Nada de `.exe` nem programa à parte: o aero-core vira um módulo nativo em **Rust** (napi-rs) que o Aero carrega num **processo auxiliar
  dele mesmo** (utilityProcess do Electron: aparece dentro do "Aero"; se o driver da placa falhar, só a transmissão cai, o app continua).
- Vale para Windows E Linux (no Linux, hoje ele ainda é um programa à parte: passa a ser o módulo também). Os quadros vão direto para o
  Aero, sem stdin/stdout.
- Windows: crate `windows` (Windows.Graphics.Capture + D3D11 + codificadores da placa). Linux: `ashpd` (portal) + `pipewire-rs`; o que já
  funciona em C (EGL/VA-API) entra primeiro por FFI e é portado aos poucos, sem perder o que foi medido.
- Depois desta atualização o Aero inteiro será refeito em Rust, parte por parte, igual ao de hoje. O aero-core em Rust já é a primeira peça.
  Atenção para esse plano: a chamada e a tela usam o WebRTC do Chromium; no Tauri o Linux usa WebKitGTK (WebRTC fraco), então o WebRTC
  provavelmente vai para o Rust também (junto do aero-core).

## Fase 3 — Windows
- [ ] `aero-core.exe`: Windows.Graphics.Capture (tela ou janela, direto na memória da placa, D3D11) → NVENC / AMF / Quick Sync (testados na hora).
- [ ] Substitui o FFmpeg (ddagrab) baixado hoje. Compilado no CI, dentro do instalador. Mesmo protocolo "AK".
- [ ] Teste no CI do Windows; fps em jogo de verdade depende de alguém com Windows testar.

## Fase 4 — polir (contínuo)
- [ ] Prioridade alta na placa só quando a transmissão perder quadros (regra já definida).
- [ ] Menos passos entre o programa e o Aero (hoje: programa → main → interface → worker).
- [ ] Extras se ainda fizer falta: modo por blocos para texto, repasse entre quem assiste.

## Regras que valem em todas as fases
- Se o motor falhar, volta sozinho para a captura normal, sem aviso novo na tela (só no registro).
- Windows nunca pode quebrar. Tudo P2P. Lançar só quando o usuário pedir.
- A cada fase: medir com a régua da Fase 0 e contar os números (antes/depois) e o que não deu para testar.
- Medindo com Electron neste PC: `--ozone-platform=x11` e rodar pelo terminal do usuário (o Bash do Claude não acessa a GPU no Electron).
