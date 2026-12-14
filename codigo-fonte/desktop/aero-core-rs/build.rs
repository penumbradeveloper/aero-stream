// Compila o C do Aero Core (aero-core.c, que inclui aero-kms.c) dentro do módulo, no Linux.
// FFmpeg: com AERO_FFMPEG=<pasta> (o FFmpeg estático do compilar-aero-core.sh) vai EMBUTIDO, como no pacote; sem ele, usa o do sistema
// (só para desenvolver aqui). O resto (libva, libdrm, EGL, GLES, gbm, GIO, PipeWire) é do sistema.
use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

fn main() {
  napi_build::setup();
  let captura = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("../captura");
  let (core, kms, va) = (captura.join("aero-core.c"), captura.join("aero-kms.c"), captura.join("aero-va.c"));
  println!("cargo:rerun-if-changed={}", va.display());
  println!("cargo:rerun-if-changed={}", core.display());
  println!("cargo:rerun-if-changed={}", kms.display());
  println!("cargo:rerun-if-env-changed=AERO_FFMPEG");
  // o mesmo hash que o app calcula (kms.js, hashCore): o app só usa o módulo se ele for do mesmo código
  let mut h = Sha256::new();
  h.update(fs::read(&core).unwrap());
  h.update(fs::read(&kms).unwrap());
  h.update(fs::read(&va).unwrap()); // (1.0.26) o codificador próprio
  let hash: String = h.finalize().iter().take(8).map(|b| format!("{:02x}", b)).collect();
  println!("cargo:rustc-env=AERO_CORE_HASH={}", hash);
  if env::var("CARGO_CFG_TARGET_OS").unwrap() != "linux" { return; } // Windows: Etapa 3
  let mut cc = cc::Build::new();
  cc.file(&core).define("AERO_CORE_LIB", None).flag("-pthread").warnings(false).opt_level(2);
  cc.include(captura.join("terceiros")); // (1.0.26) a descrição do NVENC (só para compilar; veja captura/terceiros/LEIA-ME.md)
  let sis = ["libva", "libva-drm", "libdrm", "egl", "glesv2", "gbm", "gio-2.0", "gio-unix-2.0", "libpipewire-0.3"];
  let ff = env::var("AERO_FFMPEG").ok().filter(|s| !s.is_empty());
  if let Some(ff) = &ff { cc.include(format!("{}/include", ff)); }
  else { for l in ["libavfilter", "libavcodec", "libavutil"] { for i in pkg_config::Config::new().cargo_metadata(false).probe(l).unwrap().include_paths { cc.include(i); } } }
  let mut libs = vec![];
  for l in sis { let p = pkg_config::Config::new().cargo_metadata(false).probe(l).unwrap_or_else(|e| panic!("falta {}: {}", l, e)); for i in &p.include_paths { cc.include(i); } libs.push(p); }
  cc.compile("aerocore");
  // a ordem importa: o C, depois o FFmpeg, depois o sistema
  if let Some(ff) = &ff {
    println!("cargo:rustc-link-search=native={}/lib", ff);
    for l in ["avfilter", "avcodec", "avutil"] { println!("cargo:rustc-link-lib=static={}", l); }
  } else { for l in ["libavfilter", "libavcodec", "libavutil"] { pkg_config::Config::new().probe(l).unwrap(); } }
  for p in libs { for d in p.link_paths { println!("cargo:rustc-link-search=native={}", d.display()); } for l in p.libs { println!("cargo:rustc-link-lib={}", l); } }
  for l in ["m", "dl", "pthread"] { println!("cargo:rustc-link-lib={}", l); }
}
