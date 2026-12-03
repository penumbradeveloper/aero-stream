// Aero Stream - "perfis" de configuração do Chromium para a PLACA DE VÍDEO codificar no Linux. Criado por Ryan Victtor.
//
// O Chromium só usa o codificador H.264 da placa (VA-API) se várias peças se encaixarem: o recurso de codificação ligado, o driver aceito,
// o processo da GPU conseguindo abrir o driver dentro do "sandbox" e o jeito de desenhar (GL/Vulkan, Wayland/X11). Cada computador
// precisa de uma combinação. Em vez de adivinhar, o app TESTA as combinações abaixo (cada teste é uma cópia escondida do próprio app,
// que pergunta ao Chromium e codifica alguns quadros de verdade) e fica com a primeira em que a PLACA codificou.
//
// A DECODIFICAÇÃO por hardware fica desligada por padrão (era ela, com a "cópia zero" no GL, que travava o driver nas versões 0.4.0/0.4.1).
// (1.0.9) agora ela liga por padrão (main.js), sem a "cópia zero" no GL. Se o processo da GPU cair com ela ligada, ela desliga sozinha e não
// volta nesta versão do Electron.
// Atenção: o decodificador da placa no WebRTC só mostra imagem do H.264 codificado pela VA-API se os cabeçalhos (SPS/PPS) vierem antes do
// quadro inteiro, e é o worker do receptor (app/js/receptor.js) que arruma isso. Vídeo H.264 que não passa por ele fica PRETO.
// E a chave "disable-webrtc-hw-decoding" não faz nada no Electron 45 (testado): não dá para deixar só o WebCodecs com a placa.
'use strict';

const DECODIFICACAO = ['AcceleratedVideoDecodeLinuxGL', 'AcceleratedVideoDecodeLinuxZeroCopyGL', 'VaapiVideoDecodeLinuxGL', 'VaapiVideoDecoder', 'AcceleratedVideoDecoder', 'UseChromeOSDirectVideoDecoder'];
const DECOD_PLACA = ['VaapiVideoDecoder', 'VaapiVideoDecodeLinuxGL', 'AcceleratedVideoDecodeLinuxGL', 'AcceleratedVideoDecoder', 'UseChromeOSDirectVideoDecoder'];
const DECOD_NUNCA = ['AcceleratedVideoDecodeLinuxZeroCopyGL'];
const CODIFICACAO = ['AcceleratedVideoEncoder', 'VaapiVideoEncoder', 'VaapiIgnoreDriverChecks'];

// do mais simples (menos mudanças) ao mais "forte"
const PERFIS = [
  { id: 'padrao', nome: 'VA-API só para codificar', ligar: [], chaves: [] },
  { id: 'semdecod', nome: 'VA-API só para codificar, decodificação desligada também no processo da GPU', ligar: [], chaves: [['disable-accelerated-video-decode']] },
  { id: 'vulkan', nome: 'VA-API + Vulkan (ANGLE)', ligar: ['Vulkan', 'DefaultANGLEVulkan', 'VulkanFromANGLE'], chaves: [['use-angle', 'vulkan']] },
  { id: 'x11', nome: 'VA-API pelo XWayland (X11)', ligar: [], chaves: [['ozone-platform', 'x11']] },
  { id: 'semsandbox', nome: 'VA-API com o processo da GPU fora do sandbox', ligar: [], chaves: [['disable-gpu-sandbox']] },
  { id: 'x11-semsandbox', nome: 'VA-API pelo XWayland, processo da GPU fora do sandbox', ligar: [], chaves: [['ozone-platform', 'x11'], ['disable-gpu-sandbox']] },
];
const perfil = (id) => PERFIS.find((p) => p.id === id) || PERFIS[0];

// Flags para um perfil: { ligar: [...features], desligar: [...features], chaves: [[switch, valor?], ...] }
// decod: liga a decodificação pela placa (o perfil "semdecod" nunca decodifica pela placa)
const podeDecod = (id) => perfil(id).id !== 'semdecod';
function montar(id, { decod = false } = {}) {
  const p = perfil(id), d = decod && podeDecod(p.id);
  return { id: p.id, decod: d, ligar: [...CODIFICACAO, ...p.ligar, ...(d ? DECOD_PLACA : [])], desligar: d ? [...DECOD_NUNCA] : [...DECODIFICACAO], chaves: [['ignore-gpu-blocklist'], ...p.chaves] };
}

// Quem decodificou? (decoderImplementation do WebRTC) - a placa aparece como "ExternalDecoder (...)"; o processador como FFmpeg/libvpx/dav1d
// (o "FFmpeg (fallback from: ExternalDecoder ...)" é o processador)
const ehPlacaDecod = (impl) => /^(ExternalDecoder|.*Vaapi)/i.test(String(impl || '')) && !/FFmpeg|libvpx|dav1d|OpenH264|libaom|fallback/i.test(String(impl || ''));

// Quem codificou? (nome que o Chromium dá ao codificador nas estatísticas do WebRTC / resultado do WebCodecs)
const ehPlaca = (impl) => /Vaapi|VAAPI|VideoEncodeAccelerator|ExternalEncoder|MediaFoundation|NVENC|AMF|V4L2/i.test(String(impl || '')) && !/OpenH264|libvpx|SimulcastEncoderAdapter \(libvpx/i.test(String(impl || ''));

// Escolhe o perfil a partir dos resultados dos testes: o primeiro (na ordem acima) em que a PLACA codificou de verdade.
function escolher(resultados) {
  for (const p of PERFIS) {
    const r = (resultados || []).find((x) => x && x.id === p.id);
    if (r && r.ok && r.placa) return p.id;
  }
  return null;
}

module.exports = { PERFIS, perfil, montar, escolher, ehPlaca, ehPlacaDecod, podeDecod, DECODIFICACAO, DECOD_PLACA, CODIFICACAO };
