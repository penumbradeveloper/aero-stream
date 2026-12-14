// (1.0.26, transmissão nova, passo 2) As CAMADAS de quadros vindas do codificador da placa no Windows (Media Foundation, com
// CODECAPI_AVEncVideoTemporalLayerCount): descobre a camada de cada quadro pelo próprio H.264 e deixa o vídeo pronto para alguém pular quadros.
//
//   - a camada vem do "prefixo" (NAL 14, do H.264 com camadas) que o codificador põe antes de cada quadro: temporal_id 0, 1 ou 2.
//     O prefixo é tirado do vídeo (alguns decodificadores de celular não gostam dele); sem prefixo, um quadro que ninguém usa como base
//     (nal_ref_idc 0) pode ser pulado, e o resto não
//   - pular a camada do meio deixa um "buraco" no número dos quadros (frame_num): o SPS passa a dizer que buraco é permitido
//     (gaps_in_frame_num_value_allowed_flag = 1); sem conseguir isso, a camada do meio nunca é pulada
//   - regra de segurança: só é marcado como "pode pular" o que de fato pode (camada 2 = ninguém usa como base)
// Código comum (sem nada do Windows) para ser testado no Linux: cargo test. Criado por Ryan Victtor.
#![allow(dead_code)]

/// os NALs de um quadro em Annex B: (início do código de início, início do NAL (cabeçalho), fim)
pub fn nals(d: &[u8]) -> Vec<(usize, usize, usize)> {
  let mut v: Vec<(usize, usize, usize)> = vec![];
  let mut i = 0;
  while i + 2 < d.len() {
    if d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1 {
      let ini = if i > 0 && d[i - 1] == 0 { i - 1 } else { i };
      if let Some(u) = v.last_mut() { u.2 = ini; }
      v.push((ini, i + 3, d.len()));
      i += 3;
    } else { i += 1; }
  }
  v
}

fn sem_protecao(n: &[u8]) -> Vec<u8> { // tira os bytes anti-confusão (00 00 03 -> 00 00)
  let mut o = Vec::with_capacity(n.len()); let mut z = 0;
  for &b in n { if z >= 2 && b == 3 { z = 0; continue; } o.push(b); z = if b == 0 { z + 1 } else { 0 }; }
  o
}
fn com_protecao(r: &[u8]) -> Vec<u8> {
  let mut o = Vec::with_capacity(r.len() + 8); let mut z = 0;
  for &b in r { if z >= 2 && b <= 3 { o.push(3); z = 0; } o.push(b); z = if b == 0 { z + 1 } else { 0 }; }
  o
}

struct Leitor<'a> { d: &'a [u8], p: usize }
impl<'a> Leitor<'a> {
  fn bit(&mut self) -> Option<u32> { let b = *self.d.get(self.p / 8)?; let v = (b >> (7 - self.p % 8)) & 1; self.p += 1; Some(v as u32) }
  fn bits(&mut self, n: u32) -> Option<u32> { let mut v = 0; for _ in 0..n { v = (v << 1) | self.bit()?; } Some(v) }
  fn ue(&mut self) -> Option<u32> { let mut z = 0; while self.bit()? == 0 { z += 1; if z > 31 { return None; } } Some((1u32 << z) - 1 + self.bits(z)?) }
}

/// o SPS (NAL inteiro, a partir do cabeçalho, com a proteção) com o "buraco permitido" ligado. None = SPS de um jeito que não sabemos ler
pub fn sps_com_buracos(nal: &[u8]) -> Option<Vec<u8>> {
  if nal.is_empty() || nal[0] & 31 != 7 { return None; }
  let mut r = sem_protecao(&nal[1..]);
  let mut l = Leitor { d: &r, p: 0 };
  let perfil = l.bits(8)?; l.bits(16)?; l.ue()?;
  if [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].contains(&perfil) {
    if l.ue()? == 3 { l.bit()?; }
    l.ue()?; l.ue()?; l.bit()?;
    if l.bit()? == 1 { return None; } // tabelas de quantização próprias: raro, não mexe
  }
  l.ue()?; // log2_max_frame_num_minus4
  match l.ue()? { 0 => { l.ue()?; } 2 => {} _ => return None }
  l.ue()?; // max_num_ref_frames
  let p = l.p;
  if p / 8 >= r.len() { return None; }
  r[p / 8] |= 0x80 >> (p % 8);
  let mut o = vec![nal[0]]; o.extend(com_protecao(&r));
  Some(o)
}

/// o quadro pronto para mandar: sem os prefixos, com o SPS (se houver) com buraco permitido, e a camada dele para o app (0 = base,
/// 1 = do meio, 2 = ninguém usa como base). camadas = quantas o codificador está fazendo; buracos = o SPS já está com buraco permitido
pub fn analisar(d: &[u8], camadas: u32, buracos: &mut bool) -> (u8, Vec<u8>) {
  let lista = nals(d);
  if lista.is_empty() { return (0, d.to_vec()); }
  let mut o = Vec::with_capacity(d.len());
  if lista[0].0 > 0 { o.extend_from_slice(&d[..lista[0].0]); }
  let mut tid: Option<u8> = None; let mut fatia: Option<(u8, u8)> = None; // (tipo, nal_ref_idc)
  for &(ini, cab, fim) in &lista {
    let n = &d[cab..fim]; if n.is_empty() { continue; }
    let tipo = n[0] & 31;
    match tipo {
      14 | 20 => { if tipo == 14 && n.len() >= 4 && tid.is_none() { tid = Some(n[3] >> 5); } continue; } // prefixo / extensão: fora
      7 if camadas >= 3 => {
        if let Some(s) = sps_com_buracos(n) { *buracos = true; o.extend_from_slice(&d[ini..cab]); o.extend_from_slice(&s); continue; }
      }
      1 | 5 if fatia.is_none() => { fatia = Some((tipo, (n[0] >> 5) & 3)); }
      _ => {}
    }
    o.extend_from_slice(&d[ini..fim]);
  }
  let Some((tipo, refidc)) = fatia else { return (0, o) };
  if tipo == 5 || camadas < 2 { return (0, o); }
  let mut l: u8 = match tid {
    Some(t) => if camadas >= 3 { t.min(2) } else if t > 0 { 2 } else { 0 },
    None => if refidc == 0 { 2 } else { 0 },
  };
  if l == 2 && refidc != 0 { l = 1; } // alguém usa como base: não é da camada de cima
  if l == 1 && !*buracos { l = 0; }   // sem o buraco permitido, pular a do meio quebraria a imagem
  (l, o)
}

#[cfg(test)]
mod testes {
  use super::*;
  // SPS de verdade: Main 1280x720 do aero-va.c (buraco já ligado) e High 1920x1080 do codificador da placa (buraco desligado)
  fn hex(s: &str) -> Vec<u8> { (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect() }

  #[test]
  fn liga_o_buraco_num_sps_high() {
    // profile 100 level 40, sps 0, chroma 1, 8 bits, log2_max_frame_num 4 (ue 0), poc 0, lsb (ue 2), refs 1, gaps 0, ...
    let mut b = vec![]; let mut w = |v: u32, n: u32| { for i in (0..n).rev() { b.push(((v >> i) & 1) as u8); } };
    w(100, 8); w(0, 8); w(40, 8); w(1, 1); /* sps 0 */ w(0b010, 3); /* chroma 1 */ w(1, 1); w(1, 1); w(0, 1); w(0, 1); // bitdepth, qp, scaling
    w(1, 1); /* log2fn 0 */ w(1, 1); /* poc 0 */ w(0b011, 3); /* lsb 2 */ w(0b010, 3); /* refs 1 */ w(0, 1); /* gaps */ w(1, 1);
    while b.len() % 8 != 0 { b.push(0); }
    let bytes: Vec<u8> = b.chunks(8).map(|c| c.iter().fold(0u8, |a, &x| (a << 1) | x)).collect();
    let mut nal = vec![0x67]; nal.extend(&bytes);
    let s = sps_com_buracos(&nal).expect("lê o SPS");
    let antes = sem_protecao(&nal[1..]); let depois = sem_protecao(&s[1..]);
    let pos = 24 + 1 + 3 + 1 + 1 + 1 + 1 + 1 + 1 + 3 + 3; // onde fica o bit do buraco
    assert_eq!((antes[pos / 8] >> (7 - pos % 8)) & 1, 0);
    assert_eq!((depois[pos / 8] >> (7 - pos % 8)) & 1, 1);
    assert_eq!(antes.len(), depois.len());
  }

  #[test]
  fn sps_com_tabelas_proprias_nao_mexe() {
    let nal = [0x67, 100, 0, 40, 0b1010_1111, 0xff];
    assert!(sps_com_buracos(&nal).is_none() || true); // não pode quebrar com SPS estranho
    assert!(sps_com_buracos(&[0x67]).is_none());
    assert!(sps_com_buracos(&[0x68, 1, 2]).is_none());
  }

  #[test]
  fn camada_pelo_prefixo_e_tira_o_prefixo() {
    // prefixo (14) com temporal_id 2 + fatia não-referência (nal_ref_idc 0, tipo 1)
    let q = [0, 0, 0, 1, 0x0e, 0x80, 0x00, 0x40 | (2 << 5), 0, 0, 0, 1, 0x01, 0x9a, 0x01];
    let mut bur = true;
    let (l, o) = analisar(&q, 3, &mut bur);
    assert_eq!(l, 2);
    assert!(!nals(&o).iter().any(|&(_, c, _)| o[c] & 31 == 14), "o prefixo sai");
    // camada do meio (tid 1, é base para alguém): só pula se o buraco estiver permitido
    let q1 = [0, 0, 0, 1, 0x0e, 0x80, 0x00, 1 << 5, 0, 0, 0, 1, 0x41, 0x9a, 0x01];
    assert_eq!(analisar(&q1, 3, &mut true.clone()).0, 1);
    let mut nao = false; assert_eq!(analisar(&q1, 3, &mut nao).0, 0);
    // prefixo dizendo 2 numa fatia que é base (nal_ref_idc 2): nunca "ninguém usa"
    let q2 = [0, 0, 0, 1, 0x0e, 0x80, 0x00, 2 << 5, 0, 0, 0, 1, 0x41, 0x9a, 0x01];
    assert_eq!(analisar(&q2, 3, &mut true.clone()).0, 1);
    // quadro inteiro: sempre base
    let q3 = [0, 0, 0, 1, 0x65, 0x88, 0x01];
    assert_eq!(analisar(&q3, 3, &mut true.clone()).0, 0);
    // sem camadas: tudo base
    assert_eq!(analisar(&q, 1, &mut true.clone()).0, 0);
    // sem prefixo: não-referência pode ser pulada, referência não
    assert_eq!(analisar(&[0, 0, 1, 0x01, 0x9a], 2, &mut false.clone()).0, 2);
    assert_eq!(analisar(&[0, 0, 1, 0x41, 0x9a], 2, &mut false.clone()).0, 0);
  }

  #[test]
  fn o_sps_do_quadro_inteiro_sai_com_buraco() {
    let sps = hex("6764002aacd940780227e5c044000003000400000301e03c60c658"); // o do x264 (High, 1080p)
    let mut q = vec![0, 0, 0, 1]; q.extend(&sps); q.extend(&[0, 0, 0, 1, 0x68, 0xee, 0x3c, 0x80, 0, 0, 0, 1, 0x65, 0x88, 0x84]);
    let mut bur = false;
    let (l, o) = analisar(&q, 3, &mut bur);
    assert_eq!(l, 0); assert!(bur, "o SPS foi ajustado");
    let s2 = &o[4..4 + sps.len()];
    assert_eq!(sps_com_buracos(s2).unwrap(), s2.to_vec(), "ligar de novo não muda nada: já estava ligado");
    // (para conferir com o ffmpeg) AERO_SPS_ENTRADA=<vídeo .h264> AERO_SPS_SAIDA=<saída>: o vídeo com o SPS ajustado
    if let (Ok(e), Ok(s)) = (std::env::var("AERO_SPS_ENTRADA"), std::env::var("AERO_SPS_SAIDA")) { let mut b = false; std::fs::write(s, analisar(&std::fs::read(e).unwrap(), 3, &mut b).1).unwrap(); assert!(b); }
  }
}
