// Aero Core no Windows (Etapa 3): a tela OU uma janela, direto da memória da placa, convertida e codificada na própria placa.
//
//   captura:     Windows.Graphics.Capture (o mesmo que o Windows usa para gravar a tela; tela inteira ou uma janela, com o cursor)
//   conversão:   o processador de vídeo da placa (D3D11 Video Processor): BGRA -> NV12 no tamanho de cada canal (não usa a parte da placa que
//                desenha o jogo, e sim a de vídeo)
//   codificação: o codificador H.264 da placa pelo Media Foundation (NVIDIA, AMD ou Intel; já vem no Windows, nada para baixar)
//
// A imagem nunca sai da memória da placa até virar H.264. Saída, avisos e comandos: os mesmos do Linux (pacotes "AK"; PRONTO, CANAL, TAXA,
// FONTE, TIPO, ERRO, FIM; comandos K, B, C, X, Q). Um "canal" por tamanho, como no Linux. Criado por Ryan Victtor.
#![allow(non_snake_case)]
use std::collections::VecDeque;
use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::Arc;

use windows::core::{factory, Interface, Ref, GUID};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::{HANDLE, HMODULE, HWND, POINT, RECT};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN, D3D_DRIVER_TYPE_WARP};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MonitorFromWindow, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Threading::{CreateEventW, SetEvent, WaitForSingleObject};
use windows::Win32::UI::WindowsAndMessaging::IsIconic;
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use crate::win_fonte::{Amostra, Duplicacao, Hdr, Quadro};

fn linha(l: &str) { crate::aero_core_linha(l.as_ptr(), l.len()); }
// (AERO_CORE_DEPURAR=1) cada passo dos primeiros quadros de cada canal, para achar onde algo cai
static DEPURAR: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
pub(crate) fn dep(l: &str) { if *DEPURAR.get_or_init(|| std::env::var("AERO_CORE_DEPURAR").map(|v| v == "1").unwrap_or(false)) { eprintln!("DEP {}", l); } }
fn erro(m: &str, e: &windows::core::Error) { linha(&format!("ERRO {} {:?}", m, e.code())); }
// diz em que passo deu errado (o código do Windows sozinho não diz)
trait Passo<T> { fn passo(self, p: &str) -> windows::core::Result<T>; }
impl<T> Passo<T> for windows::core::Result<T> { fn passo(self, p: &str) -> windows::core::Result<T> { self.map_err(|e| { linha(&format!("ERRO passo {} {:?}", p, e.code())); e }) } }
const CANAIS: usize = 8;
fn par(n: i32) -> u32 { (((n.max(2) + 1) / 2) * 2) as u32 }

// ======================================================================== a placa
unsafe fn adaptadorDoMonitor(m: HMONITOR) -> Option<IDXGIAdapter1> {
  let f: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
  let mut i = 0;
  while let Ok(a) = f.EnumAdapters1(i) {
    let mut j = 0;
    while let Ok(o) = a.EnumOutputs(j) {
      if let Ok(d) = o.GetDesc() { if d.Monitor == m { return Some(a); } }
      j += 1;
    }
    i += 1;
  }
  None
}

unsafe fn criarDispositivo(m: HMONITOR, teste: bool) -> windows::core::Result<(ID3D11Device, ID3D11DeviceContext)> {
  let flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
  let mut dev = None; let mut ctx = None;
  // a placa que mostra a tela escolhida (em notebook com duas placas, é a que tem a imagem; copiar entre placas custaria caro)
  // (só nos testes: a máquina do GitHub tem uma placa virtual sem a parte de vídeo; a simulada da Microsoft tem)
  if teste && D3D11CreateDevice(None, D3D_DRIVER_TYPE_WARP, HMODULE::default(), flags, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)).is_ok() && dev.as_ref().map(|d| d.cast::<ID3D11VideoDevice>().is_ok()).unwrap_or(false) {
    let dev = dev.unwrap(); let ctx = ctx.unwrap();
    if let Ok(mt) = dev.cast::<ID3D11Multithread>() { let _ = mt.SetMultithreadProtected(true); }
    linha("PLACA simulada (teste)");
    return Ok((dev, ctx));
  }
  dev = None; ctx = None;
  let mut r = match adaptadorDoMonitor(m) {
    Some(a) => D3D11CreateDevice(&a, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), flags, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)),
    None => Err(windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL)),
  };
  if r.is_err() { r = D3D11CreateDevice(None, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), flags, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)); }
  if r.is_err() && teste { r = D3D11CreateDevice(None, D3D_DRIVER_TYPE_WARP, HMODULE::default(), flags, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)); } // (só nos testes: máquina sem placa)
  r?;
  let dev = dev.unwrap(); let ctx = ctx.unwrap();
  if let Ok(mt) = dev.cast::<ID3D11Multithread>() { let _ = mt.SetMultithreadProtected(true); } // o Media Foundation usa o mesmo dispositivo
  Ok((dev, ctx))
}

unsafe fn textura(dev: &ID3D11Device, w: u32, h: u32, fmt: DXGI_FORMAT, bind: D3D11_BIND_FLAG) -> windows::core::Result<ID3D11Texture2D> {
  let d = D3D11_TEXTURE2D_DESC {
    Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: fmt, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
    Usage: D3D11_USAGE_DEFAULT, BindFlags: bind.0 as u32, CPUAccessFlags: 0, MiscFlags: 0,
  };
  let mut t = None; dev.CreateTexture2D(&d, None, Some(&mut t))?; Ok(t.unwrap())
}

// ======================================================================== o codificador da placa (Media Foundation)
struct Codificador {
  mft: IMFTransform, api: Option<ICodecAPI>, eventos: Option<IMFMediaEventGenerator>, assinc: bool,
  pedidos: u32, n: i64, fps: u32, tempos: VecDeque<(i64, u64)>, cabecalho: Vec<u8>, fornece: bool, tamSaida: u32,
  vbr: bool, // (1.0.26) taxa variável com teto (média = teto) aceita pelo codificador
  camadas: u32, buracos: bool, // (1.0.26) quantas camadas de quadros o codificador faz (1 = nenhuma) e se o SPS já diz "buraco permitido"
}

unsafe fn variantU32(v: u32) -> VARIANT { VARIANT::from(v) }

impl Codificador {
  unsafe fn novo(mgr: &IMFDXGIDeviceManager, w: u32, h: u32, fps: u32, kbps: u32, nome: &mut String, teste: bool) -> windows::core::Result<Self> {
    let ent = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_NV12 };
    let sai = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
    let mut lista: *mut Option<IMFActivate> = std::ptr::null_mut(); let mut quantos = 0u32;
    // só o da placa (o de software pesaria no processador, que o jogo usa); nos testes (máquina sem placa) também o de software
    let quais = if teste { MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_ASYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER } else { MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER };
    MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, quais, Some(&ent), Some(&sai), &mut lista, &mut quantos)?;
    let ativ: Vec<Option<IMFActivate>> = (0..quantos as usize).map(|i| std::ptr::read(lista.add(i))).collect();
    if !lista.is_null() { CoTaskMemFree(Some(lista as *const _)); }
    let mut ultimo = windows::core::Error::from_hresult(MF_E_TOPO_CODEC_NOT_FOUND);
    // o primeiro que aceitar este tamanho (a lista vem na ordem de preferência do Windows: o da placa principal primeiro)
    for a in ativ.into_iter().flatten() {
      match Self::abrir(&a, mgr, w, h, fps, kbps) {
        Ok(c) => {
          let mut p = windows::core::PWSTR::null(); let mut l = 0u32;
          if a.GetAllocatedString(&MFT_FRIENDLY_NAME_Attribute, &mut p, &mut l).is_ok() { *nome = p.to_string().unwrap_or_default(); CoTaskMemFree(Some(p.0 as *const _)); }
          return Ok(c);
        }
        Err(e) => { ultimo = e; }
      }
    }
    Err(ultimo)
  }

  unsafe fn abrir(a: &IMFActivate, mgr: &IMFDXGIDeviceManager, w: u32, h: u32, fps: u32, kbps: u32) -> windows::core::Result<Self> {
    let mft: IMFTransform = a.ActivateObject()?;
    let mut assinc = false;
    if let Ok(at) = mft.GetAttributes() {
      if at.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or(0) == 1 { at.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?; assinc = true; }
      let _ = at.SetUINT32(&MF_LOW_LATENCY, 1);
    }
    // o da placa lê a imagem direto da memória dela; o de software (só nos testes) não aceita e lê pela cópia que o Media Foundation faz
    let _ = mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, mgr.as_raw() as usize);
    // (1.0.26, passo 2) CAMADAS de quadros: o codificador faz T0/T1/T2 (1 de cada 4 é a base; metade ninguém usa como base). Quem tem
    // internet fraca recebe menos quadros, sem nada a mais aqui. Pedido antes dos formatos (alguns só aceitam assim) e de novo depois.
    // Quem não fizer (recusa) segue sem camadas, como antes. AERO_CORE_CAMADAS=1 desliga (para comparar)
    let querCamadas: u32 = std::env::var("AERO_CORE_CAMADAS").ok().and_then(|v| v.parse().ok()).unwrap_or(3).clamp(1, 3);
    let mut camadas = 1u32;
    if querCamadas > 1 { if let Ok(api) = mft.cast::<ICodecAPI>() {
      for n in (2..=querCamadas).rev() { if api.SetValue(&CODECAPI_AVEncVideoTemporalLayerCount, &variantU32(n)).is_ok() { camadas = n; break; } }
    } }
    let t = MFCreateMediaType()?;
    t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
    t.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
    t.SetUINT32(&MF_MT_AVG_BITRATE, kbps * 1000)?;
    t.SetUINT64(&MF_MT_FRAME_SIZE, ((w as u64) << 32) | h as u64)?;
    t.SetUINT64(&MF_MT_FRAME_RATE, ((fps as u64) << 32) | 1)?;
    t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, (1u64 << 32) | 1)?;
    t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
    t.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
    let _ = t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32);
    let _ = t.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32);
    mft.SetOutputType(0, &t, 0)?;
    let e = MFCreateMediaType()?;
    e.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
    e.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
    e.SetUINT64(&MF_MT_FRAME_SIZE, ((w as u64) << 32) | h as u64)?;
    e.SetUINT64(&MF_MT_FRAME_RATE, ((fps as u64) << 32) | 1)?;
    e.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
    mft.SetInputType(0, &e, 0)?;
    let api = mft.cast::<ICodecAPI>().ok();
    let mut vbr = false;
    if let Some(api) = &api {
      // ao vivo: sem quadros B, sem esperar quadros futuros, taxa constante; quadro inteiro só quando pedido (ou a cada 4 s)
      let _ = api.SetValue(&CODECAPI_AVLowLatencyMode, &VARIANT::from(true));
      // (1.0.26) taxa variável com teto, com a média no próprio teto: em movimento sai igual à taxa fixa e a tela parada gasta menos (medido
      // no VA-API: -15%). Codificador que recusar: taxa fixa, como antes
      vbr = api.SetValue(&CODECAPI_AVEncCommonRateControlMode, &variantU32(eAVEncCommonRateControlMode_PeakConstrainedVBR.0 as u32)).is_ok()
        && api.SetValue(&CODECAPI_AVEncCommonMaxBitRate, &variantU32(kbps * 1000)).is_ok();
      if !vbr { let _ = api.SetValue(&CODECAPI_AVEncCommonRateControlMode, &variantU32(eAVEncCommonRateControlMode_CBR.0 as u32)); }
      let _ = api.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &variantU32(kbps * 1000));
      let _ = api.SetValue(&CODECAPI_AVEncMPVDefaultBPictureCount, &variantU32(0));
      let _ = api.SetValue(&CODECAPI_AVEncMPVGOPSize, &variantU32(fps * 4));
      let _ = api.SetValue(&CODECAPI_AVEncCommonQualityVsSpeed, &variantU32(0)); // o mais rápido: o jogo vem primeiro
      if camadas > 1 { let _ = api.SetValue(&CODECAPI_AVEncVideoTemporalLayerCount, &variantU32(camadas)); } // (de novo: alguns só valem depois dos formatos)
    }
    let info = mft.GetOutputStreamInfo(0)?;
    let fornece = info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0 as u32) != 0;
    let cabecalho = mft.GetOutputCurrentType(0).ok().and_then(|t| blob(&t, &MF_MT_MPEG_SEQUENCE_HEADER)).unwrap_or_default();
    mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
    mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
    let eventos = if assinc { Some(mft.cast::<IMFMediaEventGenerator>()?) } else { None };
    linha(&format!("CAMADAS {} (taxa {})", camadas, if vbr { "variavel com teto" } else { "fixa" }));
    Ok(Self { mft, api, eventos, assinc, pedidos: 0, n: 0, fps, tempos: VecDeque::new(), cabecalho, fornece, tamSaida: info.cbSize.max(1 << 20), vbr, camadas, buracos: false })
  }

  unsafe fn taxa(&self, kbps: u32) {
    if let Some(a) = &self.api {
      if self.vbr { let _ = a.SetValue(&CODECAPI_AVEncCommonMaxBitRate, &variantU32(kbps * 1000)); }
      let _ = a.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &variantU32(kbps * 1000));
    }
  }

  // os avisos do codificador (assíncrono): "pode mandar mais um" e "tem um pronto"
  unsafe fn bombear(&mut self, id: usize) -> windows::core::Result<()> {
    if let Some(ev) = self.eventos.clone() {
      while let Ok(e) = ev.GetEvent(MF_EVENT_FLAG_NO_WAIT) {
        let t = e.GetType()?;
        if t == METransformNeedInput.0 as u32 { self.pedidos += 1; }
        else if t == METransformHaveOutput.0 as u32 { self.saida(id)?; }
      }
    } else { while self.saida(id)? {} }
    Ok(())
  }

  /// o codificador está pronto para mais um quadro? (se não, o quadro é pulado: nunca fica fila)
  unsafe fn livre(&mut self, id: usize) -> windows::core::Result<bool> { self.bombear(id)?; Ok(!(self.assinc && self.pedidos == 0)) }

  /// manda um quadro (NV12: na placa ou, só nos testes, na memória). Chamar depois de livre() == true
  unsafe fn enviar(&mut self, buf: &IMFMediaBuffer, us: u64, inteiro: bool, id: usize) -> windows::core::Result<()> {
    let s = MFCreateSample()?; s.AddBuffer(buf)?;
    let dur = 10_000_000 / self.fps.max(1) as i64; let t = self.n * dur; self.n += 1;
    s.SetSampleTime(t)?; s.SetSampleDuration(dur)?;
    if inteiro { if let Some(a) = &self.api { let _ = a.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &variantU32(1)); } }
    self.tempos.push_back((t, us)); while self.tempos.len() > 64 { self.tempos.pop_front(); }
    self.mft.ProcessInput(0, &s, 0)?;
    if self.assinc { self.pedidos -= 1; }
    self.bombear(id)
  }

  unsafe fn saida(&mut self, id: usize) -> windows::core::Result<bool> {
    let amostra = if self.fornece { None } else { let s = MFCreateSample()?; s.AddBuffer(&MFCreateMemoryBuffer(self.tamSaida)?)?; Some(s) };
    let mut b = [MFT_OUTPUT_DATA_BUFFER { dwStreamID: 0, pSample: ManuallyDrop::new(amostra), dwStatus: 0, pEvents: ManuallyDrop::new(None) }];
    let mut st = 0u32;
    let r = self.mft.ProcessOutput(0, &mut b, &mut st);
    let s = ManuallyDrop::take(&mut b[0].pSample); drop(ManuallyDrop::take(&mut b[0].pEvents));
    if let Err(e) = r {
      if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT { return Ok(false); }
      if e.code() == MF_E_TRANSFORM_STREAM_CHANGE { // o codificador mudou o formato de saída: aceita o que ele oferece
        let t = self.mft.GetOutputAvailableType(0, 0)?; self.mft.SetOutputType(0, &t, 0)?;
        if let Some(c) = blob(&t, &MF_MT_MPEG_SEQUENCE_HEADER) { self.cabecalho = c; }
        return Ok(true);
      }
      return Err(e);
    }
    let Some(s) = s else { return Ok(false) };
    let inteiro = s.GetUINT32(&MFSampleExtension_CleanPoint).unwrap_or(0) == 1;
    let t = s.GetSampleTime().unwrap_or(0);
    let us = self.tempos.iter().find(|(x, _)| *x == t).map(|(_, u)| *u).unwrap_or_else(agoraUs);
    let cb = s.ConvertToContiguousBuffer()?;
    let mut p = std::ptr::null_mut(); let mut n = 0u32;
    cb.Lock(&mut p, None, Some(&mut n))?;
    let dados = std::slice::from_raw_parts(p, n as usize).to_vec();
    let _ = cb.Unlock();
    // quadro inteiro sem o SPS/PPS na frente (alguns codificadores mandam só uma vez): põe, para quem entrar no meio conseguir abrir
    let semSps = inteiro && !tem_nal(&dados, 7) && !self.cabecalho.is_empty();
    let dados = if semSps { [self.cabecalho.as_slice(), dados.as_slice()].concat() } else { dados };
    // (1.0.26) a camada do quadro (pelo próprio H.264) e o vídeo pronto para alguém pular quadros (veja camadas.rs)
    let (camada, dados) = if self.camadas > 1 { crate::camadas::analisar(&dados, self.camadas, &mut self.buracos) } else { (0, dados) };
    mandarPacote(id, inteiro, camada, us, dados);
    Ok(true)
  }
}

impl Drop for Codificador {
  fn drop(&mut self) { unsafe { let _ = self.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0); let _ = self.mft.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0); let _ = self.mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, 0); } }
}

unsafe fn blob(t: &IMFMediaType, k: &GUID) -> Option<Vec<u8>> {
  let n = t.GetBlobSize(k).ok()?; if n == 0 { return None; }
  let mut v = vec![0u8; n as usize]; t.GetBlob(k, &mut v, None).ok()?; Some(v)
}

fn tem_nal(d: &[u8], tipo: u8) -> bool {
  let mut i = 0;
  while i + 3 < d.len() {
    if d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 { if d[i + 3] & 31 == tipo { return true; } i += 3; } else { i += 1; }
  }
  false
}

// o relógio do Windows.Graphics.Capture (SystemRelativeTime) em µs: o da reserva usa o mesmo, para os canais não verem o tempo pular
fn qpcUs() -> u64 { unsafe { let (mut c, mut f) = (0i64, 0i64); let _ = QueryPerformanceCounter(&mut c); let _ = QueryPerformanceFrequency(&mut f); if f <= 0 { return agoraUs(); } ((c as i128) * 1_000_000 / f as i128) as u64 } }

// a imagem (da captura ou da reserva) -> `destino` (BGRA): em 16 bits (HDR) pela conversão; em 8 bits, cópia direta
unsafe fn porNaCopia(dev: &ID3D11Device, ctx: &ID3D11DeviceContext, hdr: &mut Option<Hdr>, origem: &ID3D11Texture2D, fp16: bool, destino: &ID3D11Texture2D, w: u32, h: u32) -> windows::core::Result<()> {
  match (fp16, hdr.as_mut()) {
    (true, Some(c)) => c.converter(dev, ctx, origem, destino, w, h),
    (true, None) => Err(windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL)),
    _ => { ctx.CopyResource(destino, origem); Ok(()) }
  }
}

// (1.0.26) a captura normal está preta/parada: a duplicação da tela mostra imagem de verdade? Só nesse caso ela vira a fonte.
// `parado`: a captura normal parou de mandar imagem; aí a duplicação tem que ver a tela MUDANDO (não só a primeira imagem)
// Devolve também a imagem que conferiu (BGRA), para quem assiste já receber ela, sem esperar a tela mudar
unsafe fn testarReserva(dev: &ID3D11Device, ctx: &ID3D11DeviceContext, saida: &IDXGIOutput, hdr: &mut Option<Hdr>, parado: bool) -> Option<(Duplicacao, ID3D11Texture2D)> {
  let mut d = Duplicacao::nova(dev, saida, hdr.is_some()).ok()?;
  let tmp = textura(dev, d.w, d.h, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE).ok()?;
  let mut am = Amostra::nova(dev).ok()?;
  for n in 0..3 {
    match d.proximo(if n == 0 { 100 } else { 400 }) {
      Quadro::Novo(t) => {
        if n == 0 && parado { continue; }
        let fp16 = d.hdr();
        porNaCopia(dev, ctx, hdr, &t, fp16, &tmp, d.w, d.h).ok()?;
        d.soltar();
        am.copiar(ctx, &tmp, d.w, d.h);
        return if am.ler(ctx, true) == Some(false) { Some((d, tmp)) } else { None };
      }
      Quadro::Nenhum => {}
      Quadro::Perdida => return None,
    }
  }
  None
}

fn agoraUs() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_micros() as u64).unwrap_or(0) }

fn mandarPacote(id: usize, inteiro: bool, camada: u8, us: u64, dados: Vec<u8>) {
  let mut p = Vec::with_capacity(15 + dados.len());
  p.extend_from_slice(b"AK"); p.push((inteiro as u8) | ((camada.min(2) & 3) << 1) | ((id as u8) << 4)); // bits 1-2: a camada (1.0.26)
  p.extend_from_slice(&(dados.len() as u32).to_le_bytes()); p.extend_from_slice(&us.to_le_bytes()); p.extend_from_slice(&dados);
  crate::aero_core_saida(p.as_ptr(), p.len());
}

// ======================================================================== um canal: o processador de vídeo (tamanho do canal) + o codificador
// a conversão BGRA -> NV12 no tamanho do canal: pelo processador de vídeo da placa (sempre, nas placas de verdade) ou, só nos testes numa
// máquina sem ele (a do GitHub), pelo processador do computador
enum Conv {
  Placa { vp: ID3D11VideoProcessor, en: ID3D11VideoProcessorEnumerator, saidas: Vec<(ID3D11Texture2D, ID3D11VideoProcessorOutputView)>, prox: usize, entrada: Option<(usize, ID3D11VideoProcessorInputView)> },
  Cpu { leitura: ID3D11Texture2D, fw: u32, fh: u32 },
}
struct Canal { alt: u32, fps: u32, kbps: u32, larg: u32, altC: u32, conv: Conv, cod: Codificador, ultimoUs: u64, pedirInteiro: bool, pulados: u64 }

struct Placa { dev: ID3D11Device, ctx: ID3D11DeviceContext, video: Option<(ID3D11VideoDevice, ID3D11VideoContext)>, mgr: IMFDXGIDeviceManager }

// BGRA (0-255) -> NV12 BT.709 16-235, reduzindo pelo vizinho mais próximo (só nos testes)
fn bgraParaNv12(o: &[u8], passo: usize, fw: u32, fh: u32, d: &mut [u8], w: u32, h: u32) {
  let (w, h) = (w as usize, h as usize);
  let px = |x: usize, y: usize| { let sx = x * fw as usize / w; let sy = y * fh as usize / h; let i = sy * passo + sx * 4; (o[i + 2] as i32, o[i + 1] as i32, o[i] as i32) };
  for y in 0..h { for x in 0..w { let (r, g, b) = px(x, y); d[y * w + x] = (16 + ((47 * r + 157 * g + 16 * b) >> 8)) as u8; } }
  let uv = &mut d[w * h..];
  for y in 0..h / 2 { for x in 0..w / 2 {
    let (r, g, b) = px(x * 2, y * 2);
    uv[y * w + x * 2] = (128 + ((-26 * r - 87 * g + 112 * b) >> 8)).clamp(0, 255) as u8;
    uv[y * w + x * 2 + 1] = (128 + ((112 * r - 102 * g - 10 * b) >> 8)).clamp(0, 255) as u8;
  } }
}

impl Canal {
  unsafe fn novo(p: &Placa, id: usize, fw: u32, fh: u32, alt: u32, fps: u32, kbps: u32, teste: bool) -> windows::core::Result<Self> {
    let altC = par(alt.min(fh) as i32); let larg = par(((fw as u64 * altC as u64) / fh.max(1) as u64) as i32);
    let conv = if let Some((vdev, vctx)) = &p.video {
    let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
      InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, InputFrameRate: DXGI_RATIONAL { Numerator: fps, Denominator: 1 }, InputWidth: fw, InputHeight: fh,
      OutputFrameRate: DXGI_RATIONAL { Numerator: fps, Denominator: 1 }, OutputWidth: larg, OutputHeight: altC, Usage: D3D11_VIDEO_USAGE_OPTIMAL_SPEED,
    };
    let en = vdev.CreateVideoProcessorEnumerator(&desc)?;
    let vp = vdev.CreateVideoProcessor(&en, 0)?;
    // cores: a tela (RGB 0-255) vira BT.709 16-235, o que o H.264 espera e o que o decodificador de quem assiste usa (sem cor lavada nem verde)
    vctx.VideoProcessorSetStreamColorSpace(&vp, 0, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: 0 });
    vctx.VideoProcessorSetOutputColorSpace(&vp, &D3D11_VIDEO_PROCESSOR_COLOR_SPACE { _bitfield: (1 << 2) | (1 << 4) });
    vctx.VideoProcessorSetStreamFrameFormat(&vp, 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
    vctx.VideoProcessorSetStreamAutoProcessingMode(&vp, 0, false);
    let mut saidas = vec![];
    for _ in 0..6 { // alguns quadros na roda: o codificador lê um enquanto o próximo é convertido
      let t = textura(&p.dev, larg, altC, DXGI_FORMAT_NV12, D3D11_BIND_RENDER_TARGET)?;
      let d = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC { ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D, Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 } } };
      let mut v = None; vdev.CreateVideoProcessorOutputView(&t, &en, &d, Some(&mut v))?;
      saidas.push((t, v.unwrap()));
    }
    Conv::Placa { vp, en, saidas, prox: 0, entrada: None }
    } else {
      let d = D3D11_TEXTURE2D_DESC { Width: fw, Height: fh, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, MiscFlags: 0 };
      let mut t = None; p.dev.CreateTexture2D(&d, None, Some(&mut t))?;
      Conv::Cpu { leitura: t.unwrap(), fw, fh }
    };
    let mut nome = String::new();
    let cod = Codificador::novo(&p.mgr, larg, altC, fps, kbps, &mut nome, teste)?;
    if id == 0 { linha(&format!("CODIFICADOR {}", nome)); }
    linha(&format!("CANAL {} {} {} {}", id, larg, altC, fps));
    Ok(Self { alt, fps, kbps, larg, altC, conv, cod, ultimoUs: 0, pedirInteiro: true, pulados: 0 })
  }

  unsafe fn quadro(&mut self, p: &Placa, entrada: &ID3D11Texture2D, cw: u32, ch: u32, us: u64, id: usize) -> windows::core::Result<()> {
    // ritmo do canal: um canal de 30 fps numa tela de 60 pega um quadro sim, outro não
    let passo = 1_000_000 / self.fps.max(1) as u64;
    if self.ultimoUs != 0 && us < self.ultimoUs + passo - passo / 4 { return Ok(()); }
    let n0 = self.cod.n; if n0 < 3 { dep(&format!("{} livre?", id)); }
    if !self.cod.livre(id)? { self.pulados += 1; return Ok(()); }
    if n0 < 3 { dep(&format!("{} converte", id)); }
    let buf: IMFMediaBuffer = match &mut self.conv {
      Conv::Placa { vp, en, saidas, prox, entrada: guardada } => {
        let (vdev, vctx) = p.video.as_ref().unwrap();
        // a vista da imagem de entrada só muda quando a imagem muda (troca de tamanho): guarda, em vez de criar uma por quadro
        let chave = entrada.as_raw() as usize;
        if guardada.as_ref().map(|(k, _)| *k != chave).unwrap_or(true) {
          let d = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC { FourCC: 0, ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D, Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 { Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 } } };
          let mut v = None; vdev.CreateVideoProcessorInputView(entrada, &*en, &d, Some(&mut v))?;
          *guardada = Some((chave, v.unwrap()));
        }
        vctx.VideoProcessorSetStreamSourceRect(&*vp, 0, true, Some(&RECT { left: 0, top: 0, right: cw as i32, bottom: ch as i32 }));
        let (tex, ov) = &saidas[*prox]; *prox = (*prox + 1) % saidas.len();
        let mut ss = [D3D11_VIDEO_PROCESSOR_STREAM { Enable: true.into(), pInputSurface: ManuallyDrop::new(guardada.as_ref().map(|(_, v)| v.clone())), ..Default::default() }];
        let r = vctx.VideoProcessorBlt(&*vp, ov, 0, &ss);
        ManuallyDrop::drop(&mut ss[0].pInputSurface); // (a referência que o clone acima pegou)
        r?;
        MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, tex, 0, false)?
      }
      Conv::Cpu { leitura, fw, fh } => {
        p.ctx.CopyResource(&*leitura, entrada);
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        p.ctx.Map(&*leitura, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
        let n = (self.larg * self.altC * 3 / 2) as usize;
        let b = MFCreateMemoryBuffer(n as u32)?;
        let mut dp = std::ptr::null_mut(); b.Lock(&mut dp, None, None)?;
        bgraParaNv12(std::slice::from_raw_parts(m.pData as *const u8, m.RowPitch as usize * *fh as usize), m.RowPitch as usize, (*fw).min(cw), (*fh).min(ch), std::slice::from_raw_parts_mut(dp, n), self.larg, self.altC);
        let _ = b.Unlock(); b.SetCurrentLength(n as u32)?;
        p.ctx.Unmap(&*leitura, 0);
        b
      }
    };
    if n0 < 3 { dep(&format!("{} envia", id)); }
    self.cod.enviar(&buf, us, self.pedirInteiro, id)?;
    if n0 < 3 { dep(&format!("{} enviou", id)); }
    self.ultimoUs = us; self.pedirInteiro = false;
    Ok(())
  }
}

// ======================================================================== a captura
pub fn rodar(args: Vec<String>, cmds: Receiver<String>) -> i32 {
  unsafe {
    let com = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok(); // (S_OK ou S_FALSE: tem que desligar no fim)
    if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_FULL) { erro("media foundation", &e); if com { windows::Win32::System::Com::CoUninitialize(); } return 1; }
    let r = capturar(args, cmds);
    dep("desligando o media foundation");
    // NÃO desliga o Media Foundation nem o COM no fim: fios internos dele ainda terminando o trabalho do codificador caíam (1 em 3 no
    // teste do GitHub). Uma captura por processo auxiliar, e ele sai logo depois: o Windows limpa tudo
    let _ = com;
    dep("fim");
    match r { Ok(c) => c, Err(e) => { erro("captura", &e); 1 } }
  }
}

unsafe fn capturar(args: Vec<String>, cmds: Receiver<String>) -> windows::core::Result<i32> {
  let mut fps = 60u32; let mut altura = 1080u32; let mut kbps = 4000u32; let mut janela: isize = 0; let mut ponto: Option<(i32, i32)> = None; let mut teste = false;
  let mut i = 0;
  while i < args.len() {
    let v = args.get(i + 1).cloned().unwrap_or_default();
    match args[i].as_str() {
      "--fps" => { fps = v.parse().unwrap_or(60).clamp(10, 240); i += 1; }
      "--altura" => { altura = v.parse().unwrap_or(1080).clamp(144, 4320); i += 1; }
      "--kbps" => { kbps = v.parse().unwrap_or(4000).clamp(300, 150000); i += 1; }
      "--janela" => { janela = v.parse().unwrap_or(0); i += 1; }
      "--monitor" => { let p: Vec<i32> = v.split(',').filter_map(|x| x.trim().parse().ok()).collect(); if p.len() == 2 { ponto = Some((p[0], p[1])); } i += 1; }
      "--teste" => teste = true,
      _ => {}
    }
    i += 1;
  }
  let hwnd = HWND(janela as *mut _);
  let mon = if janela != 0 { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) } else { let (x, y) = ponto.unwrap_or((0, 0)); MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTOPRIMARY) };
  let (dev, ctx) = criarDispositivo(mon, teste).passo("dispositivo")?;
  let mut token = 0u32; let mut mgr = None; MFCreateDXGIDeviceManager(&mut token, &mut mgr).passo("gerente")?; let mgr = mgr.unwrap(); mgr.ResetDevice(&dev, token).passo("gerente-placa")?;
  let video = match (dev.cast::<ID3D11VideoDevice>(), ctx.cast::<ID3D11VideoContext>()) { (Ok(a), Ok(b)) => Some((a, b)), _ => None };
  // sem o processador de vídeo da placa: só nos testes segue (convertendo pelo processador); no PC de alguém, a captura de antes assume
  if video.is_none() { if teste { linha("PLACA sem processador de video (teste: converte pelo processador)"); } else { linha("ERRO passo video-device sem processador de video"); return Ok(4); } }
  let placa = Placa { video, dev: dev.clone(), ctx: ctx.clone(), mgr };

  // (1.0.26) HDR: com ele ligado no monitor, a imagem vem em 16 bits e é trazida para cores normais na placa (win_fonte.rs). Sem o
  // compilador de sombreadores do Windows, fica como antes (8 bits). AERO_CORE_HDR=0 desliga
  let saida = crate::win_fonte::saidaDo(&dev, mon);
  let querHdr = std::env::var("AERO_CORE_HDR").map(|v| v != "0").unwrap_or(true) && crate::win_fonte::hdrLigado(saida.as_ref());
  let mut hdr: Option<Hdr> = if querHdr { Hdr::novo(&dev, crate::win_fonte::brancoSdr(mon)) } else { None };
  if querHdr { linha(if hdr.is_some() { "HDR ligado no monitor: convertendo para cores normais" } else { "HDR ligado no monitor, mas sem a conversao (cores podem sair lavadas)" }); }
  let fmt = if hdr.is_some() { DirectXPixelFormat::R16G16B16A16Float } else { DirectXPixelFormat::B8G8R8A8UIntNormalized };
  // (1.0.26) RESERVA pela duplicação da tela (só para tela inteira; janela não tem). AERO_CORE_RESERVA=0 desliga, =1 já começa por ela
  let modoReserva = std::env::var("AERO_CORE_RESERVA").unwrap_or_default();
  let podeReserva = janela == 0 && saida.is_some() && modoReserva != "0";
  let mut reserva: Option<Duplicacao> = None; let mut falhasReserva = 0u32;
  let mut amostra = if podeReserva { Amostra::nova(&dev).ok() } else { None };
  let mut pretoDesde: Option<std::time::Instant> = None; let mut ultimaAmostra = std::time::Instant::now();
  let mut ultimaTentativa: Option<std::time::Instant> = None; let mut tentativas = 0u32; let inicio = std::time::Instant::now(); let mut ultimaCaptura = std::time::Instant::now();
  if podeReserva && modoReserva == "1" { if let Some(s) = saida.as_ref() { if let Ok(d) = Duplicacao::nova(&dev, s, hdr.is_some()) { reserva = Some(d); linha("FONTE reserva (duplicacao da tela, pedida)"); } } }
  // (1.0.26) janela minimizada: o Windows para de mandar imagem dela. Avisa o app (quem assiste vê um aviso em vez de imagem parada)
  let mut minimizada = false; let mut olhouJanela = std::time::Instant::now() - std::time::Duration::from_secs(1);

  // o que capturar
  let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().passo("interop")?;
  let item: GraphicsCaptureItem = if janela != 0 { interop.CreateForWindow(hwnd).passo("item-janela")? } else { interop.CreateForMonitor(mon).passo("item-tela")? };
  linha(&format!("TIPO {}", if janela != 0 { 2 } else { 1 }));
  let d3d: IDirect3DDevice = CreateDirect3D11DeviceFromDXGIDevice(&dev.cast::<IDXGIDevice>().passo("dxgi")?).passo("winrt-device")?.cast().passo("winrt-cast")?;
  let mut tam = item.Size().passo("tamanho")?;
  let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&d3d, fmt, 2, tam).passo("pool")?;
  let aviso = CreateEventW(None, false, false, None)?; let av = aviso.0 as isize;
  let tQuadro = pool.FrameArrived(&TypedEventHandler::new(move |_: Ref<Direct3D11CaptureFramePool>, _: Ref<windows::core::IInspectable>| { let _ = SetEvent(HANDLE(av as *mut _)); Ok(()) })).passo("aviso-quadro")?;
  let fechou = Arc::new(AtomicBool::new(false)); let f2 = fechou.clone();
  let tFechou = item.Closed(&TypedEventHandler::new(move |_: Ref<GraphicsCaptureItem>, _: Ref<windows::core::IInspectable>| { f2.store(true, Ordering::SeqCst); let _ = SetEvent(HANDLE(av as *mut _)); Ok(()) })).passo("aviso-fechou")?;
  let sessao = pool.CreateCaptureSession(&item).passo("sessao")?;
  let _ = sessao.SetIsCursorCaptureEnabled(true);
  let _ = sessao.SetIsBorderRequired(false); // (Windows 11 / 10 novo: sem a borda amarela; nos antigos a borda fica)
  sessao.StartCapture().passo("comecar")?;

  let mut copia = textura(&dev, tam.Width as u32, tam.Height as u32, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE)?;
  let (mut cw, mut ch) = (par(tam.Width) .min(tam.Width as u32), par(tam.Height).min(tam.Height as u32));
  linha(&format!("FONTE {} {}", tam.Width, tam.Height));
  let mut canais: Vec<Option<Canal>> = (0..CANAIS).map(|_| None).collect();
  let mut pedidos: Vec<Option<(u32, u32, u32)>> = (0..CANAIS).map(|_| None).collect(); // canais pedidos que ainda não abriram (tamanho chega com a 1ª imagem)
  pedidos[0] = Some((altura, fps, kbps));
  let ritmoFixo = std::env::var("AERO_CORE_RITMO_FIXO").map(|v| v != "0").unwrap_or(true);
  let mut pronto = false; let mut temImagem = false; let mut ultimaImagem = std::time::Instant::now(); let mut usUltimo = agoraUs();
  let mut codigo = 0;
  'laco: loop {
    WaitForSingleObject(aviso, if reserva.is_some() { 1 } else { 5 });
    // comandos
    loop {
      match cmds.try_recv() {
        Ok(l) => {
          let p: Vec<&str> = l.split_whitespace().collect(); let n = |k: usize| p.get(k).and_then(|x| x.parse::<i64>().ok());
          match p.first().copied() {
            Some("K") => { if let Some(c) = n(1) { if let Some(Some(x)) = canais.get_mut(c as usize) { x.pedirInteiro = true; } } else { for x in canais.iter_mut().flatten() { x.pedirInteiro = true; } } }
            Some("B") => { let (id, v) = if p.len() >= 3 { (n(1).unwrap_or(0) as usize, n(2).unwrap_or(0)) } else { (0, n(1).unwrap_or(0)) }; if (300..=150000).contains(&v) { if let Some(Some(x)) = canais.get_mut(id) { x.kbps = v as u32; x.cod.taxa(v as u32); linha(&format!("TAXA {} {}", id, v)); } } }
            Some("C") if p.len() == 5 => { let (id, a, f, k) = (n(1).unwrap_or(-1), n(2).unwrap_or(0), n(3).unwrap_or(0), n(4).unwrap_or(0)); if (0..CANAIS as i64).contains(&id) && (144..=4320).contains(&a) && (10..=240).contains(&f) && (300..=150000).contains(&k) { let id = id as usize; let igual = canais[id].as_ref().map(|x| x.alt == a as u32 && x.fps == f as u32).unwrap_or(false); if igual { if let Some(x) = canais[id].as_mut() { x.kbps = k as u32; x.cod.taxa(k as u32); } } else { canais[id] = None; pedidos[id] = Some((a as u32, f as u32, k as u32)); } } }
            Some("X") => { if let Some(c) = n(1) { if (0..CANAIS as i64).contains(&c) { canais[c as usize] = None; pedidos[c as usize] = None; } } }
            Some("Q") => break 'laco,
            _ => {}
          }
        }
        Err(TryRecvError::Empty) => break,
        Err(TryRecvError::Disconnected) => break 'laco, // o app fechou: para
      }
    }
    if fechou.load(Ordering::SeqCst) { linha("FIM fonte"); codigo = 0; break; }
    if janela != 0 && olhouJanela.elapsed().as_millis() >= 500 {
      olhouJanela = std::time::Instant::now();
      let m = IsIconic(hwnd).as_bool();
      if m != minimizada { minimizada = m; linha(if m { "JANELA minimizada" } else { "JANELA normal" }); }
    }
    // o tamanho da imagem mudou: refaz a imagem e os canais no tamanho novo (o próximo quadro já vem certo)
    macro_rules! novoTamanho { ($w:expr, $h:expr) => {{
      tam = SizeInt32 { Width: ($w as i32).max(2), Height: ($h as i32).max(2) };
      copia = textura(&dev, tam.Width as u32, tam.Height as u32, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE)?;
      cw = par(tam.Width).min(tam.Width as u32); ch = par(tam.Height).min(tam.Height as u32);
      linha(&format!("FONTE {} {}", tam.Width, tam.Height));
      for id in 0..CANAIS { if let Some(c) = canais[id].take() { pedidos[id] = Some((c.alt, c.fps, c.kbps)); } }
    }}; }
    // a imagem mais nova (as anteriores são descartadas: nunca acumula atraso). Mesmo na reserva a captura normal é esvaziada
    let mut novo = None;
    while let Ok(f) = pool.TryGetNextFrame() { novo = Some(f); }
    let mut chegou = false;
    if let Some(d) = reserva.as_mut() {
      drop(novo);
      match d.proximo(4) {
        Quadro::Novo(t) => {
          if d.w != tam.Width as u32 || d.h != tam.Height as u32 { let (w, h) = (d.w, d.h); novoTamanho!(w, h); } // (sem perder esta imagem)
          let fp16 = d.hdr();
          if let Err(e) = porNaCopia(&dev, &ctx, &mut hdr, &t, fp16, &copia, tam.Width as u32, tam.Height as u32) { erro("reserva", &e); }
          d.soltar();
          usUltimo = qpcUs(); temImagem = true; ultimaImagem = std::time::Instant::now(); chegou = true; falhasReserva = 0;
        }
        Quadro::Nenhum => {}
        Quadro::Perdida => {
          // troca de resolução, tela de senha do Windows, jogo trocando de modo: refaz; três seguidas sem dar, volta para a captura normal
          let s = d.saida().clone(); let h16 = hdr.is_some();
          reserva = None;
          match Duplicacao::nova(&dev, &s, h16) {
            Ok(n) => { reserva = Some(n); falhasReserva = 0; }
            Err(_) => { falhasReserva += 1; if falhasReserva < 3 { reserva = Duplicacao::nova(&dev, &s, h16).ok(); } }
          }
          if reserva.is_none() { linha("FONTE reserva parou: volta a captura normal"); ultimaTentativa = Some(std::time::Instant::now()); ultimaCaptura = std::time::Instant::now(); pretoDesde = None; }
        }
      }
    } else if let Some(f) = novo {
      let cs = f.ContentSize()?;
      if cs.Width != tam.Width || cs.Height != tam.Height {
        novoTamanho!(cs.Width, cs.Height);
        pool.Recreate(&d3d, fmt, 2, tam)?;
        continue;
      }
      let sup = f.Surface()?;
      let tex: ID3D11Texture2D = sup.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()?;
      let fp16 = hdr.is_some();
      porNaCopia(&dev, &ctx, &mut hdr, &tex, fp16, &copia, tam.Width as u32, tam.Height as u32)?;
      usUltimo = (f.SystemRelativeTime().map(|t| t.duration).unwrap_or(0) / 10) as u64; // (relógio do Windows, em µs: o mesmo para todos os canais)
      temImagem = true; ultimaImagem = std::time::Instant::now(); ultimaCaptura = ultimaImagem; chegou = true; tentativas = 0;
    }
    // (1.0.26) a captura normal está preta ou parada (ou nunca mandou nada)? Confere a duplicação da tela: depois de 15 s, e cada vez
    // mais espaçado (30 s, 60 s) enquanto não adiantar: numa tela parada de verdade a conferência não fica se repetindo
    if podeReserva && reserva.is_none() {
      if chegou && ultimaAmostra.elapsed().as_millis() >= 1000 {
        if let Some(a) = amostra.as_mut() {
          match a.ler(&ctx, false) { Some(true) => { pretoDesde.get_or_insert_with(std::time::Instant::now); } Some(false) => pretoDesde = None, None => {} }
          a.copiar(&ctx, &copia, tam.Width as u32, tam.Height as u32);
        }
        ultimaAmostra = std::time::Instant::now();
      }
      let preto = pretoDesde.map(|t| t.elapsed().as_secs() >= 3).unwrap_or(false);
      let parado = temImagem && ultimaCaptura.elapsed().as_secs() >= 3;
      let nada = !temImagem && inicio.elapsed().as_secs() >= 3;
      if (preto || parado || nada) && ultimaTentativa.map(|t| t.elapsed().as_secs() >= 15u64 << tentativas.min(2)).unwrap_or(true) {
        ultimaTentativa = Some(std::time::Instant::now()); tentativas += 1;
        if let Some(s) = saida.as_ref() {
          if let Some((d, img)) = testarReserva(&dev, &ctx, s, &mut hdr, parado && !preto) {
            linha(&format!("FONTE reserva (duplicacao da tela; a captura normal estava {})", if preto { "preta" } else if nada { "sem imagem" } else { "parada" }));
            if d.w != tam.Width as u32 || d.h != tam.Height as u32 { novoTamanho!(d.w, d.h); }
            ctx.CopyResource(&copia, &img);
            usUltimo = qpcUs(); temImagem = true; ultimaImagem = std::time::Instant::now(); chegou = true;
            reserva = Some(d); pretoDesde = None;
          }
        }
      }
    }
    if !chegou {
      // (1.0.27) RITMO FIXO, como um monitor: o jogo desenhou menos quadros do que a pessoa escolheu (40 de 60) ou a tela está parada:
      // repete a última imagem no ritmo do canal mais rápido (cada canal ainda pega só a vez dele). Quem assiste recebe sempre o fps
      // escolhido; a imagem repetida sai quase de graça (tudo "igual ao anterior"). AERO_CORE_RITMO_FIXO=0: como antes (1 por segundo)
      let maisRapido = canais.iter().flatten().map(|c| c.fps).max().unwrap_or(0).max(1) as u128;
      let passo = if ritmoFixo { 1_000_000 / maisRapido } else { 1_000_000 };
      let passou = ultimaImagem.elapsed().as_micros();
      if temImagem && passou >= passo {
        usUltimo += passou as u64; ultimaImagem = std::time::Instant::now();
      } else { continue; }
    }
    if !temImagem { continue; }
    // canais pedidos: abrem com o tamanho da imagem que já chegou
    for id in 0..CANAIS {
      if let Some((a, f, k)) = pedidos[id].take() {
        match Canal::novo(&placa, id, cw, ch, a, f, k, teste) {
          Ok(c) => { linha(&format!("TAXA {} {}", id, k)); canais[id] = Some(c); }
          Err(e) => { erro(&format!("canal {}", id), &e); if id == 0 && !pronto { codigo = 2; break 'laco; } }
        }
      }
    }
    for id in 0..CANAIS {
      if let Some(c) = canais[id].as_mut() {
        if let Err(e) = c.quadro(&placa, &copia, cw, ch, usUltimo, id) { erro(&format!("codificar {}", id), &e); canais[id] = None; if id == 0 { codigo = 3; break 'laco; } }
      }
    }
    if !pronto { if let Some(c) = canais[0].as_ref() { if c.ultimoUs != 0 { pronto = true; linha(&format!("PRONTO {} {} {}", c.larg, c.altC, c.fps)); } } }
  }
  dep("fechando");
  // primeiro desliga os avisos (o Windows não chama mais nada nosso), depois fecha a captura e o sinal
  let _ = pool.RemoveFrameArrived(tQuadro); let _ = item.RemoveClosed(tFechou);
  let _ = sessao.Close(); let _ = pool.Close();
  drop(sessao); drop(pool); drop(item);
  let _ = windows::Win32::Foundation::CloseHandle(aviso);
  dep("fechou a captura");
  drop(canais);
  dep("fechou os canais");
  Ok(codigo)
}
