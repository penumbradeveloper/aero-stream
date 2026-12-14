// (1.0.26) Aero Core no Windows: o que fica em volta da captura. Criado por Ryan Victtor.
//
//   HDR:        monitor com HDR ligado manda a imagem em cores "de HDR" (meio-ponto flutuante, luz linear). Pegando em 8 bits, as cores
//               chegavam lavadas para quem assiste. Aqui a imagem vem em 16 bits e uma passada curta na placa (um sombreador) traz para cores
//               normais (SDR), com o branco no mesmo brilho que o Windows usa para o que não é HDR e os brilhos acima dele comprimidos com
//               suavidade (sem estourar). Sai na mesma imagem BGRA de sempre: o resto do caminho não muda.
//   RESERVA:    jogo em tela cheia exclusiva às vezes não aparece para o Windows.Graphics.Capture (imagem preta ou parada). A duplicação
//               da área de trabalho (Desktop Duplication) enxerga; é a regra que o Aero já usava (0.8.4). Ela só entra quando a captura
//               normal está preta ou parada E a duplicação mostra imagem de verdade (nunca troca uma imagem boa por outra pior).
//   AMOSTRA:    16 pontinhos da imagem, lidos sem parar a placa (copiados num segundo, lidos no seguinte), para saber se está tudo preto.
#![allow(non_snake_case)]
use windows::core::{Interface, PCSTR, PCWSTR};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::{ID3DBlob, D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, HMONITOR, MONITORINFO, MONITORINFOEXW};

// ======================================================================== a saída (monitor) da placa
/// a saída desta placa que mostra o monitor escolhido (None: o monitor está em outra placa)
pub unsafe fn saidaDo(dev: &ID3D11Device, m: HMONITOR) -> Option<IDXGIOutput> {
  let a = dev.cast::<IDXGIDevice>().ok()?.GetAdapter().ok()?;
  let mut j = 0;
  while let Ok(o) = a.EnumOutputs(j) {
    if let Ok(d) = o.GetDesc() { if d.Monitor == m { return Some(o); } }
    j += 1;
  }
  None
}

/// o monitor está com o HDR ligado?
pub unsafe fn hdrLigado(saida: Option<&IDXGIOutput>) -> bool {
  let Some(o) = saida else { return false };
  let Ok(o6) = o.cast::<IDXGIOutput6>() else { return false };
  o6.GetDesc1().map(|d| d.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020).unwrap_or(false)
}

/// o brilho do branco do que não é HDR, como o Windows usa nesse monitor (em "vezes 80 nits", a unidade da imagem em 16 bits).
/// Sem conseguir ler: 200 nits (perto do que a maioria usa)
pub unsafe fn brancoSdr(m: HMONITOR) -> f32 {
  use windows::Win32::Devices::Display::*;
  let padrao = 200.0 / 80.0;
  let mut mi = MONITORINFOEXW::default(); mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
  if !GetMonitorInfoW(m, &mut mi as *mut MONITORINFOEXW as *mut MONITORINFO).as_bool() { return padrao; }
  let (mut np, mut nm) = (0u32, 0u32);
  if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut np, &mut nm).0 != 0 { return padrao; }
  let mut caminhos = vec![DISPLAYCONFIG_PATH_INFO::default(); np as usize];
  let mut modos = vec![DISPLAYCONFIG_MODE_INFO::default(); nm as usize];
  if QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut np, caminhos.as_mut_ptr(), &mut nm, modos.as_mut_ptr(), None).0 != 0 { return padrao; }
  for c in caminhos.iter().take(np as usize) {
    let mut nome = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
    nome.header = DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, size: std::mem::size_of::<DISPLAYCONFIG_SOURCE_DEVICE_NAME>() as u32, adapterId: c.sourceInfo.adapterId, id: c.sourceInfo.id };
    if DisplayConfigGetDeviceInfo(&mut nome.header) != 0 || nome.viewGdiDeviceName != mi.szDevice { continue; }
    let mut b = DISPLAYCONFIG_SDR_WHITE_LEVEL { header: DISPLAYCONFIG_DEVICE_INFO_HEADER { r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SDR_WHITE_LEVEL, size: std::mem::size_of::<DISPLAYCONFIG_SDR_WHITE_LEVEL>() as u32, adapterId: c.targetInfo.adapterId, id: c.targetInfo.id }, SDRWhiteLevel: 0 };
    if DisplayConfigGetDeviceInfo(&mut b.header) != 0 || b.SDRWhiteLevel == 0 { return padrao; }
    return (b.SDRWhiteLevel as f32 / 1000.0).clamp(0.5, 20.0); // (1000 = 80 nits)
  }
  padrao
}

// ======================================================================== HDR -> cores normais, na placa
const SOMBREADOR: &str = r#"
Texture2D<float4> img : register(t0);
cbuffer c : register(b0) { float escala; float3 sobra; };
float4 vs(uint i : SV_VertexID) : SV_Position { float2 p = float2((i << 1) & 2, i & 2); return float4(p * float2(2, -2) + float2(-1, 1), 0, 1); }
float4 ps(float4 pos : SV_Position) : SV_Target {
  float3 c = max(img.Load(int3(pos.xy, 0)).rgb * escala, 0);          // branco do SDR = 1; cores fora do SDR cortadas
  float m = max(c.r, max(c.g, c.b));
  if (m > 0.8) { float n = 0.8 + 0.2 * (1 - exp(-(m - 0.8) / 0.2)); c *= n / m; } // acima de 80% do branco: comprime em vez de estourar
  float3 lo = 12.92 * c, hi = 1.055 * pow(c, 1.0 / 2.4) - 0.055;     // luz linear -> sRGB (o que a imagem normal da tela é)
  return float4(c <= 0.0031308 ? lo : hi, 1);
}
"#;

type FnCompilar = unsafe extern "system" fn(*const core::ffi::c_void, usize, PCSTR, *const core::ffi::c_void, *const core::ffi::c_void, PCSTR, PCSTR, u32, u32, *mut *mut core::ffi::c_void, *mut *mut core::ffi::c_void) -> windows::core::HRESULT;

// o compilador de sombreadores do Windows (d3dcompiler_47, desde o Windows 8.1) carregado só na hora: se faltar, o módulo carrega mesmo
// assim e só o HDR fica de fora
unsafe fn compilar(entrada: &str, alvo: &str) -> Option<ID3DBlob> {
  use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};
  let nome: Vec<u16> = "d3dcompiler_47.dll\0".encode_utf16().collect();
  let m: HMODULE = LoadLibraryExW(PCWSTR(nome.as_ptr()), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
  let f = GetProcAddress(m, PCSTR(b"D3DCompile\0".as_ptr()))?;
  let f: FnCompilar = std::mem::transmute(f);
  let e = format!("{}\0", entrada); let a = format!("{}\0", alvo);
  let (mut cod, mut err) = (std::ptr::null_mut(), std::ptr::null_mut());
  let r = f(SOMBREADOR.as_ptr() as *const _, SOMBREADOR.len(), PCSTR::null(), std::ptr::null(), std::ptr::null(), PCSTR(e.as_ptr()), PCSTR(a.as_ptr()), 1 << 15 /* OPTIMIZATION_LEVEL3 */, 0, &mut cod, &mut err);
  if !err.is_null() { drop(ID3DBlob::from_raw(err)); }
  if r.is_err() || cod.is_null() { return None; }
  Some(ID3DBlob::from_raw(cod))
}

unsafe fn bytes(b: &ID3DBlob) -> &[u8] { std::slice::from_raw_parts(b.GetBufferPointer() as *const u8, b.GetBufferSize()) }

pub struct Hdr {
  vs: ID3D11VertexShader, ps: ID3D11PixelShader, cb: ID3D11Buffer,
  entrada: Vec<(usize, ID3D11ShaderResourceView)>, saida: Option<(usize, ID3D11RenderTargetView)>,
}

impl Hdr {
  pub unsafe fn novo(dev: &ID3D11Device, branco: f32) -> Option<Self> {
    let (v, p) = (compilar("vs", "vs_5_0")?, compilar("ps", "ps_5_0")?);
    let mut vs = None; dev.CreateVertexShader(bytes(&v), None, Some(&mut vs)).ok()?;
    let mut ps = None; dev.CreatePixelShader(bytes(&p), None, Some(&mut ps)).ok()?;
    let dados = [1.0 / branco, 0.0, 0.0, 0.0f32];
    let d = D3D11_BUFFER_DESC { ByteWidth: 16, Usage: D3D11_USAGE_IMMUTABLE, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() };
    let ini = D3D11_SUBRESOURCE_DATA { pSysMem: dados.as_ptr() as *const _, ..Default::default() };
    let mut cb = None; dev.CreateBuffer(&d, Some(&ini), Some(&mut cb)).ok()?;
    Some(Self { vs: vs?, ps: ps?, cb: cb?, entrada: Vec::new(), saida: None })
  }

  /// a imagem em 16 bits (HDR) -> `destino` (BGRA 8 bits, do mesmo tamanho), na placa
  pub unsafe fn converter(&mut self, dev: &ID3D11Device, ctx: &ID3D11DeviceContext, origem: &ID3D11Texture2D, destino: &ID3D11Texture2D, w: u32, h: u32) -> windows::core::Result<()> {
    // as vistas só mudam quando a imagem muda: guarda (a captura alterna entre poucas imagens; a vista segura a dela, então o endereço
    // não é reusado por outra enquanto estiver aqui)
    let ko = origem.as_raw() as usize;
    let srv = match self.entrada.iter().find(|(k, _)| *k == ko) {
      Some((_, v)) => v.clone(),
      None => { let mut v = None; dev.CreateShaderResourceView(origem, None, Some(&mut v))?; let v = v.unwrap(); self.entrada.push((ko, v.clone())); if self.entrada.len() > 4 { self.entrada.remove(0); } v }
    };
    let kd = destino.as_raw() as usize;
    if self.saida.as_ref().map(|(k, _)| *k != kd).unwrap_or(true) { let mut v = None; dev.CreateRenderTargetView(destino, None, Some(&mut v))?; self.saida = Some((kd, v.unwrap())); }
    let (srv, rtv) = (Some(srv), self.saida.as_ref().map(|(_, v)| v.clone()));
    ctx.OMSetRenderTargets(Some(&[rtv]), None);
    ctx.RSSetViewports(Some(&[D3D11_VIEWPORT { TopLeftX: 0.0, TopLeftY: 0.0, Width: w as f32, Height: h as f32, MinDepth: 0.0, MaxDepth: 1.0 }]));
    ctx.IASetInputLayout(None);
    ctx.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
    ctx.VSSetShader(&self.vs, None);
    ctx.PSSetShader(&self.ps, None);
    ctx.PSSetShaderResources(0, Some(&[srv]));
    ctx.PSSetConstantBuffers(0, Some(&[Some(self.cb.clone())]));
    ctx.Draw(3, 0);
    // solta a imagem (para a captura poder reusar) e o destino (o processador de vídeo lê dele em seguida)
    ctx.PSSetShaderResources(0, Some(&[None]));
    ctx.OMSetRenderTargets(None, None);
    Ok(())
  }
}

// ======================================================================== está tudo preto?
pub struct Amostra { leitura: ID3D11Texture2D, copiada: bool }
const PONTOS: u32 = 16;

impl Amostra {
  pub unsafe fn nova(dev: &ID3D11Device) -> windows::core::Result<Self> {
    let d = D3D11_TEXTURE2D_DESC { Width: PONTOS, Height: 1, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, MiscFlags: 0 };
    let mut t = None; dev.CreateTexture2D(&d, None, Some(&mut t))?;
    Ok(Self { leitura: t.unwrap(), copiada: false })
  }
  /// copia 16 pontos espalhados (uma grade 4x4) de `img` (BGRA)
  pub unsafe fn copiar(&mut self, ctx: &ID3D11DeviceContext, img: &ID3D11Texture2D, w: u32, h: u32) {
    for i in 0..PONTOS {
      let (x, y) = ((i % 4) * 2 + 1, (i / 4) * 2 + 1);
      let (x, y) = ((w * x / 8).min(w - 1), (h * y / 8).min(h - 1));
      let caixa = D3D11_BOX { left: x, top: y, front: 0, right: x + 1, bottom: y + 1, back: 1 };
      ctx.CopySubresourceRegion(&self.leitura, 0, i, 0, 0, img, 0, Some(&caixa));
    }
    self.copiada = true;
  }
  /// Some(true) = tudo preto; Some(false) = tem imagem; None = ainda não deu para ler (sem esperar a placa)
  pub unsafe fn ler(&mut self, ctx: &ID3D11DeviceContext, esperar: bool) -> Option<bool> {
    if !self.copiada { return None; }
    let mut m = D3D11_MAPPED_SUBRESOURCE::default();
    let flag = if esperar { 0 } else { D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32 };
    if ctx.Map(&self.leitura, 0, D3D11_MAP_READ, flag, Some(&mut m)).is_err() { return None; }
    let px = std::slice::from_raw_parts(m.pData as *const u8, (PONTOS * 4) as usize);
    let preto = px.chunks(4).all(|p| p[0] < 10 && p[1] < 10 && p[2] < 10);
    ctx.Unmap(&self.leitura, 0);
    self.copiada = false;
    Some(preto)
  }
}

// ======================================================================== a reserva: duplicação da área de trabalho
pub struct Duplicacao { d: IDXGIOutputDuplication, saida: IDXGIOutput, hdr: bool, segurando: bool, pub w: u32, pub h: u32 }

pub enum Quadro { Nenhum, Novo(ID3D11Texture2D), Perdida }

impl Duplicacao {
  pub unsafe fn nova(dev: &ID3D11Device, saida: &IDXGIOutput, hdr: bool) -> windows::core::Result<Self> {
    // com HDR ligado pede a imagem em 16 bits (a mesma conversão da captura normal); se não der, a de 8 bits
    let mut d = None;
    if hdr { if let Ok(o5) = saida.cast::<IDXGIOutput5>() { d = o5.DuplicateOutput1(dev, 0, &[DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_FORMAT_B8G8R8A8_UNORM]).ok(); } }
    let d = match d { Some(d) => d, None => saida.cast::<IDXGIOutput1>()?.DuplicateOutput(dev)? };
    let desc = d.GetDesc();
    let hdr = desc.ModeDesc.Format == DXGI_FORMAT_R16G16B16A16_FLOAT;
    // (girado de lado: a imagem vem deitada; a captura normal já entrega em pé, então essa reserva não serve)
    if desc.Rotation != DXGI_MODE_ROTATION_IDENTITY && desc.Rotation != DXGI_MODE_ROTATION_UNSPECIFIED { return Err(windows::core::Error::from_hresult(DXGI_ERROR_UNSUPPORTED)); }
    Ok(Self { w: desc.ModeDesc.Width, h: desc.ModeDesc.Height, d, saida: saida.clone(), hdr, segurando: false })
  }
  pub fn hdr(&self) -> bool { self.hdr }
  pub fn saida(&self) -> &IDXGIOutput { &self.saida }

  /// a imagem mais nova (espera até `ms`). A imagem fica "emprestada" até a próxima chamada (ou soltar()): copiar antes disso
  pub unsafe fn proximo(&mut self, ms: u32) -> Quadro {
    self.soltar();
    let mut info = DXGI_OUTDUPL_FRAME_INFO::default(); let mut r = None;
    match self.d.AcquireNextFrame(ms, &mut info, &mut r) {
      Ok(()) => {
        self.segurando = true;
        // só o mouse mexeu (LastPresentTime 0): a imagem é a mesma, nada a mandar
        if info.LastPresentTime == 0 { return Quadro::Nenhum; }
        match r.and_then(|r| r.cast::<ID3D11Texture2D>().ok()) { Some(t) => Quadro::Novo(t), None => Quadro::Nenhum }
      }
      Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => Quadro::Nenhum,
      Err(_) => Quadro::Perdida, // (troca de resolução, tela de senha do Windows, jogo trocando de modo: refazer)
    }
  }
  pub unsafe fn soltar(&mut self) { if self.segurando { let _ = self.d.ReleaseFrame(); self.segurando = false; } }
}

impl Drop for Duplicacao { fn drop(&mut self) { unsafe { self.soltar(); } } }
