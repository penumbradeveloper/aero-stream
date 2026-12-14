// Aero Core em Rust: a transmissão de tela do Aero como módulo do próprio app, carregado num processo auxiliar dele (sem programa à parte).
// Etapa 1 (Linux): por dentro roda o mesmo C de antes (aero-core.c + aero-kms.c), que ia para um programa; aqui ele roda num fio deste
// módulo, os pacotes "AK" e os avisos vêm para cá e vão para o JavaScript, e os comandos (K, B, C, X, Q) chegam por um cano.
// Uma captura por processo: o app abre um processo auxiliar novo a cada captura. Criado por Ryan Victtor.
use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;
use std::sync::Mutex;
#[cfg(windows)]
mod win;
#[cfg(windows)]
mod win_fonte; // (1.0.26) HDR, reserva pela duplicação da tela e a amostra de "está preto?"
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
mod camadas; // (1.0.26) as camadas de quadros do codificador do Windows (código comum: testado no Linux)

type Fn<T> = ThreadsafeFunction<T, (), T, Status, false>;

#[napi]
pub fn versao() -> String { format!("aero-core {} ({})", env!("CARGO_PKG_VERSION"), std::env::consts::OS) }

/// o hash do código C que está dentro (o app compara com o da sua versão)
#[napi]
pub fn hash() -> String { env!("AERO_CORE_HASH").to_string() }

// ---- quem recebe o que o C manda (uma captura por vez)
struct Destino { buf: Vec<u8>, ao_pacote: Fn<Buffer>, ao_linha: Fn<String> }
static DESTINO: Mutex<Option<Destino>> = Mutex::new(None);

/// (chamado pelo C) bytes da saída: junta e entrega um pacote "AK" inteiro por vez (cabeçalho de 15 bytes + dados)
#[no_mangle]
pub extern "C" fn aero_core_saida(p: *const u8, n: usize) {
  if p.is_null() || n == 0 { return; }
  let pedaco = unsafe { std::slice::from_raw_parts(p, n) };
  let mut g = DESTINO.lock().unwrap();
  let Some(d) = g.as_mut() else { return };
  d.buf.extend_from_slice(pedaco);
  let mut i = 0;
  while d.buf.len() - i >= 15 {
    if d.buf[i] != b'A' || d.buf[i + 1] != b'K' { i += 1; continue; } // fora de sincronia: procura o próximo
    let tam = u32::from_le_bytes([d.buf[i + 3], d.buf[i + 4], d.buf[i + 5], d.buf[i + 6]]) as usize;
    if tam > 32 << 20 { i += 2; continue; }
    if d.buf.len() - i < 15 + tam { break; }
    d.ao_pacote.call(Buffer::from(d.buf[i..i + 15 + tam].to_vec()), ThreadsafeFunctionCallMode::NonBlocking);
    i += 15 + tam;
  }
  d.buf.drain(..i);
}

/// (chamado pelo C) uma linha de aviso (PRONTO, CANAL, TAXA, TOKEN, TIPO, FONTE, ERRO...)
#[no_mangle]
pub extern "C" fn aero_core_linha(p: *const u8, n: usize) {
  if p.is_null() { return; }
  let l = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p, n) }).into_owned();
  if let Some(d) = DESTINO.lock().unwrap().as_ref() { d.ao_linha.call(l, ThreadsafeFunctionCallMode::NonBlocking); }
}

// o fim da captura, no fio dela: avisa o JavaScript. As funções de aviso NÃO são soltas aqui: soltar uma função do JavaScript por este fio
// derrubava o processo logo depois (visto no Windows; no Linux escondido porque o auxiliar sai em seguida). Uma captura por processo, e o
// auxiliar sai logo depois do fim, então ficar com elas não custa nada
#[allow(non_snake_case)]
fn fimDoFio(r: i32, ao_fim: Fn<i32>) {
  let d = DESTINO.lock().unwrap().take();
  ao_fim.call(r, ThreadsafeFunctionCallMode::NonBlocking);
  std::mem::forget(d); std::mem::forget(ao_fim);
}

// por onde os comandos chegam à captura: no Linux um cano (o C lê dele); no Windows uma fila do próprio Rust
enum Cmd { #[allow(dead_code)] Cano(std::fs::File), #[allow(dead_code)] Fila(std::sync::mpsc::Sender<String>) }

#[napi]
pub struct Sessao { cmd: Mutex<Option<Cmd>> }

#[napi]
impl Sessao {
  /// um comando, como os do programa: "K", "K 0", "B 0 4000", "C 1 720 60 3000", "X 1", "Q"
  #[napi]
  pub fn comando(&self, l: String) {
    use std::io::Write;
    if l.contains('\n') || l.len() > 200 { return; }
    match self.cmd.lock().unwrap().as_mut() {
      Some(Cmd::Cano(f)) => { let _ = f.write_all(format!("{}\n", l).as_bytes()); }
      Some(Cmd::Fila(t)) => { let _ = t.send(l); }
      None => {}
    }
  }
  /// para: fecha o cano dos comandos (o C vê e encerra a captura)
  #[napi]
  pub fn parar(&self) { self.cmd.lock().unwrap().take(); }
}

#[cfg(target_os = "linux")]
extern "C" { fn aero_core_rodar(argc: libc::c_int, argv: *mut *mut libc::c_char, cmd_fd: libc::c_int) -> libc::c_int; }

/// liga a captura com os mesmos argumentos do programa (--render, --tipos, --token, --fps, --altura, --kbps).
/// ao_pacote(Buffer "AK"), ao_linha(String), ao_fim(código) — ao_fim vem uma vez, quando a captura acaba.
#[napi]
pub fn iniciar(args: Vec<String>, ao_pacote: Fn<Buffer>, ao_linha: Fn<String>, ao_fim: Fn<i32>) -> Result<Sessao> {
  #[cfg(windows)]
  {
    {
      let mut g = DESTINO.lock().unwrap();
      if g.is_some() { return Err(Error::from_reason("já tem uma captura neste processo")); }
      *g = Some(Destino { buf: Vec::with_capacity(1 << 20), ao_pacote, ao_linha });
    }
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    std::thread::Builder::new().name("aero-core".into()).spawn(move || {
      let r = win::rodar(args, rx);
      win::dep("rodar voltou");
      fimDoFio(r, ao_fim);
    }).map_err(|e| Error::from_reason(e.to_string()))?;
    return Ok(Sessao { cmd: Mutex::new(Some(Cmd::Fila(tx))) });
  }
  #[cfg(not(any(target_os = "linux", windows)))]
  { let _ = (args, ao_pacote, ao_linha, ao_fim); return Err(Error::from_reason("ainda não existe neste sistema")); }
  #[cfg(target_os = "linux")]
  {
    use std::ffi::CString;
    use std::os::fd::FromRawFd;
    {
      let mut g = DESTINO.lock().unwrap();
      if g.is_some() { return Err(Error::from_reason("já tem uma captura neste processo")); }
      *g = Some(Destino { buf: Vec::with_capacity(1 << 20), ao_pacote, ao_linha });
    }
    let mut fds = [0 as libc::c_int; 2];
    if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 { DESTINO.lock().unwrap().take(); return Err(Error::from_reason("cano")); }
    let escrever = unsafe { std::fs::File::from_raw_fd(fds[1]) };
    let ler = fds[0];
    let mut todos = vec!["aero-core".to_string()]; todos.extend(args);
    let cs: Vec<CString> = todos.into_iter().map(|a| CString::new(a.replace('\0', "")).unwrap()).collect();
    std::thread::Builder::new().name("aero-core".into()).spawn(move || {
      let mut ptrs: Vec<*mut libc::c_char> = cs.iter().map(|c| c.as_ptr() as *mut libc::c_char).collect();
      ptrs.push(std::ptr::null_mut());
      let r = unsafe { aero_core_rodar((ptrs.len() - 1) as libc::c_int, ptrs.as_mut_ptr(), ler) };
      unsafe { libc::close(ler); }
      fimDoFio(r, ao_fim);
    }).map_err(|e| Error::from_reason(e.to_string()))?;
    Ok(Sessao { cmd: Mutex::new(Some(Cmd::Cano(escrever))) })
  }
}
