# Transmissão de tela nova do Aero (Aero Core) — o plano

Escrito em 2026-12-14 a partir de toda a conversa com o Ryan. Este é o documento de referência: o que ficou decidido, por que, o que vai ser
feito em cada passo e o que se espera no fim. Complementa `AERO-CORE.md` (motor no Linux, medições) e `AERO-CORE-RUST.md` (motor em Rust).

---

## 1. O objetivo, nas palavras do Ryan

- Ser a melhor transmissão de tela do mundo: melhor que Discord, Steam, NVIDIA, AMD, OBS, Sunshine/Moonlight e Parsec.
- **Para quem transmite:** pesar só o mesmo que gravar a tela (OBS, ShadowPlay, AMD, GPU Screen Recorder, Medal). No máximo **3 a 5 fps a
  menos** no jogo, e **isso não pode crescer** com mais gente assistindo. Hoje cada pessoa a mais tira mais fps (ex.: 7 → 14 → 24).
- **Para quem assiste:** leve como um vídeo do YouTube, inclusive em PC fraco, PC só com placa integrada e celular.
- **Mesma qualidade para todos com internet boa:** 4 pessoas assistindo a tela de uma quinta, todas com internet boa, veem **a mesma
  transmissão**: mesma resolução, mesma nitidez, mesma fluidez.
- **Internet fraca pesa só para quem a tem:** nunca baixa a qualidade de outra pessoa, nunca pesa para quem transmite.
- **Internets diferentes, estados e países diferentes**, não só a mesma rede.
- **Tudo direto (P2P):** quem transmite é a antena e manda para cada pessoa. Nada de mídia passando por servidor; o TURN (servidor de
  reserva do Cloudflare) laga, trava e custa. Nada pesado no Worker.
- **Sem repasse entre quem assiste:** ninguém repassa a tela para outro (decisão do Ryan: risco de perder qualidade e de bugar).
- **Os dois modos iguais:** modo jogo e modo normal são a mesma transmissão; a única diferença é que no modo jogo quem assiste controla.
- **Estabilidade:** sem tela verde, sem tela preta, sem travar, sem lag, sem gente sumindo ou bugando na reconexão. Quando a internet
  melhora, a imagem **volta sozinha, rápido e sem salto brusco**.
- **Windows e Linux, em qualquer combinação** (Linux→Windows, Windows→Linux, Windows→Windows, Linux→Linux, distros diferentes).
- **IP de ninguém visível:** a conexão é direta, mas o IP não pode chegar à outra pessoa pelo Aero (nem pelo "inspecionar").
- **Tudo embutido no app:** nada de programa à parte nem VPN de fora. Bibliotecas entram no app; o que não existir, a gente cria.

---

## 2. O que está errado hoje (diagnóstico)

| Problema | Causa encontrada |
|---|---|
| Pesa mais a cada pessoa | Modo normal: o Chrome **codifica a tela uma vez por pessoa**. Modo jogo: cada qualidade diferente é **mais um codificador** (medido no Linux: tela a 58 fps com 1 qualidade, 51 com 2, 30 com 4) |
| Tela preta no modo jogo (1.0.25) e tela que "não volta" quando a internet oscila | O servidor **descartava calado qualquer mensagem acima de 16 KB**. A combinação da conexão com a tela (e a de "achar outro caminho" quando a internet oscila) passa disso num app de verdade. Ficava "oferta sem resposta" e só voltava quando o app refazia tudo do zero (~45 s a 1 min). Provado em teste (`testes/navegador/tela-preta-1026.cjs`): servidor antigo = 0 quadros; corrigido = 60 fps |
| "Meu PC não está dando conta de decodificar" com 0,7 ms por quadro (RX 580, RTX 3050) | Quem assiste segura 0,2 s de folga de propósito (como um vídeo); a regra contava essa folga como "fila de PC lento" (limite 120 ms). O aviso fazia quem transmite **baixar a qualidade à toa** a cada 3 s |
| Qualidade demora para voltar | Somam-se os dois acima + a subida em degraus depois de cada aperto |
| Tela do amigo da RTX 3050 a 1–5 fps | O módulo novo **capturou a ~60 fps** na placa dele (registro da 1.0.25); os quadros não chegavam pelos problemas acima. Antes da 1.0.25, mesma causa provável |
| Tela do amigo da RTX 4070 (monitor 2K/3K) com qualidade ruim | **Ainda sem diagnóstico**: falta o registro dele transmitindo |

Correções já feitas na pasta de trabalho, **ainda não publicadas** (decisão do Ryan: entram junto com a transmissão nova):
- servidor aceita mensagens da chamada até 128 KB (`servidor/src/hub.js`, `servidor/src/social.js`);
- a regra do "PC não dá conta" desconta a folga de propósito (`app/js/sala.js`);
- aviso no registro se uma negociação passar de 100 KB (`app/js/chamada.js`).

---

## 3. Como vai funcionar (a arquitetura)

### 3.1 Uma captura e uma codificação, sempre
- A placa captura e codifica a tela **uma vez só**, como o OBS. Vale para os dois modos, tela inteira e janela, Windows e Linux.
  - Linux: portal + PipeWire + VA-API (o Aero Core de hoje), sem senha.
  - Windows: Windows.Graphics.Capture + conversão na placa + codificador da placa (Media Foundation: NVENC, AMF, Quick Sync).
- O vídeo pronto é **copiado** para a conexão de cada pessoa. Copiar não gasta placa: são os mesmos pacotes indo pela internet.
- Acabam os codificadores por pessoa e o caminho do Chrome para transmitir. 1 ou 10 pessoas assistindo pesam igual.
- Custo já medido no Linux (RX 580, jogo a 238 fps): **−3,2%** com uma codificação. Windows: falta medir.

### 3.2 Todos recebem exatamente o mesmo vídeo
- Mesma imagem, mesma resolução, mesma nitidez, mesma fluidez para quem tem internet boa.
- A qualidade (taxa) é decidida pela **internet de envio de quem transmite** e pelas pessoas que estão bem. Nunca por quem está pior.

### 3.3 Internet fraca: menos quadros só para ela, sem peso para ninguém
- A placa monta o vídeo de modo que **metade dos quadros possa ser pulada** sem estragar a imagem (quadros que não servem de base para
  nenhum outro). E um em cada quatro, para um degrau a mais.
- Quem tem internet fraca recebe **o mesmo vídeo, mesma resolução e mesma nitidez, com 30 ou 15 fps** em vez de 60.
- Não custa nada para quem transmite (o quadro só deixa de ser enviado para aquela pessoa) e não muda nada para os outros.
- **Decisão do Ryan:** preferir sempre o mais leve. Por isso, com internet fraca a pessoa perde fluidez e não nitidez. A alternativa
  (perder nitidez e manter os quadros) exigiria uma segunda codificação e pesaria para quem transmite, então não entra.
- **Volta suave:** assim que a internet melhora, sobe de 15 → 30 → 60 fps em poucos segundos, sem salto brusco e sem tela verde (os
  quadros pulados nunca deixam a imagem quebrada, porque nenhum outro depende deles).

### 3.4 Perdeu um pedaço: conserta só para quem perdeu
- Quem transmite guarda um instante do que mandou e **reenvia só para quem perdeu** (cada conexão tem o seu reenvio).
- Hoje, quando alguém perde a imagem, pede um quadro inteiro e todo mundo paga por ele. Passa a ser uma **renovação gradual**: a
  imagem de quem perdeu se recompõe em cerca de 1 segundo, sem pesar para os outros. Quadro inteiro só em último caso, com limite.
- Nunca mostrar imagem quebrada (verde): quem assiste só exibe a partir de uma imagem completa.

### 3.5 Voltar rápido quando a internet oscila
- Mensagens de negociação pequenas e sempre aceitas (correção dos 16 KB, dos dois lados: o app passa a mandar só os formatos de vídeo
  que usa de verdade, então fica bem abaixo do limite mesmo antes do servidor novo).
- "Achar outro caminho" sem derrubar o vídeo: em cerca de 1 s depois que a internet volta.
- A qualidade volta direto para o nível bom de antes (não recomeça do zero), depois sobe aos poucos.
- Ninguém some nem fica bugado na tela dos outros: cada conexão se refaz sozinha, sem mexer nas outras.

### 3.6 Conexão direta com todo mundo, como o Tailscale, embutida no Aero
- Cada pessoa da chamada liga direto com cada uma (como hoje). A tela vai de quem transmite para cada uma; **sem repasse**.
- Para a conexão direta funcionar em mais casas (hoje, quando ela falha, entra o servidor de reserva):
  - **abrir a porta no roteador pelo próprio Aero** (UPnP / NAT-PMP / PCP, como o Tailscale e os jogos fazem);
  - **IPv6**: muitas operadoras no Brasil já entregam; com ele a conexão direta quase sempre funciona;
  - **adivinhar a porta** nos roteadores mais difíceis (a técnica que o Tailscale usa contra NAT "simétrico").
- O servidor de reserva (TURN) fica **só para o caso raro em que nada disso funcionar**, só para aquela pessoa, e volta para a direta
  sozinho quando der (regra que já existe).

### 3.6.1 Quando precisar do servidor de reserva: eficiência, não corte (decisão do Ryan)
- Nunca tirar qualidade nem fluidez para economizar. Gastar o mínimo pelo jeito de mandar:
  - **taxa variável com teto** em vez de taxa fixa: tela parada ou pouco movimento gasta quase nada (hoje a placa manda taxa fixa, CBR,
    mesmo quando a imagem não muda); movimento forte usa o necessário, com a mesma qualidade;
  - **tela parada manda quase nada** (já repete um quadro por segundo; manter);
  - **sem redundância extra** (FEC/RED) nesse caminho: só reenvio do que se perdeu (NACK);
  - **renovação gradual** em vez de quadros inteiros (que são os pacotes mais pesados);
  - **nada para quem não está vendo** (já existe desde a 1.0.25);
  - **pelo UDP**, nunca TCP/TLS (menos sobra e menos lag);
  - formato mais eficiente (H.265/AV1, 30–50% menos dados com a mesma qualidade) **só se todos os aparelhos que assistem decodificarem
    pela placa**; hoje o Chrome do Linux não decodifica H.265 na chamada, então começa em H.264.
- Essas mesmas economias valem para todo mundo (também diminuem a internet de envio de quem transmite).

### 3.6.2 Trocar qualidade, fps, tela ou modo no meio (pedido do Ryan: estável em todas)
- Trocar resolução (1080p, 1440p, 4K), fps (60, 120, 240), tela/janela ou modo **não derruba nada**: a captura e as conexões continuam;
  só o codificador é reconfigurado no lugar e a troca entra num quadro inteiro (nunca imagem quebrada/verde). Engasgo de ~1 quadro.
  Hoje (captura direta) a troca reinicia o programa da captura: isso acaba.
- **Todas as opções de qualidade do app continuam aparecendo** (decisão do Ryan: não mexer no layout da escolha de qualidade).
- **Teste da placa uma vez só, rápido:** roda em segundo plano, com prioridade baixa, em 2–3 s, sem travar o PC; o resultado fica guardado
  e só é refeito quando a placa ou o driver mudam (não a cada abertura nem a cada update). Nunca roda com um jogo aberto.
- **Aviso único:** ao escolher uma qualidade que o teste diz que o PC talvez não aguente, aparece UMA vez um aviso curto ("Talvez o seu
  computador não aguente esta qualidade; uma menor fica melhor para quem assiste"), com "Não mostrar de novo". A escolha da pessoa vale
  mesmo assim. (Pedido explícito do Ryan: é a exceção à regra de não criar avisos novos na tela.)
- Quem assiste num aparelho que não decodifica a resolução escolhida pela placa recebe menos quadros (3.3), nunca imagem quebrada.
- Teste do passo 1/4: trocar entre todas as opções do app várias vezes seguidas, com gente assistindo, sem verde/preta/queda.

### 3.6.3 Parado e de repente muito movimento (alt+tab da área de trabalho para o jogo)
- Com a taxa variável, a tela parada gasta pouco, mas **o teto continua reservado**: a conexão já sabe quanto aguenta, então o primeiro
  quadro do jogo já pode usar a taxa toda. A placa ajusta a taxa quadro a quadro: a troca leva 1–2 quadros (imperceptível).
- Para o teto não "esfriar" enquanto a tela fica parada, a conexão mede a internet de tempos em tempos (sondagem leve do próprio WebRTC
  quando quem envia está abaixo do teto) e o Aero guarda o último nível bom (já existe desde a 1.0.25).
- Só se a internet de quem assiste não aguentar o pico é que ela desce (para essa pessoa, por quadros: 3.3), em menos de 1 s.
- Teste: tela parada por 2 min e troca para movimento forte; medir quantos quadros levam até a qualidade cheia.

### 3.7 IP escondido (decisão do Ryan: direta, com o IP escondido dentro do Aero)
- A montagem da conexão vai para o **motor nativo** (Aero Core, em Rust), por baixo da parte que a pessoa vê.
- Os endereços vão **criptografados de ponta a ponta** entre os dois motores. O servidor só repassa um pacote fechado, que nem ele lê.
- A interface, o "inspecionar elemento", o diagnóstico e os registros **nunca recebem o IP**. Ferramentas de inspeção travadas no app
  publicado.
- Limite que nenhum programa fura (vale para Tailscale, Sunshine, Parsec): numa conexão direta, um programa de rede do próprio sistema
  (Wireshark, `netstat`, Monitor de Recursos) vê o endereço. Pelo Aero, ninguém vê nem copia.

---

## 4. Os passos

Cada passo termina com teste automático e, quando der, medição de verdade. Nada é publicado sem o Ryan pedir.

### Passo 1 — Uma codificação só, nos dois modos
- Modo normal passa pelo Aero Core (tela inteira e janela), Linux e Windows. No Windows, janela pelo `--janela` do módulo.
- Fim dos canais por pessoa: um codificador, o mesmo vídeo para todos.
- O seletor de tela/janela do Aero continua igual para quem usa.
- **Pronto quando:** com 1, 2, 3 e 4 pessoas assistindo, o jogo perde o mesmo (±1 fps) e todas recebem o mesmo vídeo.

### Passo 2 — Quadros que podem ser pulados (internet fraca)
- Linux (começando pela RX 580, que medimos aqui): o Aero Core passa a comandar o codificador da placa direto (VA-API, em Rust), escolhendo
  qual quadro serve de base para o próximo. A RX 580 não faz camadas sozinha, mas deixa escolher a base; isso basta.
- Windows: camadas pelo Media Foundation onde a placa oferecer; onde não oferecer, o mesmo jeito do Linux (marcar quadro a quadro).
- Para cada pessoa, decide 60 / 30 / 15 fps pela internet dela, subindo e descendo suave.
- **Pronto quando:** uma pessoa com internet apertada (simulada) cai para 30/15 fps sem verde, as outras seguem a 60, e quem transmite não
  perde nada a mais.

### Passo 3 — Reenvio e renovação só para quem perdeu
- Reenvio por conexão; renovação gradual da imagem em vez de quadro inteiro para todos; limite para quadros inteiros.
- **Pronto quando:** com perda simulada numa pessoa, as outras não têm nenhum engasgo e a imagem dela volta em ~1 s, sem verde.

### Passo 4 — Voltar rápido
- Negociação pequena (só os formatos usados) + servidor aceitando até 128 KB; reconexão sem derrubar o vídeo; qualidade voltando ao
  nível bom de antes.
- **Pronto quando:** derrubando e voltando a internet de quem assiste (e de quem transmite), a imagem volta em poucos segundos, sem verde,
  sem ninguém sumir; repetido várias vezes seguidas.

### Passo 5 — Conexão direta em mais casas, com o IP escondido
- Montagem da conexão no motor nativo, endereços criptografados de ponta a ponta, interface sem IP, inspeção travada.
- Porta aberta no roteador (UPnP/NAT-PMP/PCP), IPv6, adivinhação de porta.
- **Pronto quando:** em nenhum lugar do Aero aparece um IP (conferido por teste que varre interface, registros e diagnóstico), e a
  conexão direta liga nos casos em que hoje precisa do servidor de reserva.

### Passo 6 — Medir de verdade e acertar
- Fps do jogo transmitindo, comparado com gravar pelo OBS: Linux (RX 580) e Windows (RTX 3050 e RTX 4070 dos amigos).
- 3 a 5 amigos assistindo, em estados diferentes, internets diferentes.
- Monitor 2K/3K (RTX 4070): qualidade alta de verdade.
- PC fraco e celular assistindo: leve como um vídeo.
- Só depois disso, com o Ryan pedindo, o lançamento.

---

## 5. Riscos e limites (com sinceridade)

- **Internet de envio de quem transmite:** é a única coisa que cresce com mais gente (uma cópia por pessoa: ~12 Mbps × pessoas em 1080p60).
  Quem tem envio fraco não transmite bem para muita gente; aí todo mundo recebe numa taxa que caiba.
- **Conexão direta em 100% das casas não existe:** com as duas pontas atrás de operadoras muito fechadas (CGNAT dos dois lados), às vezes
  nem o Tailscale consegue direto (ele usa os próprios servidores de repasse nesse caso). Os passos acima cobrem a grande maioria; o
  servidor de reserva fica só para o resto, só para quem precisar.
- **Camadas no codificador:** a RX 580 não faz sozinha (conferido: `max_num_temporal_layers = 1`), por isso o Aero Core vai comandar o
  codificador direto. No Windows, falta conferir AMD e Intel.
- **IP:** escondido de tudo no Aero; programa de rede do sistema sempre vê numa conexão direta.
- **Windows real:** o caminho pela placa foi visto funcionando no PC do amigo da RTX 3050 (~60 fps capturados), mas o fps do jogo ainda
  não foi medido.
- **Celular e navegador:** assistem; transmitir por eles continua pelo caminho de hoje.

---

## 6. Expectativas finais

- **Quem transmite:** perde **no máximo 3 a 5 fps** no jogo (no Linux já medimos −3,2%), **igual com 1 ou com 10 pessoas** assistindo,
  nos dois modos.
- **Quem assiste com internet boa:** todos com **a mesma imagem, a mesma resolução e a mesma fluidez** (até 1080p60, 1440p60 com o
  Donator), leve como um vídeo do YouTube.
- **Quem assiste com internet fraca:** a mesma imagem nítida com menos quadros, só para ela; volta para 60 sozinha e suave quando a
  internet melhora. Sem custo para ninguém.
- **Oscilação e reconexão:** a imagem volta em poucos segundos, sem tela verde, sem tela preta, sem ninguém sumir.
- **Conexão:** direta entre todos, sem servidor no meio na grande maioria dos casos, sem pesar no Worker.
- **IP:** ninguém vê nem copia o IP de ninguém pelo Aero.
- **Windows e Linux em qualquer combinação**, distros diferentes.

---

## 7. Revisão completa: conflitos, o que pode dar errado e a solução de cada um

Regra da revisão (pedido do Ryan): não tirar nada do plano; cada conflito ganha uma solução que mantém as duas coisas.

### 7.1 Conflitos entre partes do plano

| # | Conflito | Solução (sem tirar nada) |
|---|---|---|
| C1 | **Uma codificação só** × **quem assiste num aparelho que não abre aquela resolução** (ex.: 4K num celular antigo) | A escolha de quem transmite vale para todos. Quase toda placa/celular desde ~2016 abre 4K em H.264; quem não abrir recebe menos quadros (3.3) e, se nem assim, vê na própria tela "seu aparelho não abre esta resolução" (só para ele; quem transmite fica sabendo pelo registro, sem aviso novo) |
| C2 | **Uma codificação só** × **pedidos de quadro inteiro** (quando alguém perde a imagem, o quadro inteiro sai para TODOS: pico de dados e de envio) | Ordem fixa: 1º reenvio do pedaço perdido (só para quem perdeu); 2º renovação gradual; 3º quadro inteiro só em último caso, juntando pedidos (no máximo um a cada 2 s). Quadro inteiro sempre ao entrar alguém novo e ao trocar resolução (momentos raros) |
| C3 | **Mesma qualidade para todos** × **internet de envio de quem transmite** (N cópias podem não caber) | O Aero mede o envio. Se não couber, primeiro tira quadros de quem está pior (3.3, a cópia dessa pessoa fica 40–60% menor); só se ainda não couber baixa a taxa de todos (aí é a internet de quem transmite que não aguenta: regra combinada) |
| C4 | **Mandar cópias para todos** × **o próprio jogo online de quem transmite** (o envio cheio dá lag/ping alto no jogo dele) | Teto total de envio em ~75% do que a internet aguenta, deixando folga para o jogo; os pacotes da tela marcados como menos urgentes que os do jogo. O jogo vem primeiro (regra antiga do Aero) |
| C5 | **Taxa variável (economia)** × **alt+tab para movimento forte** | O teto fica reservado e a conexão é sondada enquanto a tela está parada (3.6.3); a placa sobe a taxa em 1–2 quadros |
| C6 | **Taxa variável** × **picos enchendo a internet de quem assiste** | O próprio WebRTC espaça os pacotes (pacer) por conexão; o pico é limitado (no máximo ~2x a taxa média por meio segundo); quem não aguenta desce por quadros só para si |
| C7 | **Quadros que podem ser pulados** × **controle no modo jogo** (menos quadros = mais atraso para quem controla) | Quem controla tem prioridade: é o último a perder quadros; se precisar, a tela de quem controla desce de 60 para 30 sem passar por 15 enquanto a internet aguentar |
| C8 | **Quadros que podem ser pulados** × **placas que não deixam escolher a base** | O Aero Core comanda o codificador direto (VA-API/Media Foundation). Se uma placa/driver não deixar, reserva: UMA versão leve dividida por todos que precisarem (custo fixo pequeno, não cresce por pessoa), e o registro diz qual placa caiu nisso |
| C9 | **IP escondido** × **o WebRTC rodar dentro da interface** (a interface do Chrome enxerga os endereços nas estatísticas da conexão) | Fase A (logo): inspeção travada no app publicado, IP nunca em registro/diagnóstico/tela, endereços criptografados de ponta a ponta na ida pelo servidor. Fase B (com o motor em Rust): a conexão inteira vai para o motor nativo e a interface só recebe a imagem pronta. Até a fase B, quem abrir o app desmontado conseguiria; pelo Aero normal, não |
| C10 | **Adivinhar porta (técnica do Tailscale)** × **o WebRTC do Chrome escolhe as portas sozinho** | Adivinhar porta só funciona com a conexão no motor nativo (fase B do C9). Antes disso: abrir porta no roteador (UPnP/NAT-PMP/PCP) na porta que o WebRTC já escolheu e IPv6, que funcionam com o WebRTC atual |
| C11 | **Abrir porta no roteador** × **segurança** | Só a porta UDP daquela chamada, por tempo curto (renovada enquanto a chamada existe), fechada ao sair; nunca portas fixas; nunca no celular/navegador |
| C12 | **Nada para quem não está vendo** (1.0.25) × **voltar rápido** | Com uma codificação só não existe quadro inteiro "só dela": ao voltar a ver, usa a renovação gradual + quadro inteiro juntado (C2). Volta em ~0,5–1 s, sem pico para os outros |
| C13 | **Teste da placa uma vez só** × **driver/placa trocados** | O resultado guarda a placa e a versão do driver; se mudar, testa de novo (2–3 s, em segundo plano) |
| C14 | **Aviso único de qualidade** × **regra de não criar avisos novos** | Exceção pedida pelo Ryan; só esse, com "Não mostrar de novo" |
| C15 | **Versões misturadas na mesma chamada** (gente com a 1.0.25 e gente com a nova) | O vídeo continua H.264 comum (as antigas abrem); os sinais novos são opcionais. **O servidor (limite de 128 KB) tem de ir ao ar antes do app novo**, porque a 1.0.25 também sofre com os 16 KB |

### 7.2 O que pode dar errado e como resolver

**Captura (quem transmite)**
- *Jogo em tela cheia exclusiva no Windows* (Windows.Graphics.Capture às vezes entrega preto ou congela): reserva pela duplicação da área de
  trabalho (Desktop Duplication), escolhida sozinha quando chegam quadros pretos/parados; essa é a regra que o Aero já usava (0.8.4).
- *Janela minimizada*: Windows e Linux param de entregar quadros. Mostrar para quem assiste "a janela está minimizada" em vez de tela
  congelada (texto na tela de quem assiste, sem aviso novo para quem transmite).
- *Monitor HDR*: a imagem vem em outro formato e as cores ficam lavadas. Converter para cores normais (SDR) na placa, na mesma passada
  que já converte para o vídeo.
- *Notebook com duas placas* (integrada + dedicada): capturar na placa do monitor e codificar nela; nunca copiar entre placas (já é a
  regra do módulo do Windows).
- *Linux com NVIDIA*: não tem VA-API para codificar. **Faltava no plano:** caminho pelo NVENC da NVIDIA no Linux; até ele existir, a
  captura de hoje.
- *Linux sem portal* (X11 antigo, alguns gerenciadores de janela): a captura de hoje como reserva.
- *Conteúdo protegido* (Netflix etc.): sai preto por regra do próprio sistema; normal, não é defeito.
- *O seletor do Linux pedindo de novo*: a escolha lembrada (token) às vezes expira; o Aero reabre o seletor uma vez só e guarda de novo.

**Codificação**
- *Driver que trava ao comandar o codificador direto* (VA-API em placas antigas da AMD/Intel): o Aero Core roda num processo auxiliar; se
  ele cair, a transmissão volta sozinha para o caminho anterior (FFmpeg) e marca aquela placa para não tentar de novo até o driver mudar.
- *240 fps ou 4K acima do que a placa aguenta*: a placa entrega menos quadros; o teste único (3.6.2) já avisou. O Aero nunca deixa a
  fila crescer: joga fora quadros velhos em vez de atrasar.
- *Troca de resolução que exige recriar o codificador*: recriado em milissegundos, com a captura e as conexões ligadas; entra com quadro
  inteiro.

**Rede**
- *Muitas pessoas × muitos quadros = muita cópia de memória no PC de quem transmite* (10 pessoas a 240 fps): **faltava no plano.** Um
  trabalhador só para todas as conexões, sem mandar o quadro de um processo para o outro uma vez por pessoa; medir no passo 6.
- *Mensagem de negociação grande*: servidor até 128 KB + negociação só com os formatos usados.
- *Internet de quem assiste que oscila muito*: desce por quadros em < 1 s; volta suave; nunca imagem quebrada.
- *Duas pessoas atrás de operadoras muito fechadas*: servidor de reserva só para elas, no modo eficiente (3.6.1), voltando para a direta
  sozinho.
- *IPv6 identificando demais*: usar os endereços temporários do sistema (padrão do Windows e do Linux), nunca o fixo.

**Quem assiste**
- *PC fraco que não dá conta de decodificar 240 fps / 4K*: o aviso de "PC lento" (agora sem o falso alarme) passa a pedir **menos quadros
  só para ele**, em vez de baixar a qualidade de quem transmite.
- *Celular ou navegador*: só assistem; abrem o mesmo vídeo.
- *Tela verde*: só exibir a partir de uma imagem completa; quadros pulados nunca são base de outro.

**Lançamento**
- Ordem obrigatória: servidor primeiro, depois o app.
- Testar com gente de verdade antes (seus amigos da RTX 3050 e da RTX 4070, estados diferentes), nunca na `main` antes da hora.

### 7.3 O que entrou no plano por causa desta revisão
- NVENC no Linux (NVIDIA).
- Folga de envio para o jogo de quem transmite (C4).
- Um trabalhador só para todas as conexões (cópias de memória).
- HDR e janela minimizada.
- Fases A e B do IP escondido (C9) e a ligação com a adivinhação de porta (C10).
- Reserva de "uma versão leve dividida" só para placas que não deixarem pular quadros (C8).
- Servidor antes do app (C15).

---

## 8. Andamento

- 2026-12-14 — **Passo 1a feito (branch `transmissao-nova`, sem lançar):** modo jogo com UMA codificação para todos. A internet fraca de
  uma pessoa não abre codificador novo nem baixa a taxa das outras (a taxa segue quem está bem; o que a pessoa fraca aguenta fica
  guardado para o passo 2). Quadros inteiros pedidos por perda ficam a ≥1 s um do outro (o 1º depois de 3 s calmos e os de "começou a
  ver" saem na hora). Teste novo `testes/navegador/uma-codificacao-1026.cjs` (3 pessoas, internets diferentes): passa com o código novo e
  falha com o antigo (2 canais e taxa de todos caindo para 736 kbps). Junto: correção dos 16 KB (servidor) e do falso "PC não dá conta".
- 2026-12-14 — **Passo 1b feito:** no Windows, modo normal com uma JANELA escolhida no seletor do Aero vai pelo módulo (`--janela <HWND>`,
  Windows.Graphics.Capture só daquela janela) — uma codificação para todos também aí. O número da janela vem da escolha guardada no
  processo principal (nunca da interface); janela inválida ou módulo que não abre NÃO caem na captura da tela inteira (volta para a captura
  normal da janela). Linux já ia pelo seletor do sistema + Aero Core. Testes: desktop.test 112 e kms-modo-normal-1021. Falta medir numa
  placa de verdade no Windows (amigos).
- 2026-12-14 — **Passo 2 no Linux feito:** codificador H.264 próprio (`desktop/captura/aero-va.c`, VA-API direto, sem o FFmpeg no meio),
  em camadas T0/T1/T2 (T0 = 1 de cada 4, só usa o T0 anterior; T1 usa o T0; T2 = metade, ninguém usa). Para cada pessoa o app escolhe
  60/30/15 pela internet dela (cai na hora; sobe um degrau a cada ~1,5 s folgada; tenta subir sozinho de tempos em tempos, com espera que
  dobra se não aguentar). Trocar a taxa não reabre o codificador (sem quadro inteiro). Sem a peça (driver, placa), o FFmpeg de antes assume.
  Medido na RX 580: mesma qualidade do FFmpeg na mesma taxa (PSNR 32,4 dB nos dois); captura real da tela 1080p a ~59 fps; os vídeos de 60,
  30 e 15 decodificam sem nenhum erro (ffmpeg); 30 fps usa ~53% da taxa e 15 fps ~28%. Testes: `testes/desempenho/aero-va-teste.c` (placa
  real) e `testes/navegador/camadas-1026.cjs` (Beto 60, Carla 30, Davi 15, ninguém congela; Davi volta a 60 quando a internet melhora).
- 2026-12-14 — **Passo 2 no Windows escrito (falta rodar no GitHub e numa placa de verdade):** o codificador da placa pelo Media Foundation
  passa a fazer 3 camadas (`CODECAPI_AVEncVideoTemporalLayerCount`; quem recusar segue sem camadas, como antes; `AERO_CORE_CAMADAS=1`
  desliga). A camada de cada quadro vem do prefixo do H.264 com camadas (NAL 14), que é tirado do vídeo; sem prefixo, só o quadro que
  ninguém usa como base pode ser pulado. O SPS passa a permitir buraco no frame_num (sem isso a camada do meio nunca é pulada). Essa parte
  fica em `desktop/aero-core-rs/src/camadas.rs`, comum aos dois sistemas e testada no Linux (`cargo test camadas`; o SPS ajustado
  conferido com o ffmpeg: só o bit muda e o vídeo decodifica igual). O teste do GitHub (`core-windows-teste.cjs`) grava os vídeos de 30 e
  15 para decodificar à parte e falha se algum prefixo sair.
- 2026-12-14 — **Ajuste no passo 2:** o ritmo de cada pessoa agora só desce com PROVA de aperto (o freio de atraso da sala ou perda do lado
  de lá), e não pela estimativa de banda do WebRTC (que começa baixa e sobe devagar: com ela, gente com internet boa caía para 30). Sobe um
  degrau a cada 2 s livre (a espera dobra só quando a subida falha logo em seguida). O tamanho que a sala pede para cada pessoa (pela tela
  dela) não vira menos quadros; só o fps que a sala decidir (PC dela).
- 2026-12-14 — **Passo 3 feito:** o reenvio por conexão (NACK + RTX) e o pedido de quadro inteiro (PLI) confirmados no vídeo do modo jogo
  (cada pessoa tem o seu). O que o reenvio não salva vira um quadro inteiro, que com uma codificação só sai para todos: antes ele borrava a
  imagem de TODO mundo (36 -> 24 dB com a tela de verdade, ~1/3 s para voltar). Agora só esse quadro ganha taxa x6 (aero-va.c): cai só para
  ~30 dB e volta em ~5 quadros (x8/x12 quase não borram, mas pesam mais em quem está no limite). Teste `perda-1026.cjs`: o Davi perde algo 6
  vezes; 6 quadros inteiros, ninguém congela (nem ele), os 3 a ~60 quadros/s. A renovação gradual (intra refresh) não serve aqui: o
  Chromium de quem assiste não decodifica nada depois de uma perda até chegar um quadro inteiro. Marcar as dependências de cada quadro
  (para quem perde um T2 seguir sem pedir nada) precisaria do setMetadata, que o Chromium ainda não tem.
- 2026-12-14 — **Passo 4 feito (voltar rápido):** teste novo `volta-tela-1026.cjs` (o Davi cai 5, 5, 12, 5 e 45 s; depois a Ana, que
  transmite, cai 8 s). Ele achou dois defeitos de verdade na volta:
  - a conexão era refeita do zero, mas o que a conexão VELHA tinha mandado (um "refazer o caminho" de antes da queda) chegava depois e se
    misturava com a nova ("the order of m-lines doesn't match"): quem caiu ficava sem a tela de quem transmite. Agora cada conexão tem um
    número que vai junto com ofertas, respostas e caminhos (ICE); o que é da velha é ignorado (quem tem versão antiga não manda: tudo como antes);
  - numa conexão refeita com a tela já ligada, a tela do modo jogo chegava na própria oferta e não era reconhecida (quem responde só marcava a
    tela de sempre depois): agora é pela ordem (a de sempre é o 2º vídeo, a do modo jogo vem depois).
  Resultado: a imagem volta em ~1 s (quedas curtas) a ~2 s (longas), começando num quadro inteiro, ninguém some, quem não caiu não congela,
  todos ligados com todos; a Ana caindo, a tela volta para os 3 em ~1,7 s. **Negociação pequena:** saem os formatos que o Aero nunca usa
  (H.264 packetization-mode=0 e 4:4:4, VP9 perfis 1/3, AV1 perfil 1, flexfec; a câmera só VP8/H.264): a maior foi de 19,3 para 13,9 KB (o
  servidor publicado joga fora as maiores que 16 KB). **Para medir com os amigos:** quem assiste anota no registro, a cada minuto, quadros/s,
  % de pacotes perdidos, reenvios, quadros inteiros e congelamentos (sem IP). Obs. dos testes: a falta de internet de mentira do Playwright
  vale para o vídeo de todas as páginas do mesmo navegador; quem cai fica num navegador só dele (`lancar()` em testes/navegador.cjs).
- 2026-12-14 — **Passo 5, fase A (IP escondido) e porta no roteador:**
  - a negociação (SDP) e os caminhos (ICE) da chamada vão **cifrados de ponta a ponta** (cripto.js `cifrarPara`/`abrirDe`: AES-GCM com o
    segredo ECDH entre as chaves das duas contas, as mesmas do Aero Talk). O servidor repassa só um pacote fechado. Quem tem versão antiga
    (sem "cx" no estado) recebe como antes; se um lado não abre, pede "semCifra" e o caminho é refeito sem cifra só com ele;
  - a negociação é **comprimida antes de cifrar** (deflate, ~4x menor: cifrada em texto ela cresceria 1/3 e passaria dos 16 KB);
    o que não precisa de cifra sai na hora, como antes (a fila só existe enquanto algo está sendo cifrado); o "sair" sai mesmo com a
    chamada já encerrada;
  - **piso de taxa na tela da chamada** (x-google-min-bitrate 3 Mb/s, metade da partida, como na sala): a partida só vale quando a conexão
    nasce, e quem ligava a tela no meio da chamada começava em ~0,3 Mb/s (~3 s até 60 quadros/s); o teste talk-modo-jogo-kms pegou isso;
  - o registro troca qualquer IPv4/IPv6 por [IP] (um erro do navegador pode trazer um pedaço da negociação); a inspeção já era travada no
    app instalado; nenhuma tela mostra IP de outra pessoa;
  - **porta no roteador** (desktop/porta-roteador.js, sem biblioteca): UPnP, NAT-PMP e PCP; só a porta UDP que cada conexão da chamada já
    usa, só para este PC, 10 min renovados, fechada quando a pessoa sai/a chamada acaba/o app fecha; atrás de outro NAT (CGNAT) não abre.
    O endereço de fora vai como mais um caminho (srflx), cifrado como os outros;
  - **IPv6**: o Chromium já coleta (nada no app desliga);
  - testes: `ip-escondido-1026.cjs` (nada com IP sai para o servidor entre versões novas; a versão antiga continua; sem IP no registro e na
    tela; o caminho do roteador entra na conexão do outro; portas fecham ao sair) e `testes/porta-roteador.test.cjs` (roteador de mentira
    com os três protocolos).
  - Limite (C9): até a fase B (conexão no motor nativo, junto com o canal próprio), o Chromium de quem está na chamada tem o endereço por
    dentro; pelo Aero normal ninguém vê. Adivinhar porta (C10) também fica para a fase B.
- 2026-12-14 — **Extras (parte 1):**
  - **teste único da placa + aviso único** (gpu.js `capacidade`/`avisarQualidade`): ao escolher acima de 1080p 60, a placa codifica o
    máximo que consegue por ~2 s (4K e 1080p, pelo codificador da própria placa via WebCodecs); fica guardado pela placa + driver
    (`placaId` no info do main.js) e só é refeito quando eles mudam. Passou do que ela aguenta (10% de folga): UMA vez por qualidade, o
    aviso "Talvez o seu computador não aguente esta qualidade; uma menor fica melhor para quem assiste", com "Não mostrar de novo". Nunca
    mede transmitindo; sem codificador da placa no WebCodecs (o Linux codifica pelo Aero Core) não há medida e nunca há aviso.
    Teste: `aviso-qualidade-1026.cjs`;
  - **folga para o jogo de quem transmite (C4)** (sala.js `vigiarSubida`): quando TODAS as pessoas apertam juntas (fila ou perda), o
    aperto é na internet de quem envia; o total que saía vira o teto da subida e a tela usa no máximo 75% dele, dividido entre quem vê;
    1 min sem aperto usando o teto, sobe 15%. Uma pessoa só apertando continua só com o freio dela. Só no registro. Teste:
    `folga-subida-1026.cjs`. Marcar os pacotes da tela como menos urgentes (DSCP) ficou de fora: o Chromium só marca com uma opção antiga
    e quase nenhum roteador de casa respeita;
  - **taxa variável com teto** (aero-va.c; win.rs com PeakConstrainedVBR): a taxa pedida vira o teto e a média fica nele. Medido na
    RX 580 (VCE, 720p, 6 Mb/s): movimento igual à taxa fixa (31,79 dB nos dois), tela parada 5,07 Mb/s em vez de 5,97. Com a média mais
    baixa (60–90%) a tela parada gasta menos, mas o jogo perde 1–4 dB: não vale. O QP mínimo não muda nada nessa placa. A economia de
    verdade na tela parada fica para "menos quadros quando nada muda". Placa/codificador que recusar: taxa fixa, como antes;
  - **um trabalhador só** (kms.js): cada quadro da placa vai UMA vez para o trabalhador, com a lista de quem o recebe (antes, uma cópia
    entre processos por pessoa); cada pessoa continua com a sua fila e as suas regras.
- **Extras (parte 2, Windows)** — feito na branch `transmissao-nova`. O código do Windows agora é conferido aqui (rustup à parte, alvo
  x86_64-pc-windows-msvc, `cargo check`): compila sem erro nem aviso, mas só roda de verdade nos testes com os amigos.
  - **reserva pela duplicação da tela** (win_fonte.rs `Duplicacao`, win.rs): só para tela inteira. A cada segundo 16 pontinhos da imagem
    são lidos sem parar a placa (copiados num segundo, lidos no seguinte). Captura normal preta por 3 s, parada por 3 s ou sem imagem
    nenhuma em 3 s: a duplicação é conferida e só vira a fonte se mostrar imagem de verdade (parada: tem que ver a tela MUDANDO). A
    imagem conferida já vai para quem assiste. Conferência depois de 15 s, depois 30 s e 60 s enquanto não adiantar (tela parada de
    verdade não fica testando). Perdeu a duplicação (troca de resolução, tela de senha): refaz; 3 falhas seguidas, volta para a captura
    normal. Sem o cursor (a duplicação não desenha; em jogo de tela cheia o jogo desenha o dele). Monitor girado: não usa.
    AERO_CORE_RESERVA=0 desliga, =1 já começa por ela (para testar). Registro: `FONTE reserva (...)`;
  - **janela minimizada** (win.rs `IsIconic` a cada 0,5 s -> `JANELA minimizada|normal` -> windows-core.js -> `kms-aviso` -> kms.js
    `kms:minimizada`): a sala e a chamada mandam `{t:'telaMin'}` pelo canal de dados a cada 4 s enquanto durar; quem assiste vê "A janela
    transmitida está minimizada" no meio da imagem (some ao voltar, ou sozinho em 10 s se os avisos pararem). Nada para quem transmite.
    Testes: `janela-minimizada-1026.cjs` (sala), `chamada-minimizada-1026.cjs`. No Linux o portal não diz se a janela minimizou: fica de fora;
  - **HDR** (win_fonte.rs `Hdr`): monitor com HDR ligado (IDXGIOutput6) -> a captura pede 16 bits e um sombreador traz para SDR: o branco
    no brilho que o Windows usa para o que não é HDR (DisplayConfig, "SDR white level"), acima de 80% comprime suave, sRGB. O compilador
    de sombreadores (d3dcompiler_47) é carregado só na hora: faltando, o módulo abre igual e fica em 8 bits como antes. A reserva também
    pede 16 bits com HDR (DuplicateOutput1). AERO_CORE_HDR=0 desliga;
  - Fica de fora: NVENC no Linux (sem placa NVIDIA aqui para testar).
- Falta no passo 2: rodar o do Windows no GitHub e medir numa placa de verdade (amigos); NVIDIA no Linux (o VA-API da NVIDIA não codifica:
  lá continua o FFmpeg, sem camadas, até o NVENC entrar).
