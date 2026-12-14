# Aero Core em Rust — plano por etapas e riscos

Criado em 2026-12-13. Complementa o [AERO-CORE.md](AERO-CORE.md) (Fases 0–2 já feitas em C).

## Objetivo
- A transmissão de tela vira **uma peça do próprio Aero**: nada de `.exe` ou programa à parte. É um módulo nativo em Rust que o Aero
  carrega num **processo auxiliar dele mesmo** (aparece dentro do "Aero" no Gerenciador de Tarefas).
- Para quem usa, nada muda: clica em compartilhar, escolhe tela ou janela no seletor de sempre.
- Metas (as mesmas do Aero Core):
  - ~5 fps ou menos perdidos no jogo;
  - 4+ pessoas assistindo;
  - tela e janela;
  - Windows e Linux;
  - sem senha;
  - tudo P2P.

## Como fica (resumo)
```
hoje (Linux):    aero-core (programa) → stdout → main.js → IPC → interface → worker do WebRTC
depois:          módulo Rust no processo auxiliar ──MessagePort──→ interface → worker do WebRTC
```
- **Processo auxiliar** = `utilityProcess` do Electron, que roda o módulo `.node` feito com **napi-rs**. Se ele cair (driver da placa), só a
  transmissão para; o main percebe e a interface volta para a captura normal sozinha (como já faz hoje quando o aero-kms para).
- **Os quadros vão direto** do processo auxiliar para a interface por um `MessagePort`, sem passar pelo main.
- **O que não muda:**
  - o pacote "AK", os comandos (quadro inteiro, taxa, canal, fechar);
  - `app/js/kms.js`, a interface, o WebRTC, o som da tela;
  - a captura direta KMS (reserva do modo jogo no Linux).

---

## Etapas

### Etapa 0 — Prova rápida (antes de mexer no app) — Linux
O que precisa ficar provado antes de investir:
1. Um módulo napi-rs mínimo carrega no `utilityProcess` do **Electron 45** empacotado (AppImage e .deb), fora do asar (`asarUnpack`).
2. Um `MessagePort` do processo auxiliar até a interface passa 60 quadros/s de ~50 KB **sem cópia extra perceptível** (medir o tempo
   de ponta a ponta e a CPU do main).
3. O mesmo módulo mínimo compila no CI do Windows e carrega no Electron do Windows (só carregar, sem captura).

**Pronto quando:** os 3 passam. Se algum não passar, paro e te mostro antes de seguir.

**Resultado (2026-12-13), Linux (este PC, Electron 45.3.2):**
- [x] 1. Módulo napi-rs (`desktop/aero-core-rs`, 490 KB) carrega no `utilityProcess`:
  - solto;
  - no **AppImage**;
  - no **.deb**, fora do asar (`app.asar.unpacked`, com `asarUnpack`).

  Aparece como um processo "Utility" do próprio app.
- [x] 2. Quadros de 50 KB a 60 fps pela porta direta até a interface:

  | caminho | canais | atraso p50 / p95 | CPU do main |
  |---|---|---|---|
  | porta direta (novo) | 1 | 0,53 / 0,76 ms | 0% |
  | porta direta (novo) | 4 (240 quadros/s) | 0,63 / 1,04 ms | 0% |
  | pelo main, como hoje | 1 | 0,63 / 0,92 ms | 0,2% |
  | pelo main, como hoje | 4 | 0,94 / 1,95 ms | 0,5% |

  A porta do Electron entre processos sempre copia (não transfere ArrayBuffer), e mesmo assim é barato.
- [x] 3. Windows e Ubuntu 22.04 no GitHub (ramo `aero-core-rust`, workflow `aero-core-etapa0.yml`, 2026-12-13): compila, carrega no
  processo auxiliar solto e empacotado (Windows `win-unpacked`, Linux `linux-unpacked`), todos os quadros chegam.
  - Windows (máquina do GitHub, sem placa de verdade): 1 canal p50 0,36 ms / p95 0,54 ms; 4 canais p50 0,61 / p95 1,17 ms; main 0,1%.
  - Ubuntu 22.04: 1 canal p50 0,18 / p95 0,31 ms; 4 canais p50 0,11 / p95 0,29 ms; main ≤0,1%.
  - Lição: nenhum arquivo pode se chamar `aux`, `con`, `nul`, `prn`, `com1`... (nomes proibidos no Windows).
- **Etapa 0 concluída.**

### Etapa 1 — Linux: o módulo Rust usando o C atual
- Crate novo `desktop/aero-core-rs/`, com:
  - `build.rs` compilando `aero-kms.c` + `aero-core.c` (crate `cc`);
  - o FFmpeg 9.1 estático da Fase 2.
- O C deixa de ser programa: o `main()` vira funções:
  - `iniciar`;
  - `comando` (os mesmos K/B/C/X/Q);
  - `parar`;
  - um callback por pacote, no lugar do stdout, e outro por linha de estado, no lugar do stderr: PRONTO, TIPO, TOKEN, FONTE, TAXA, ERRO.
- O laço de captura roda num fio próprio do Rust, **dentro do processo auxiliar**.
- `kms.js` (main) ganha um terceiro jeito de abrir:
  - pelo módulo, quando ele existe e carrega;
  - senão o programa aero-core da Fase 2;
  - senão a captura normal.
- **O token do seletor** continua no `config.json` e nunca vai para o registro.

**Testes:**
- os testes de unidade atuais adaptados;
- `aero-core-real.cjs` pelo módulo;
- janela mudando de tamanho por 5 min;
- `medir-fase0.cjs`: os mesmos números (−3% no jogo, 58 fps com 1 canal).

**Pronto quando:** os números forem iguais ou melhores e nada aparecer como programa à parte.

**Resultado (2026-12-13) — Etapa 1 concluída:**
- **O C vira biblioteca.** Com `AERO_CORE_LIB`, o `aero-core.c`:
  - troca `write`/`read`/`poll`/`fprintf`/`fflush` por funções que entregam ao Rust;
  - mantém o `aero-kms.c` intacto (hash 177caaa4f869a22b);
  - continua compilando como programa sem a definição (Fase 2 de reserva).
- **O módulo** (`desktop/aero-core-rs`, 1,5 MB com o FFmpeg 9.1 embutido via `AERO_FFMPEG`):
  - roda o C num fio;
  - junta os pacotes "AK";
  - recebe comandos por um cano;
  - tem `hash()` para o app conferir a versão.
- **No app:**
  - `captura/core-auxiliar.js` é o processo auxiliar, um por captura, que sai quando ela acaba;
  - `kms.js` usa o módulo primeiro (sonda num auxiliar à parte, uma vez), depois o pronto, depois compila;
  - os quadros vão pela porta `kms-porta` direto para a interface;
  - `asarUnpack` de `captura/aero-core.node`.
- **Testes:**
  - teste de unidade com auxiliar falso (porta, comandos, token fora do registro, queda do auxiliar = fim da captura, versão
    diferente não vale);
  - **teste real no Electron:** módulo usado, nenhum programa aero-core rodando, captura num processo auxiliar, imagem decodificada do
    outro lado, token lembrado e fora do registro.
- **Medição** (um atrás do outro, mesmo PC; a base estava em ~206 fps porque o PC estava mais ocupado que na Fase 1):

  | | 1 canal | 2 canais | 4 canais |
  |---|---|---|---|
  | programa C (antes) | jogo −3%, 55 fps | −2%, 42 fps cada | −1%, 29 fps cada |
  | módulo Rust | jogo −2%, 58 fps | −1%, 44 fps cada | −2%, 29 fps cada |

- **Janela mudando de tamanho por 5 min** pelo módulo: ~76 trocas, 17.860 quadros, nenhum erro de decodificação, nada caiu.

### Etapa 2 — Linux: entregar
- CI do Linux:
  - instala o Rust;
  - compila o FFmpeg estático;
  - compila o módulo;
  - o electron-builder leva o `.node` fora do asar.
- **Máquina do CI:** `ubuntu-22.04` (glibc mais antiga = abre em mais distribuições). O passo tem `continue-on-error`: se falhar, o
  pacote sai como hoje.
- Tirar o que fica sobrando:
  - a compilação no PC do usuário (Fase 1);
  - o programa aero-core da Fase 2 (só depois de o módulo rodar em um lançamento).

**Pronto quando:** o pacote de teste (deploy teste) abre o módulo aqui e o teste real passa com o AppImage e com o .deb.

**Resultado (2026-12-13) — Etapa 2 concluída (rodada de teste no ramo `aero-core-rust`, sem publicar):**
- Job `aero-core-linux` no Ubuntu 22.04: FFmpeg 9.1 estático + módulo Rust + programa de reserva; confere que o módulo carrega, é do
  mesmo código e não depende do FFmpeg do sistema. Tudo verde: Windows, Linux e Android também.
- Dois ajustes para o PipeWire 0.3.48 do 22.04: `spa/param/buffers.h` opcional e o modificador da imagem lido do próprio formato
  (sem `SPA_VIDEO_FLAG_MODIFIER`).
- AppImage e .deb do GitHub: `app.asar.unpacked/captura/aero-core.node` + `resources/nativo/aero-core`; o módulo feito no 22.04
  carrega neste Arch e é do mesmo código do pacote.
- A rodada de teste (sem tag) guarda os pacotes por 3 dias (`pacotes-<sistema>`).
- Achado e corrigido: com o aero-core o controle remoto não sabia qual monitor foi escolhido (o mouse ia para o principal). Agora o
  portal informa a posição (`POSICAO x y w h`) e o main escolhe o monitor certo. Janela: o Wayland não informa a posição (igual a antes).

## Compatibilidade e máquinas fracas (pedido do usuário, 2026-12-13)
- **Quem assiste não depende do sistema de quem transmite.** O vídeo é H.264 comum pelo WebRTC. Linux↔Windows, Windows↔Windows,
  Linux↔Linux e qualquer distribuição recebem o mesmo vídeo. O controle remoto continua sendo o de hoje (entrada do Linux e do Windows).
- **Quem transmite precisa de um codificador de vídeo na placa** para o caminho leve:
  - Intel integrada (Quick Sync / VA-API);
  - AMD (integrada ou não);
  - NVIDIA no Windows (NVENC).

  Sem ele (NVIDIA no Linux com driver proprietário, placa muito antiga): a captura normal de hoje, mais pesada.
- **A fazer:**
  - testar numa Intel integrada (VA-API com o driver iHD/i965);
  - escolher a placa que codifica em notebooks com duas placas;
  - no Linux com NVIDIA, avaliar NVENC pelo FFmpeg (o módulo poderia usar `h264_nvenc` quando não houver VA-API).
- Quem assiste: decodificação H.264 pela placa existe em praticamente qualquer PC e celular. A qualidade de cada pessoa já se ajusta
  sozinha à internet e ao aparelho dela (canal menor só para ela), sem mexer em quem transmite.
- **Bateria entre sistemas** (antes de ir para todo mundo):
  - Linux→Linux: dá para testar aqui;
  - Linux→Windows, Windows→Linux e Windows→Windows: precisam de um PC Windows de verdade (máquinas do GitHub não têm placa).

### Etapa 3 — Windows: captura e codificação em Rust (do zero)
- **Captura:**
  - Windows.Graphics.Capture (crate oficial `windows`): tela **ou janela**, textura D3D11 na memória da placa;
  - sem borda amarela onde o Windows deixa (`IsBorderRequired = false`, Windows 11 / 10 novo);
  - cursor ligado.
- **Reserva:** Desktop Duplication (a mesma do ddagrab de hoje) para a tela inteira quando a WGC não servir:
  - jogo em tela cheia exclusiva antigo;
  - Windows 10 antigo.
- **Codificação:** FFmpeg (libavcodec estático):
  - `h264_nvenc` / `h264_amf` / `h264_qsv`, testados na hora (como hoje);
  - entrada `d3d11` direto da captura (sem voltar para a memória comum);
  - reduzir tamanho com `scale_d3d11`.
  - Diferente do ffmpeg.exe de hoje, **dá para pedir quadro inteiro na hora** e **mudar a taxa sem abrir outro processo**.
- **Seletor:** o do próprio Aero (o de hoje). O módulo recebe qual tela ou janela (id do Electron → HWND / HMONITOR).
- **No main:** `windows.js` passa a abrir o módulo. O ffmpeg.exe baixado fica de reserva até o módulo rodar em um lançamento,
  depois sai.

**Testes:**
- CI do Windows: compila e um teste de captura sem placa de vídeo de verdade (a do CI é simulada: sem NVENC/AMF; testa captura e o
  caminho de reserva);
- **o fps em jogo precisa de alguém com Windows** (pacote do deploy teste + `medir-fase0` adaptado para Windows).

**Pronto quando:** CI verde e a medição numa máquina Windows de verdade (NVIDIA e AMD de preferência) bater a meta.

**Como ficou (2026-12-13, primeira versão):**
- Codificação pelo **Media Foundation** em vez do FFmpeg: já vem no Windows, usa o codificador da placa (NVIDIA, AMD, Intel, até
  integradas), sem baixar nem embutir nada. O FFmpeg MSVC ficou como plano B (não precisou).
- Caminho: WGC (tela; janela já aceita `--janela HWND`) → cópia na placa → **processador de vídeo da placa** (BGRA → NV12 no tamanho
  de cada canal, BT.709 16–235) → codificador da placa. A imagem nunca sai da memória da placa.
- Mesmos pacotes "AK", avisos e comandos do Linux (K/B/C/X/Q), até 8 canais; tela parada repete 1 quadro por segundo; mudou o
  tamanho da janela → refaz tudo no tamanho novo; quadro inteiro sem SPS/PPS ganha o cabeçalho na frente.
- Só codificador **da placa** (o de software pesaria no processador do jogo). Sem ele → a captura de antes (ffmpeg baixado).
- `windows-core.js`: módulo primeiro (processo auxiliar, monitor certo pelo ponto do monitor em pixels reais); se não carregar ou não
  mostrar imagem em 8 s, a de antes assume na hora; 3 falhas seguidas → fica na de antes até reabrir o app. Teste 112.
- Conferir aqui: `~/aero-testes/rust-win/conferir.sh` (Rust oficial só nessa pasta, alvo Windows) — confere a compilação sem o GitHub.
- CI: o job do Windows compila o módulo e roda `testes/desempenho/core-windows-teste.cjs` (captura de verdade na máquina do GitHub, com
  o codificador de software só no modo `--teste`).
- **Resultado no GitHub (Windows Server 2025, placa virtual Hyper-V):**
  - o módulo compila (573 KB) e vai dentro do instalador e do portátil (`app.asar.unpacked/captura/aero-core.node`);
  - captura de verdade 8 de 8 vezes: PRONTO, canal 0 (960x720) e canal 1 (480x360) por comando, troca de taxa, quadro inteiro com
    SPS/PPS, fim limpo; o H.264 abre no ffprobe (High) e a imagem tem as cores certas e o cursor;
  - a placa virtual não tem processador de vídeo (nem a simulada WARP): ali a conversão foi pelo processador, **só no modo de teste**.
    O caminho do processador de vídeo da placa só roda num PC de verdade.
- **Dois cuidados que o teste achou:**
  - soltar as funções do JavaScript no fio da captura derrubava o processo: `fimDoFio` fica com elas (o auxiliar sai logo depois);
  - `MFShutdown` no fim derrubava 1 em 3 (fios internos do Media Foundation ainda terminando): não desliga; o Windows limpa ao sair.
- Uma referência a mais por quadro na conversão da placa (clone do `D3D11_VIDEO_PROCESSOR_STREAM`) foi corrigida antes de rodar.
- **Falta:** Desktop Duplication de reserva (jogo em tela cheia exclusiva), janela pelo seletor do Aero, e a medição num PC Windows de
  verdade.

### Etapa 4 — Windows: entregar
- CI do Windows: Rust + FFmpeg estático (MSVC) + módulo; `asarUnpack` no instalador e no portátil.
- Lançamento como **teste** primeiro (deploy teste), depois público.

### Etapa 5 — Trocar o C do Linux por Rust, aos poucos
Uma peça por vez, cada uma medida antes de trocar a próxima:
1. portal (`ashpd`);
2. PipeWire (`pipewire-rs`);
3. EGL e VA-API.

**Pronto quando:** não sobrar C, com os mesmos números.

### Etapa 6 — Limpeza e documentação
- Tirar código morto (aero-core programa, compilação no PC, ffmpeg.exe baixado).
- Atualizar AERO-CORE.md, memória e changelog.

---

## O que pode dar errado (e o que fazer)

| # | Risco | Chance | Efeito | Como evitar / plano B |
|---|---|---|---|---|
| 1 | O módulo `.node` não carrega no `utilityProcess` do Electron 45 empacotado (asar, caminho, ABI) | baixa | sem módulo | napi-rs usa N-API (não depende da versão do Electron); `asarUnpack`; **provado na Etapa 0** antes de tudo |
| 2 | Passar quadros por MessagePort custa mais que o caminho de hoje | baixa | CPU a mais | medir na Etapa 0; plano B: transferir o ArrayBuffer (sem cópia) ou juntar 2 quadros por mensagem |
| 3 | Driver da placa trava/derruba o processo auxiliar | média | a transmissão para | o app volta para a captura normal sozinho (já existe para o aero-kms); registro no log, sem aviso novo na tela |
| 4 | Código C dentro do Rust com erro de memória derruba o auxiliar | média (é o C de hoje, que já roda) | igual ao 3 | igual ao 3; some de vez na Etapa 5 |
| 5 | FFmpeg 9.1 não compila no Ubuntu do CI (libva mais velha) | média | Linux sem módulo | `continue-on-error`; plano B: compilar a libva junto ou usar FFmpeg 8.x |
| 6 | glibc: o módulo feito no CI não abre em distribuição antiga | média | essas pessoas ficam na captura normal | compilar no `ubuntu-22.04`; registrar no log quem caiu nisso |
| 7 | Sem compilar no PC do usuário, quem hoje compila (Fase 1) perde o aero-core se o pronto não abrir | baixa | captura normal | manter o programa da Fase 2 como reserva por um lançamento; decidir com o registro |
| 8 | Windows: borda amarela na captura | certa no Windows 10 antigo | estética | `IsBorderRequired=false` onde dá; no resto, Desktop Duplication para tela inteira |
| 9 | Windows: jogo em tela cheia exclusiva sai preto na WGC | média | tela preta | Desktop Duplication de reserva; detectar quadro preto/parado e trocar sozinho |
| 10 | Windows: notebook com duas placas (Intel + NVIDIA): a captura vem numa, o codificador está na outra | média | quadros lentos ou falha | copiar entre placas só quando precisa; preferir o codificador da placa que mostra a tela |
| 11 | Windows: janelas com proteção (Netflix, DRM) saem pretas | certa | preto | é do Windows; igual ao de hoje (`protegida`) |
| 12 | Windows: HDR ligado deixa as cores lavadas | média | cores erradas | converter para 8 bits na placa (como o Linux faz com os 10 bits) |
| 13 | Windows: antivírus estranha um módulo novo que captura a tela | baixa/média | bloqueio ou atraso ao abrir | o módulo fica dentro do app instalado (não é baixado); reserva: captura normal. Assinatura de código ajudaria (custo, decidir depois) |
| 14 | Compilar FFmpeg estático para Windows (MSVC) no CI é trabalhoso | alta | atraso na Etapa 4 | fazer isso cedo (junto da Etapa 0, item 3); plano B: Media Foundation (já vem no Windows) para codificar |
| 15 | Não consigo medir fps em jogo no Windows daqui | certa | sem número confiável | pacote de teste + roteiro curto de medição para alguém com Windows (você indica quem) |
| 16 | Licença: FFmpeg (LGPL) embutido num app MIT | — | obrigação legal | FFmpeg sem `--enable-gpl` (já é assim); citar o FFmpeg e a versão no "Sobre"/README; o código do Aero é aberto, então dá para trocar o FFmpeg |
| 17 | CI mais lento (Rust + FFmpeg) | certa | lançamento uns minutos mais demorado | guardar o FFmpeg compilado em cache no CI |
| 18 | Mudança no `aero-kms.c` força reinstalar a captura direta com senha | — | senha para todo mundo | **não mexer no `aero-kms.c`**; o que for preciso vai no `aero-core.c` ou no Rust |
| 19 | Token do seletor aparecer no registro | — | privacidade | mesmo cuidado de hoje (teste que confere que o token não vai para o log) |
| 20 | Regressão na chamada/tela por mudar o caminho dos quadros | baixa | a tela de quem assiste | bateria atual (kms-*, chamada, só-quem-vê, volta-rápida, tela-verde) a cada etapa |

## O que eu não consigo testar daqui
- **fps em jogo no Windows**, e as placas NVIDIA/Intel: preciso de alguém com Windows.
- **Distribuições Linux diferentes** da sua (Ubuntu, Fedora, Mint): dá para cobrir em parte com o CI.
- **Notebooks com duas placas.**

## Decisões que são suas
1. Quem testa no Windows (e com qual placa).
2. Se o programa aero-core da Fase 2 vai no próximo lançamento (1.0.25) ou se esperamos o módulo Rust.
3. Assinatura de código no Windows (custo anual), se o antivírus der problema.

## Regras de sempre
- **Lançamentos e instalação:**
  - Nada é lançado sem você pedir.
  - Windows nunca pode quebrar: tudo novo tem reserva.
  - Sem senha.
- **Avisos e privacidade:**
  - Casos técnicos vão só para o registro.
  - O token nunca vai para o registro.
- **Desempenho:**
  - Tudo P2P.
  - O jogo vem primeiro.
