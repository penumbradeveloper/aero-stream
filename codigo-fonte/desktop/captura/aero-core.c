// Aero Stream - Aero Core no Linux: a tela OU uma janela, sem senha, convertida e codificada UMA vez na placa. Criado por Ryan Victtor.
//
// O mesmo caminho da captura direta (aero-kms.c: OpenGL da placa -> VA-API -> H.264, um "canal" por tamanho, a mesma saída "AK" e os mesmos
// comandos), com outra fonte da imagem: o PORTAL do sistema (xdg-desktop-portal, o mesmo seletor de tela/janela do KDE/GNOME) entrega a
// imagem pelo PipeWire como DMA-BUF, direto da memória da placa. Por isso:
//   - não precisa de senha nem de permissão especial (o KMS precisa de CAP_SYS_ADMIN);
//   - pega uma janela só, não só a tela inteira;
//   - a imagem já vem em 8 bits (o KWin entrega a tela do KMS em 16 bits, e a conversão 16 -> 8 era o que mais pesava no jogo, veja AERO-CORE.md).
// O seletor aparece uma vez: o portal devolve um "token" (aviso TOKEN no stderr) e, com --token, a mesma escolha volta sem perguntar.
//
// Uso: aero-core [--render /dev/dri/renderD128] [--tipos 1|2|3 (1 = tela, 2 = janela, 3 = as duas)] [--token T] --fps N --altura N --kbps N
// Saída e comandos: os mesmos do aero-kms (veja o começo de aero-kms.c). Avisos a mais: "TOKEN <t>", "TIPO <1 tela | 2 janela>", "FONTE <larg> <alt>" (tamanho da imagem
// que chega; muda quando a janela muda de tamanho) e "FIM fonte" (a janela fechou ou a pessoa parou pelo sistema).
#ifdef AERO_CORE_LIB
// (Etapa 1 do Aero Core em Rust) compilado DENTRO do módulo do Aero (desktop/aero-core-rs), não como programa: o que iria para a saída
// (pacotes "AK") e para os avisos (linhas) vai para funções do Rust, e os comandos chegam por um cano que o Rust abre. O aero-kms.c não
// muda (o hash dele decide a reinstalação com senha da captura direta): todos os cabeçalhos entram antes, e só então as trocas abaixo.
#include <libavcodec/avcodec.h>
#include <libavfilter/avfilter.h>
#include <libavfilter/buffersink.h>
#include <libavfilter/buffersrc.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_drm.h>
#include <libavutil/hwcontext_vaapi.h>
#include <libavutil/opt.h>
#include <libavutil/time.h>
#include <sys/resource.h>
#include <drm_fourcc.h>
#include <xf86drm.h>
#include <xf86drmMode.h>
#include <gbm.h>
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES2/gl2.h>
#include <GLES2/gl2ext.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <pthread.h>
#include <gio/gio.h>
#include <gio/gunixfdlist.h>
#include <pipewire/pipewire.h>
#include <spa/param/video/format-utils.h>
#if __has_include(<spa/param/buffers.h>) // (PipeWire 0.3.48, do Ubuntu 22.04, ainda não tinha este: lá fica no param.h)
#include <spa/param/buffers.h>
#endif
#include <spa/param/param.h>
#include <spa/pod/builder.h>
#include <spa/pod/iter.h>
#include <spa/buffer/meta.h>
extern void aero_core_saida(const void *p, size_t n); // (no Rust) os bytes que iriam para a saída
extern void aero_core_linha(const char *p, size_t n); // (no Rust) uma linha de aviso, sem o "\n"
static int aeroCmdFd = -1;
static pthread_mutex_t aeroTravaLinha = PTHREAD_MUTEX_INITIALIZER;
static ssize_t aeroWrite(int fd, const void *p, size_t n) { if (fd == 1) { aero_core_saida(p, n); return (ssize_t)n; } return write(fd, p, n); }
static ssize_t aeroRead(int fd, void *p, size_t n) { return read(fd == 0 ? aeroCmdFd : fd, p, n); }
static int aeroPoll(struct pollfd *f, nfds_t n, int t) {
  for (nfds_t i = 0; i < n; i++) if (f[i].fd == 0) f[i].fd = aeroCmdFd;
  int r = poll(f, n, t);
  for (nfds_t i = 0; i < n; i++) if (f[i].fd == aeroCmdFd) f[i].fd = 0;
  return r;
}
static int aeroFprintf(FILE *f, const char *fmt, ...) {
  va_list a; va_start(a, fmt);
  if (f != stderr) { int r = vfprintf(f, fmt, a); va_end(a); return r; }
  static char linha[2048]; static size_t usado = 0;
  char t[1024]; int r = vsnprintf(t, sizeof t, fmt, a); va_end(a);
  if (r <= 0) return r;
  size_t n = (size_t)r < sizeof t ? (size_t)r : sizeof t - 1;
  pthread_mutex_lock(&aeroTravaLinha);
  for (size_t i = 0; i < n; i++) {
    if (t[i] == '\n') { aero_core_linha(linha, usado); usado = 0; }
    else if (usado < sizeof linha - 1) linha[usado++] = t[i];
  }
  pthread_mutex_unlock(&aeroTravaLinha);
  return r;
}
static int aeroFflush(FILE *f) { return f == stderr ? 0 : fflush(f); }
#define write(a, b, c) aeroWrite(a, b, c)
#define read(a, b, c) aeroRead(a, b, c)
#define poll(a, b, c) aeroPoll(a, b, c)
#define fprintf(f, ...) aeroFprintf(f, __VA_ARGS__)
#define fflush(f) aeroFflush(f)
#endif

#define main aero_kms_main
#include "aero-kms.c"
#undef main

#include <gio/gio.h>
#include <gio/gunixfdlist.h>
#include <pipewire/pipewire.h>
#include <spa/param/video/format-utils.h>
#if __has_include(<spa/param/buffers.h>) // (PipeWire 0.3.48, do Ubuntu 22.04, ainda não tinha este: lá fica no param.h)
#include <spa/param/buffers.h>
#endif
#include <spa/param/param.h>
#include <spa/pod/builder.h>
#include <spa/pod/iter.h>
#include <spa/buffer/meta.h>

// ======================================================================== o portal (D-Bus): escolher a tela ou a janela
static GDBusConnection *bus = NULL;
static char remetente[128];
static int numeroToken = 0;
typedef struct { int feito; guint32 resposta; GVariant *res; } Pedido;

static void aoResponder(GDBusConnection *c, const char *s, const char *o, const char *i, const char *sinal, GVariant *p, gpointer d) {
  (void)c; (void)s; (void)o; (void)i; (void)sinal;
  Pedido *pd = d; g_variant_get(p, "(u@a{sv})", &pd->resposta, &pd->res); pd->feito = 1;
}

// chama um método do ScreenCast que responde depois (pelo sinal "Response" do pedido) e espera a resposta. NULL = cancelado ou erro
static GVariant *pedir(const char *metodo, GVariant *(*montar)(const char *token, void *), void *dados, int esperaSeg) {
  char token[32], caminho[256];
  snprintf(token, sizeof token, "aero%d_%d", (int)getpid(), ++numeroToken);
  snprintf(caminho, sizeof caminho, "/org/freedesktop/portal/desktop/request/%s/%s", remetente, token);
  Pedido pd = {0};
  guint sub = g_dbus_connection_signal_subscribe(bus, "org.freedesktop.portal.Desktop", "org.freedesktop.portal.Request", "Response", caminho, NULL,
                                                 G_DBUS_SIGNAL_FLAGS_NO_MATCH_RULE, aoResponder, &pd, NULL);
  GError *e = NULL;
  GVariant *r = g_dbus_connection_call_sync(bus, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.ScreenCast",
                                            metodo, montar(token, dados), NULL, G_DBUS_CALL_FLAGS_NONE, -1, NULL, &e);
  if (!r) { fprintf(stderr, "ERRO portal %s: %s\n", metodo, e ? e->message : "?"); fflush(stderr); g_clear_error(&e); g_dbus_connection_signal_unsubscribe(bus, sub); return NULL; }
  g_variant_unref(r);
  int64_t limite = g_get_monotonic_time() + (int64_t)esperaSeg * 1000000;
  while (!pd.feito && g_get_monotonic_time() < limite) {
    g_main_context_iteration(NULL, FALSE);
    struct pollfd p = {0, POLLIN, 0}; // o app fechou enquanto o seletor estava aberto: sai junto
    if (poll(&p, 1, 20) > 0 && (p.revents & (POLLHUP | POLLERR)) && !(p.revents & POLLIN)) break;
  }
  g_dbus_connection_signal_unsubscribe(bus, sub);
  if (!pd.feito) { fprintf(stderr, "ERRO portal %s: sem resposta\n", metodo); fflush(stderr); return NULL; }
  if (pd.resposta != 0) { fprintf(stderr, "ERRO %s\n", pd.resposta == 1 ? "cancelado" : "portal recusou"); fflush(stderr); if (pd.res) g_variant_unref(pd.res); return NULL; }
  return pd.res;
}

static char *sessao = NULL; static int tipos = 3; static const char *tokenAntes = NULL;
static GVariant *mCriar(const char *t, void *d) {
  (void)d; GVariantBuilder b; g_variant_builder_init(&b, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&b, "{sv}", "handle_token", g_variant_new_string(t));
  g_variant_builder_add(&b, "{sv}", "session_handle_token", g_variant_new_string(t));
  return g_variant_new("(a{sv})", &b);
}
static guint32 propriedadeU(const char *nome) {
  GVariant *r = g_dbus_connection_call_sync(bus, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.DBus.Properties", "Get",
                                            g_variant_new("(ss)", "org.freedesktop.portal.ScreenCast", nome), G_VARIANT_TYPE("(v)"), G_DBUS_CALL_FLAGS_NONE, -1, NULL, NULL);
  if (!r) return 0;
  GVariant *v = NULL; g_variant_get(r, "(v)", &v); guint32 u = g_variant_is_of_type(v, G_VARIANT_TYPE_UINT32) ? g_variant_get_uint32(v) : 0;
  g_variant_unref(v); g_variant_unref(r); return u;
}
static GVariant *mEscolher(const char *t, void *d) {
  (void)d; GVariantBuilder b; g_variant_builder_init(&b, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&b, "{sv}", "handle_token", g_variant_new_string(t));
  g_variant_builder_add(&b, "{sv}", "types", g_variant_new_uint32((guint32)tipos & propriedadeU("AvailableSourceTypes") ? (guint32)tipos & propriedadeU("AvailableSourceTypes") : (guint32)tipos));
  g_variant_builder_add(&b, "{sv}", "multiple", g_variant_new_boolean(FALSE));
  guint32 cursores = propriedadeU("AvailableCursorModes"); // o cursor desenhado na imagem (2); se o sistema não fizer, sem cursor
  g_variant_builder_add(&b, "{sv}", "cursor_mode", g_variant_new_uint32(cursores & 2 ? 2 : 1));
  if (propriedadeU("version") >= 4) {
    g_variant_builder_add(&b, "{sv}", "persist_mode", g_variant_new_uint32(2)); // lembra a escolha até a pessoa tirar (o seletor só na 1ª vez)
    if (tokenAntes && *tokenAntes) g_variant_builder_add(&b, "{sv}", "restore_token", g_variant_new_string(tokenAntes));
  }
  return g_variant_new("(oa{sv})", sessao, &b);
}
static GVariant *mComecar(const char *t, void *d) {
  (void)d; GVariantBuilder b; g_variant_builder_init(&b, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&b, "{sv}", "handle_token", g_variant_new_string(t));
  return g_variant_new("(osa{sv})", sessao, "", &b);
}

// abre a sessão do portal e devolve o "fio" do PipeWire (fd) e o número da imagem (nó). -1 = erro/cancelado
static int abrirPortal(uint32_t *no) {
  GError *e = NULL;
  bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &e);
  if (!bus) { fprintf(stderr, "ERRO sessão D-Bus: %s\n", e ? e->message : "?"); return -1; }
  const char *u = g_dbus_connection_get_unique_name(bus); // ":1.42" -> "1_42" (o caminho dos pedidos usa o nome assim)
  snprintf(remetente, sizeof remetente, "%s", u + (u[0] == ':'));
  for (char *c = remetente; *c; c++) if (*c == '.') *c = '_';
  GVariant *r = pedir("CreateSession", mCriar, NULL, 30);
  if (!r) return -1;
  g_variant_lookup(r, "session_handle", "s", &sessao); g_variant_unref(r);
  if (!sessao) { fprintf(stderr, "ERRO portal sem sessão\n"); return -1; }
  if (!(r = pedir("SelectSources", mEscolher, NULL, 30))) return -1;
  g_variant_unref(r);
  if (!(r = pedir("Start", mComecar, NULL, 600))) return -1; // a pessoa escolhe no seletor (pode demorar)
  const char *tk = NULL;
  if (g_variant_lookup(r, "restore_token", "&s", &tk) && tk) { fprintf(stderr, "TOKEN %s\n", tk); fflush(stderr); }
  GVariant *fluxos = g_variant_lookup_value(r, "streams", G_VARIANT_TYPE("a(ua{sv})"));
  if (!fluxos || g_variant_n_children(fluxos) < 1) { fprintf(stderr, "ERRO portal sem imagem\n"); return -1; }
  GVariant *f0 = g_variant_get_child_value(fluxos, 0); GVariant *props = NULL;
  g_variant_get(f0, "(u@a{sv})", no, &props);
  guint32 tipo = 0; // 1 = tela, 2 = janela (a sala trata cada uma do seu jeito)
  if (g_variant_lookup(props, "source_type", "u", &tipo)) { fprintf(stderr, "TIPO %u\n", tipo); fflush(stderr); }
  // onde fica a tela escolhida (o portal informa para telas): o controle remoto põe o mouse no monitor certo. Janela: o Wayland não conta
  gint32 px = 0, py = 0, pw = 0, ph = 0;
  if (g_variant_lookup(props, "position", "(ii)", &px, &py) && g_variant_lookup(props, "size", "(ii)", &pw, &ph)) { fprintf(stderr, "POSICAO %d %d %d %d\n", px, py, pw, ph); fflush(stderr); }
  g_variant_unref(props); g_variant_unref(f0); g_variant_unref(fluxos); g_variant_unref(r);
  GUnixFDList *fds = NULL;
  GVariant *rr = g_dbus_connection_call_with_unix_fd_list_sync(bus, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.ScreenCast",
                                                               "OpenPipeWireRemote", g_variant_new("(oa{sv})", sessao, NULL), G_VARIANT_TYPE("(h)"),
                                                               G_DBUS_CALL_FLAGS_NONE, -1, NULL, &fds, NULL, &e);
  if (!rr) { fprintf(stderr, "ERRO portal PipeWire: %s\n", e ? e->message : "?"); return -1; }
  gint32 idx = 0; g_variant_get(rr, "(h)", &idx); g_variant_unref(rr);
  int fd = g_unix_fd_list_get(fds, idx, &e); g_object_unref(fds);
  return fd;
}
static void fecharPortal(void) {
  if (bus && sessao) g_dbus_connection_call_sync(bus, "org.freedesktop.portal.Desktop", sessao, "org.freedesktop.portal.Session", "Close", NULL, NULL, G_DBUS_CALL_FLAGS_NONE, 2000, NULL, NULL);
}

// ======================================================================== PipeWire: a imagem chega como DMA-BUF
static struct pw_thread_loop *laco = NULL; static struct pw_stream *fluxo = NULL; static struct spa_hook ouvinte;
static struct pw_buffer *fresco = NULL, *emUso = NULL;    // o quadro mais novo ainda não usado / o que está sendo desenhado agora
static uint32_t fonteW = 0, fonteH = 0, fonteDrm = 0; static uint64_t fonteMod = DRM_FORMAT_MOD_INVALID; static int fonteTemMod = 0;
static int fonteAcabou = 0, fonteSemDmabuf = 0; static int64_t chegaram = 0; // quadros novos que o sistema entregou

static const struct { uint32_t spa, drm; } FORMATOS[] = {
  {SPA_VIDEO_FORMAT_BGRx, DRM_FORMAT_XRGB8888}, {SPA_VIDEO_FORMAT_BGRA, DRM_FORMAT_ARGB8888},
  {SPA_VIDEO_FORMAT_RGBx, DRM_FORMAT_XBGR8888}, {SPA_VIDEO_FORMAT_RGBA, DRM_FORMAT_ABGR8888},
};
#define NFORMATOS (sizeof FORMATOS / sizeof FORMATOS[0])
static uint64_t mods[NFORMATOS][64]; static int nMods[NFORMATOS];

// os "modificadores" (o arranjo da imagem na memória da placa) que o nosso OpenGL consegue ler, por formato; mais o "implícito"
static void lerModificadores(void) {
  typedef EGLBoolean (*Q)(EGLDisplay, EGLint, EGLint, EGLuint64KHR *, EGLBoolean *, EGLint *);
  Q q = (Q)eglGetProcAddress("eglQueryDmaBufModifiersEXT");
  for (size_t f = 0; f < NFORMATOS; f++) {
    EGLint n = 0;
    if (q && q(dpy, (EGLint)FORMATOS[f].drm, 63, (EGLuint64KHR *)mods[f], NULL, &n) && n > 0) nMods[f] = n > 63 ? 63 : n;
    mods[f][nMods[f]++] = DRM_FORMAT_MOD_INVALID;
  }
}

static const struct spa_pod *formatoPod(struct spa_pod_builder *b, size_t f, int soUm, uint64_t mod) {
  struct spa_pod_frame o, c;
  spa_pod_builder_push_object(b, &o, SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat);
  spa_pod_builder_add(b, SPA_FORMAT_mediaType, SPA_POD_Id(SPA_MEDIA_TYPE_video), SPA_FORMAT_mediaSubtype, SPA_POD_Id(SPA_MEDIA_SUBTYPE_raw),
                      SPA_FORMAT_VIDEO_format, SPA_POD_Id(FORMATOS[f].spa), 0);
  if (soUm) { spa_pod_builder_prop(b, SPA_FORMAT_VIDEO_modifier, SPA_POD_PROP_FLAG_MANDATORY); spa_pod_builder_long(b, (int64_t)mod); }
  else {
    spa_pod_builder_prop(b, SPA_FORMAT_VIDEO_modifier, SPA_POD_PROP_FLAG_MANDATORY | SPA_POD_PROP_FLAG_DONT_FIXATE);
    spa_pod_builder_push_choice(b, &c, SPA_CHOICE_Enum, 0);
    spa_pod_builder_long(b, (int64_t)mods[f][0]);
    for (int i = 0; i < nMods[f]; i++) spa_pod_builder_long(b, (int64_t)mods[f][i]);
    spa_pod_builder_pop(b, &c);
  }
  spa_pod_builder_add(b, SPA_FORMAT_VIDEO_size, SPA_POD_CHOICE_RANGE_Rectangle(&SPA_RECTANGLE(1920, 1080), &SPA_RECTANGLE(1, 1), &SPA_RECTANGLE(8192, 8192)),
                      SPA_FORMAT_VIDEO_framerate, SPA_POD_CHOICE_RANGE_Fraction(&SPA_FRACTION((uint32_t)fps, 1), &SPA_FRACTION(0, 1), &SPA_FRACTION(360, 1)), 0);
  return spa_pod_builder_pop(b, &o);
}
static int todosFormatos(struct spa_pod_builder *b, const struct spa_pod **p, int de) {
  int n = de; for (size_t f = 0; f < NFORMATOS; f++) p[n++] = formatoPod(b, f, 0, 0); return n;
}

static void aoMudarEstado(void *d, enum pw_stream_state antes, enum pw_stream_state agora, const char *erroPw) {
  (void)d; (void)antes;
  if (agora == PW_STREAM_STATE_ERROR || agora == PW_STREAM_STATE_UNCONNECTED) { if (erroPw) fprintf(stderr, "ERRO pipewire %s\n", erroPw); fonteAcabou = 1; pw_thread_loop_signal(laco, false); }
}

static void aoMudarParam(void *d, uint32_t id, const struct spa_pod *param) {
  (void)d;
  if (id != SPA_PARAM_Format || !param) return;
  struct spa_video_info_raw info; memset(&info, 0, sizeof info);
  if (spa_format_video_raw_parse(param, &info) < 0) return;
  uint32_t drm = 0; size_t fi = 0;
  for (size_t f = 0; f < NFORMATOS; f++) if (FORMATOS[f].spa == info.format) { drm = FORMATOS[f].drm; fi = f; }
  const struct spa_pod_prop *pm = spa_pod_find_prop(param, NULL, SPA_FORMAT_VIDEO_modifier);
  if (!pm) { fonteSemDmabuf = 1; fonteAcabou = 1; pw_thread_loop_signal(laco, false); return; } // o sistema só manda cópia na memória comum
  uint8_t buf[4096]; struct spa_pod_builder b = SPA_POD_BUILDER_INIT(buf, sizeof buf);
  if (pm->flags & SPA_POD_PROP_FLAG_DONT_FIXATE) {
    // o sistema ofereceu vários arranjos: fixa o preferido dele (o 1º) e pede de novo; a próxima resposta já vem com um só
    const struct spa_pod *v = &pm->value; uint64_t m = DRM_FORMAT_MOD_INVALID;
    if (v->type == SPA_TYPE_Choice && SPA_POD_CHOICE_N_VALUES(v) > 0) m = ((const uint64_t *)SPA_POD_CHOICE_VALUES(v))[0];
    else if (v->type == SPA_TYPE_Long) m = (uint64_t)SPA_POD_VALUE(struct spa_pod_long, v);
    const struct spa_pod *p[NFORMATOS + 1]; p[0] = formatoPod(&b, fi, 1, m);
    int n = todosFormatos(&b, p, 1);
    pw_stream_update_params(fluxo, p, (uint32_t)n);
    return;
  }
  fonteW = info.size.width; fonteH = info.size.height; fonteDrm = drm;
  fonteMod = info.modifier;
#ifdef SPA_VIDEO_FLAG_MODIFIER
  fonteTemMod = (info.flags & SPA_VIDEO_FLAG_MODIFIER) != 0;
#else // (PipeWire 0.3.48, do Ubuntu 22.04: sem o aviso "flags") a mesma coisa: o formato combinado traz o modificador
  fonteTemMod = spa_pod_find_prop(param, NULL, SPA_FORMAT_VIDEO_modifier) != NULL;
#endif
  fprintf(stderr, "FONTE %u %u\n", fonteW, fonteH); fflush(stderr);
  const struct spa_pod *p[2];
  p[0] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_ParamBuffers, SPA_PARAM_Buffers, SPA_PARAM_BUFFERS_dataType, SPA_POD_Int(1 << SPA_DATA_DmaBuf));
  p[1] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_ParamMeta, SPA_PARAM_Meta, SPA_PARAM_META_type, SPA_POD_Id(SPA_META_Header),
                                    SPA_PARAM_META_size, SPA_POD_Int(sizeof(struct spa_meta_header)));
  pw_stream_update_params(fluxo, p, 2);
}

static int quadroBom(struct pw_buffer *b) {
  struct spa_buffer *s = b->buffer;
  if (s->n_datas < 1 || s->datas[0].type != SPA_DATA_DmaBuf || s->datas[0].fd < 0) return 0;
  if (s->datas[0].chunk && (s->datas[0].chunk->flags & SPA_CHUNK_FLAG_CORRUPTED)) return 0;
  struct spa_meta_header *h = spa_buffer_find_meta_data(s, SPA_META_Header, sizeof *h);
  if (h && (h->flags & SPA_META_HEADER_FLAG_CORRUPTED)) return 0;
  return 1;
}
// (no fio do PipeWire) fica só o quadro mais novo; os outros voltam na hora para o sistema
static void aoProcessar(void *d) {
  (void)d; struct pw_buffer *b, *novo = NULL;
  while ((b = pw_stream_dequeue_buffer(fluxo))) {
    if (!quadroBom(b)) { if (b->buffer->n_datas && b->buffer->datas[0].type != SPA_DATA_DmaBuf) fonteSemDmabuf = 1; pw_stream_queue_buffer(fluxo, b); continue; }
    if (novo) pw_stream_queue_buffer(fluxo, novo);
    novo = b;
  }
  if (!novo) return;
  chegaram++;
  if (fresco) pw_stream_queue_buffer(fluxo, fresco);
  fresco = novo;
}
// (no fio do PipeWire) a janela mudou de tamanho e o sistema recriou os quadros: os antigos deixam de existir. Esquece-os aqui, senão o
// laço devolvia um quadro que não existe mais (o aero-core caía depois de algumas trocas de tamanho)
static void aoRemover(void *d, struct pw_buffer *b) { (void)d; if (b == fresco) fresco = NULL; if (b == emUso) emUso = NULL; }
static const struct pw_stream_events EVENTOS = {PW_VERSION_STREAM_EVENTS, .state_changed = aoMudarEstado, .param_changed = aoMudarParam, .remove_buffer = aoRemover, .process = aoProcessar};

static int abrirPipewire(int fd, uint32_t no) {
  pw_init(NULL, NULL);
  laco = pw_thread_loop_new("aero-core", NULL);
  struct pw_context *ctx = pw_context_new(pw_thread_loop_get_loop(laco), NULL, 0);
  if (!laco || !ctx || pw_thread_loop_start(laco) < 0) return -1;
  pw_thread_loop_lock(laco);
  struct pw_core *core = pw_context_connect_fd(ctx, fd, NULL, 0);
  if (!core) { pw_thread_loop_unlock(laco); return -1; }
  fluxo = pw_stream_new(core, "aero-core", pw_properties_new(PW_KEY_MEDIA_TYPE, "Video", PW_KEY_MEDIA_CATEGORY, "Capture", PW_KEY_MEDIA_ROLE, "Screen", NULL));
  pw_stream_add_listener(fluxo, &ouvinte, &EVENTOS, NULL);
  uint8_t buf[8192]; struct spa_pod_builder b = SPA_POD_BUILDER_INIT(buf, sizeof buf);
  const struct spa_pod *p[NFORMATOS]; int n = todosFormatos(&b, p, 0);
  int r = pw_stream_connect(fluxo, PW_DIRECTION_INPUT, no, PW_STREAM_FLAG_AUTOCONNECT, p, (uint32_t)n);
  pw_thread_loop_unlock(laco);
  return r;
}

// o quadro mais novo (ou o mesmo de antes, se a imagem não mudou) como Quadro do aero-kms. 0 = ok, 1 = ainda nada
// (o sistema só manda quadro quando a imagem muda: sem quadro novo, não desenha nem codifica nada, e a placa fica para o jogo; uma vez por
// segundo repete o último, para quem entrar agora receber imagem)
static int64_t ultimoDesenho = 0;
static int lerFonte(Quadro *q) {
  memset(q, 0, sizeof *q);
  pw_thread_loop_lock(laco);
  int novo = 0;
  if (fresco) { if (emUso) pw_stream_queue_buffer(fluxo, emUso); emUso = fresco; fresco = NULL; novo = 1; }
  int r = 1;
  if (emUso && fonteW && fonteDrm && (novo || agoraUs() - ultimoDesenho > 1000000)) {
    ultimoDesenho = agoraUs();
    struct spa_buffer *s = emUso->buffer;
    q->w = fonteW; q->h = fonteH; q->formato = fonteDrm; q->temMod = fonteTemMod; q->mod = fonteMod; r = 0;
    for (uint32_t i = 0; i < s->n_datas && i < 4; i++) {
      q->fd[i] = dup((int)s->datas[i].fd); q->off[i] = s->datas[i].chunk->offset; q->pitch[i] = (uint32_t)s->datas[i].chunk->stride; q->n = (int)i + 1;
      if (q->fd[i] < 0) r = -1;
    }
  }
  pw_thread_loop_unlock(laco);
  if (r < 0) soltarQuadro(q);
  return r;
}

// (Fase 1) o mesmo desenho do aero-kms, mas SEM esperar a placa terminar (glFinish): com um jogo pesado, a espera ficava atrás da fila inteira
// do jogo e só dava ~40 quadros por segundo (o aero-kms escapa disso com a prioridade alta, que precisa de permissão especial). A ordem entre
// o desenho e o codificador é garantida pela própria placa (o kernel sincroniza quem usa a mesma imagem), então aqui só se entrega o trabalho
static int desenharSemEsperar(const Quadro *q, AVFrame *vf) {
  Alvo *a = alvoDe(vf);
  if (!a) return -1;
  EGLImageKHR img = importar(q->n, q->fd, q->off, q->pitch, q->w, q->h, q->formato, q->temMod, q->mod);
  if (img == EGL_NO_IMAGE_KHR) return -3;
  glBindTexture(GL_TEXTURE_EXTERNAL_OES, texTela); texDeImagem(GL_TEXTURE_EXTERNAL_OES, img);
  glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  glBindFramebuffer(GL_FRAMEBUFFER, a->fbo); glViewport(0, 0, vf->width, vf->height);
  static const GLfloat v[] = {-1, -1, 1, -1, -1, 1, 1, 1};
  glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, v); glEnableVertexAttribArray(0);
  glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
  glFlush();
  apagarImagem(dpy, img);
  return 0;
}
// (Fase 1) SEM OpenGL: o quadro do sistema (8 bits) vira direto uma imagem do VA-API, e a mudança de tamanho/cor (scale_vaapi) e o H.264 rodam
// fora da fila de desenho da placa, onde o jogo está. Com o OpenGL, cada cópia esperava atrás dos quadros do jogo (veja AERO-CORE.md)
static int direto = 1;
static enum AVPixelFormat corDe(uint32_t drm) {
  switch (drm) { case DRM_FORMAT_XRGB8888: return AV_PIX_FMT_BGR0; case DRM_FORMAT_ARGB8888: return AV_PIX_FMT_BGRA;
                 case DRM_FORMAT_XBGR8888: return AV_PIX_FMT_RGB0; case DRM_FORMAT_ABGR8888: return AV_PIX_FMT_RGBA; default: return AV_PIX_FMT_NONE; }
}
static void soltarDesc(void *o, uint8_t *d) { (void)o; av_free(d); }
static AVFrame *mapearVa(const Quadro *q) {
  AVDRMFrameDescriptor *d = av_mallocz(sizeof *d);
  if (!d) return NULL;
  off_t tam = lseek(q->fd[0], 0, SEEK_END);
  d->nb_objects = 1; d->objects[0].fd = q->fd[0]; d->objects[0].size = tam > 0 ? (size_t)tam : 0;
  d->objects[0].format_modifier = q->temMod ? q->mod : DRM_FORMAT_MOD_INVALID;
  d->nb_layers = 1; d->layers[0].format = q->formato; d->layers[0].nb_planes = 1;
  d->layers[0].planes[0].object_index = 0; d->layers[0].planes[0].offset = q->off[0]; d->layers[0].planes[0].pitch = q->pitch[0];
  AVFrame *dr = av_frame_alloc(), *va = av_frame_alloc();
  if (!dr || !va) { av_free(d); av_frame_free(&dr); av_frame_free(&va); return NULL; }
  dr->format = AV_PIX_FMT_DRM_PRIME; dr->width = (int)q->w; dr->height = (int)q->h;
  dr->data[0] = (uint8_t *)d; dr->buf[0] = av_buffer_create((uint8_t *)d, sizeof *d, soltarDesc, NULL, 0);
  va->format = AV_PIX_FMT_VAAPI; va->hw_frames_ctx = av_buffer_ref(rgb);
  int r = av_hwframe_map(va, dr, AV_HWFRAME_MAP_READ);
  av_frame_free(&dr);
  if (r < 0) { erro("VA-API não leu o quadro direto", r); av_frame_free(&va); return NULL; }
  return va;
}
static int esperarPlaca = 0; // AERO_CORE_ESPERAR=1: o jeito antigo (para comparar)

// ======================================================================== um fio por canal (opcional, veja "paralelo")
// No aero-kms os canais são codificados um depois do outro no mesmo laço: cada um espera a placa terminar o anterior, e com 4 canais cada
// um saía a 30 fps. Aqui cada canal tem o seu fio: o quadro é entregue a todos ao mesmo tempo e a placa trabalha neles juntos. Se um canal
// ainda está ocupado quando chega o próximo, ele pula para o mais novo (nunca atrasa os outros nem acumula fila).
#include <pthread.h>
typedef struct { pthread_t t; pthread_mutex_t fila, canal; pthread_cond_t cv; AVFrame *pend; int64_t capt; int vivo, ligado; AVFrame *fq; AVPacket *pk; } Fio;
static Fio fios[CANAIS];
static pthread_mutex_t travaSaida = PTHREAD_MUTEX_INITIALIZER;
// MEDIDO (2026-12-13, RX 580, jogo de 238 fps): em paralelo os canais ganham fps (2: 51 -> 58; 4: 30 -> 38), mas a conversão de vários tamanhos
// ao mesmo tempo disputa a placa com o jogo: 2 canais -18,5% e 4 canais -33% no jogo (um por vez: -4,3% e -3,5%). O jogo vem primeiro, então o
// padrão é um canal por vez; AERO_CORE_PARALELO=1 liga os fios (para medir)
static int paralelo = 0;

// ======================================================================== (1.0.26) o codificador próprio (aero-va.c): camadas de quadros
// Um canal codifica pelo aero-va.c (quadros em camadas T0/T1/T2: quem tem internet fraca recebe menos quadros, sem nada a mais aqui; e a taxa
// muda sem reabrir o codificador). Se ele não abrir ou falhar, o canal segue pelo FFmpeg como antes. AERO_CORE_VA=0 desliga (para comparar)
#include "aero-va.c"
static VADisplay vaDpy = NULL; static int usarVa = 1;
static VaH264 *vaEnc[CANAIS]; static AVFrame *vaSegura[CANAIS]; static int vaRecusado[CANAIS];
static void vaSoltarCanal(int id) { if (vaEnc[id]) { vaFechar(vaEnc[id]); vaEnc[id] = NULL; } av_frame_free(&vaSegura[id]); }
// o mesmo pacote "AK" do mandar(), com a camada nos bits 1-2 (0 = T0, 1 = T1, 2 = T2; o FFmpeg manda sempre 0 = "não pule")
static int mandarVa(const uint8_t *d, int n, int chave, int cam, int64_t capt, int id) {
  uint8_t cab[15] = {'A', 'K', (uint8_t)((chave ? 1 : 0) | ((cam & 3) << 1) | (id << 4))};
  uint32_t t32 = (uint32_t)n; uint64_t t = (uint64_t)capt;
  for (int i = 0; i < 4; i++) cab[3 + i] = (uint8_t)(t32 >> (8 * i));
  for (int i = 0; i < 8; i++) cab[7 + i] = (uint8_t)(t >> (8 * i));
  pthread_mutex_lock(&travaSaida);
  int r = escreverTudo(cab, sizeof cab) || escreverTudo(d, (size_t)n) ? -1 : 0;
  pthread_mutex_unlock(&travaSaida);
  return r;
}
// 1 = codificado pelo próprio, 0 = este quadro vai pelo FFmpeg, -1 = o app fechou a leitura
static int codificarVa(Canal *c, int id, AVFrame *fq, int64_t capt) {
  if (!usarVa || !vaDpy || vaRecusado[id] || fq->format != AV_PIX_FMT_VAAPI) return 0;
  VaH264 *e = vaEnc[id];
  if (e && (e->w != fq->width || e->h != fq->height || e->fps != c->fpsC)) { vaSoltarCanal(id); e = NULL; }
  if (!e) {
    int cor[4] = {fq->color_primaries != AVCOL_PRI_UNSPECIFIED ? (int)fq->color_primaries : -1, fq->color_trc != AVCOL_TRC_UNSPECIFIED ? (int)fq->color_trc : -1,
                  fq->colorspace != AVCOL_SPC_UNSPECIFIED ? (int)fq->colorspace : -1, fq->color_range == AVCOL_RANGE_UNSPECIFIED ? -1 : fq->color_range == AVCOL_RANGE_JPEG};
    e = vaEnc[id] = vaAbrir(vaDpy, fq->width, fq->height, c->fpsC, c->kbps, cor);
    if (!e) { vaRecusado[id] = 1; fprintf(stderr, "CODIFICADOR ffmpeg (o proprio nao abriu)\n"); fflush(stderr); return 0; }
    c->pedirIdr = 1; c->kbpsAtual = c->kbps;
    fprintf(stderr, "CODIFICADOR proprio %d (camadas, taxa %s)\n", id, e->vbr ? "variavel com teto" : "fixa"); fflush(stderr);
  }
  if (c->kbps != c->kbpsAtual) { vaTaxa(e, c->kbps); c->kbpsAtual = c->kbps; fprintf(stderr, "TAXA %d %d\n", id, c->kbps); fflush(stderr); }
  int idr = c->pedirIdr; c->pedirIdr = 0;
  uint8_t *d = NULL; int tam = 0, cam = 0, ch = 0; int64_t hp = capt;
  if (vaCodificar(e, (VASurfaceID)(uintptr_t)fq->data[3], idr, capt, &d, &tam, &cam, &ch, &hp) < 0) {
    vaSoltarCanal(id); vaRecusado[id] = 1; c->pedirIdr = 1; // o FFmpeg assume já neste quadro, começando inteiro
    fprintf(stderr, "CODIFICADOR ffmpeg (o proprio falhou)\n"); fflush(stderr); return 0;
  }
  // a placa ainda lê a imagem deste quadro até o próximo: segura ela; a do anterior (já codificada) pode ir
  AVFrame *velho = vaSegura[id]; vaSegura[id] = av_frame_clone(fq); av_frame_free(&velho);
  if (tam && mandarVa(d, tam, ch, cam, hp, id) < 0) return -1;
  return 1;
}

// (1.0.27) RITMO FIXO, como um monitor: o jogo desenhou menos quadros do que a pessoa escolheu (40 de 60, por exemplo) ou a tela está parada:
// mesmo assim sai um quadro a cada 1/fps, repetindo a última imagem. Quem assiste recebe sempre o fps escolhido (a imagem anda no ritmo
// do jogo, mas o vídeo não "engasga" de ritmo), e o app não confunde jogo lento com placa sem fôlego (antes juntava os canais à toa).
// A repetição NÃO converte de novo: a placa só codifica a mesma imagem (quase tudo "igual ao anterior", poucos bytes). Só no codificador
// próprio (aero-va.c); um canal que caiu no FFmpeg continua como antes. AERO_CORE_RITMO_FIXO=0 desliga
static int ritmoFixo = 1;
static int repetirVa(Canal *c, int id, int64_t capt) {
  VaH264 *e = vaEnc[id]; AVFrame *f = vaSegura[id];
  if (!usarVa || !e || !f || vaRecusado[id]) return 0;
  if (c->kbps != c->kbpsAtual) { vaTaxa(e, c->kbps); c->kbpsAtual = c->kbps; fprintf(stderr, "TAXA %d %d\n", id, c->kbps); fflush(stderr); }
  int idr = c->pedirIdr; c->pedirIdr = 0;
  uint8_t *d = NULL; int tam = 0, cam = 0, ch = 0; int64_t hp = capt;
  if (vaCodificar(e, (VASurfaceID)(uintptr_t)f->data[3], idr, capt, &d, &tam, &cam, &ch, &hp) < 0) {
    vaSoltarCanal(id); vaRecusado[id] = 1; c->pedirIdr = 1;
    fprintf(stderr, "CODIFICADOR ffmpeg (o proprio falhou)\n"); fflush(stderr); return 0;
  }
  if (tam && mandarVa(d, tam, ch, cam, hp, id) < 0) return -1;
  return 1;
}

static int mandarTravado(AVPacket *pk, int64_t capt, int id) { pthread_mutex_lock(&travaSaida); int r = mandar(pk, capt, id); pthread_mutex_unlock(&travaSaida); return r; }
// o mesmo do codificarCanal do aero-kms, sem a conta do ritmo (o laço principal já decidiu que o quadro é deste canal) e com a saída travada
static int codificarNoFio(Canal *c, int id, AVFrame *vf, AVFrame *fq, AVPacket *saida, int64_t capt) {
  if (!c->src || av_buffersrc_add_frame_flags(c->src, vf, AV_BUFFERSRC_FLAG_KEEP_REF) < 0) return 0;
  while (av_buffersink_get_frame(c->sink, fq) >= 0) {
    int v = codificarVa(c, id, fq, capt);
    if (v) { av_frame_unref(fq); if (v < 0) return -1; continue; }
    talvezTrocarTaxa(c, id);
    if (!c->enc) { av_frame_unref(fq); break; }
    c->capt[c->n & 63] = capt; fq->pts = c->n++;
    if (c->pedirIdr) { fq->pict_type = AV_PICTURE_TYPE_I; fq->flags |= AV_FRAME_FLAG_KEY; c->pedirIdr = 0; } else { fq->pict_type = AV_PICTURE_TYPE_NONE; fq->flags &= ~AV_FRAME_FLAG_KEY; }
    if (avcodec_send_frame(c->enc, fq) < 0) { av_frame_unref(fq); continue; }
    av_frame_unref(fq);
    while (avcodec_receive_packet(c->enc, saida) >= 0) {
      int falhou = mandarTravado(saida, saida->pts >= 0 && saida->pts < c->n && c->n - saida->pts < 64 ? c->capt[saida->pts & 63] : capt, id);
      av_packet_unref(saida);
      if (falhou) return -1;
    }
  }
  return 0;
}
static void *rodarFio(void *a) {
  int id = (int)(intptr_t)a; Fio *f = &fios[id];
  pthread_mutex_lock(&f->fila);
  while (f->vivo) {
    while (f->vivo && !f->pend) pthread_cond_wait(&f->cv, &f->fila);
    if (!f->vivo) break;
    AVFrame *vf = f->pend; int64_t capt = f->capt; f->pend = NULL;
    pthread_mutex_unlock(&f->fila);
    pthread_mutex_lock(&f->canal);
    if (canais[id].ativo && canais[id].enc && codificarNoFio(&canais[id], id, vf, f->fq, f->pk, capt) < 0) sair = 1;
    pthread_mutex_unlock(&f->canal);
    av_frame_free(&vf);
    pthread_mutex_lock(&f->fila);
  }
  pthread_mutex_unlock(&f->fila);
  return NULL;
}
static void ligarFios(void) {
  for (int i = 0; i < CANAIS; i++) {
    Fio *f = &fios[i]; pthread_mutex_init(&f->fila, NULL); pthread_mutex_init(&f->canal, NULL); pthread_cond_init(&f->cv, NULL);
    f->vivo = 1; f->fq = av_frame_alloc(); f->pk = av_packet_alloc();
    f->ligado = pthread_create(&f->t, NULL, rodarFio, (void *)(intptr_t)i) == 0;
  }
}
// entrega o quadro ao fio do canal (se ele ainda estava com um esperando, troca pelo mais novo)
static void entregar(int id, AVFrame *vf, int64_t capt) {
  Fio *f = &fios[id]; AVFrame *r = av_frame_clone(vf); if (!r) return;
  pthread_mutex_lock(&f->fila);
  if (f->pend) av_frame_free(&f->pend);
  f->pend = r; f->capt = capt;
  pthread_cond_signal(&f->cv);
  pthread_mutex_unlock(&f->fila);
}
static void esvaziarFila(int id) { Fio *f = &fios[id]; pthread_mutex_lock(&f->fila); if (f->pend) av_frame_free(&f->pend); pthread_mutex_unlock(&f->fila); }
static void travarCanal(int id) { if (paralelo) { esvaziarFila(id); pthread_mutex_lock(&fios[id].canal); } }
static void soltarCanal(int id) { if (paralelo) pthread_mutex_unlock(&fios[id].canal); }
static void desligarFios(void) {
  for (int i = 0; i < CANAIS; i++) { Fio *f = &fios[i]; pthread_mutex_lock(&f->fila); f->vivo = 0; pthread_cond_signal(&f->cv); pthread_mutex_unlock(&f->fila); }
  for (int i = 0; i < CANAIS; i++) { Fio *f = &fios[i]; if (f->ligado) pthread_join(f->t, NULL); if (f->pend) av_frame_free(&f->pend); av_frame_free(&f->fq); av_packet_free(&f->pk); }
}
// os comandos do app: os mesmos do aero-kms (lerComandos), mas o "X" (fechar um canal) espera o fio dele terminar o quadro que está codificando
static void lerComandosCore(void) {
  static char buf[512]; static int n = 0;
  struct pollfd p = {0, POLLIN, 0};
  while (poll(&p, 1, 0) > 0) {
    if (p.revents & (POLLHUP | POLLERR) && !(p.revents & POLLIN)) { sair = 1; return; }
    ssize_t r = read(0, buf + n, sizeof buf - 1 - (size_t)n);
    if (r <= 0) { sair = 1; return; }
    n += (int)r; buf[n] = 0;
    char *ini = buf, *fim;
    while ((fim = strchr(ini, '\n'))) {
      *fim = 0;
      int a = 0, b = 0, c = 0, d = 0, k = sscanf(ini + 1, "%d %d %d %d", &a, &b, &c, &d);
      if (ini[0] == 'K') { if (k >= 1) { if (canalValido(a)) canais[a].pedirIdr = 1; } else for (int i = 0; i < CANAIS; i++) canais[i].pedirIdr = 1; }
      else if (ini[0] == 'B') { int id = k >= 2 ? a : 0, v = k >= 2 ? b : a; if (canalValido(id) && v >= 300 && v <= 150000) canais[id].kbps = v; }
      else if (ini[0] == 'C' && k == 4 && canalValido(a) && b >= 144 && b <= 4320 && c >= 10 && c <= 240 && d >= 300 && d <= 150000) {
        Canal *ca = &canais[a];
        if (!ca->ativo || ca->alt != b || ca->fps != c) ca->refazer = 1;
        ca->ativo = 1; ca->alt = b; ca->fps = c; ca->kbps = d;
      }
      else if (ini[0] == 'X' && k >= 1 && canalValido(a)) { travarCanal(a); canais[a].ativo = 0; vaSoltarCanal(a); vaRecusado[a] = 0; fecharCanal(&canais[a]); soltarCanal(a); }
      else if (ini[0] == 'Q') sair = 1;
      ini = fim + 1;
    }
    n = (int)strlen(ini); memmove(buf, ini, (size_t)n + 1);
    if (n > 400) n = 0;
  }
}

// a janela mudou de tamanho: as imagens de 8 bits e os canais são refeitos no tamanho novo (o par de sempre: nunca ímpar)
static void refazerTudo(void) {
  for (int i = 0; i < nAlvos; i++) { apagarImagem(dpy, alvos[i].img); glDeleteTextures(1, &alvos[i].tex); glDeleteFramebuffers(1, &alvos[i].fbo); }
  nAlvos = 0;
  for (int i = 0; i < CANAIS; i++) if (canais[i].ativo) { travarCanal(i); vaSoltarCanal(i); fecharCanal(&canais[i]); canais[i].refazer = 1; soltarCanal(i); }
  av_buffer_unref(&rgb);
}

// ======================================================================== (1.0.26) NVIDIA no Linux: NVENC
// A NVIDIA não codifica pelo VA-API no Linux (o driver dela só decodifica), então lá o Aero Core não abria e a transmissão ia pelo caminho
// antigo, codificada no processador. Aqui, sem VA-API e com o codificador da NVIDIA presente (libnvidia-encode, que vem com o driver), a
// imagem do portal (DMA-BUF) é desenhada pelo OpenGL no tamanho de cada canal e o NVENC lê direto dessa textura (ele aceita o OpenGL como
// "aparelho" no Linux): nada passa pela memória do computador. Sem camadas de quadros por enquanto (todo quadro vai para todos, como no
// FFmpeg). Qualquer falha ao abrir: o Aero Core sai com erro e o app usa a captura de antes, como hoje. AERO_CORE_NVENC=0 desliga; =1 tenta o
// NVENC mesmo com VA-API (para testar). NÃO TESTADO numa NVIDIA de verdade (escrito sem uma placa dessas aqui): conferir com os amigos.
#if __has_include("ffnvcodec/nvEncodeAPI.h")
#include <dlfcn.h>
#include "ffnvcodec/nvEncodeAPI.h"
#define AERO_NV 1
static NV_ENCODE_API_FUNCTION_LIST nvf;
static int nvAbrirBiblioteca(void) {
  void *b = dlopen("libnvidia-encode.so.1", RTLD_NOW | RTLD_LOCAL);
  if (!b) return -1;
  NVENCSTATUS (*maxVer)(uint32_t *) = (NVENCSTATUS (*)(uint32_t *))dlsym(b, "NvEncodeAPIGetMaxSupportedVersion");
  NVENCSTATUS (*criar)(NV_ENCODE_API_FUNCTION_LIST *) = (NVENCSTATUS (*)(NV_ENCODE_API_FUNCTION_LIST *))dlsym(b, "NvEncodeAPICreateInstance");
  if (!maxVer || !criar) return -1;
  uint32_t v = 0; if (maxVer(&v) != NV_ENC_SUCCESS) return -1;
  if (v < ((NVENCAPI_MAJOR_VERSION << 4) | NVENCAPI_MINOR_VERSION)) { fprintf(stderr, "ERRO nvenc driver antigo (%u.%u)\n", v >> 4, v & 15); fflush(stderr); return -1; }
  memset(&nvf, 0, sizeof nvf); nvf.version = NV_ENCODE_API_FUNCTION_LIST_VER;
  if (criar(&nvf) != NV_ENC_SUCCESS || !nvf.nvEncOpenEncodeSessionEx) return -1;
  return 0;
}

typedef struct { void *enc, *bs; NV_ENC_REGISTERED_PTR reg; NV_ENC_INITIALIZE_PARAMS ini; NV_ENC_CONFIG cfg; GLuint tex, fbo; int w, h, fps, kbps; } Nv;
static Nv nv[CANAIS];
static void nvFechar(Nv *e) {
  if (e->enc) {
    if (e->reg) nvf.nvEncUnregisterResource(e->enc, e->reg);
    if (e->bs) nvf.nvEncDestroyBitstreamBuffer(e->enc, e->bs);
    nvf.nvEncDestroyEncoder(e->enc);
  }
  if (e->fbo) glDeleteFramebuffers(1, &e->fbo);
  if (e->tex) glDeleteTextures(1, &e->tex);
  memset(e, 0, sizeof *e);
}
static void nvTaxa(Nv *e, int kbps) { // a média no teto (taxa variável com teto, como nos outros); o "balde" de ~1 quadro: tamanho estável
  NV_ENC_RC_PARAMS *rc = &e->cfg.rcParams;
  rc->rateControlMode = NV_ENC_PARAMS_RC_VBR; rc->averageBitRate = rc->maxBitRate = (uint32_t)kbps * 1000;
  rc->vbvBufferSize = rc->vbvInitialDelay = (uint32_t)((int64_t)kbps * 1000 / e->fps);
  e->kbps = kbps;
}
static int nvAbrir(Nv *e, int w, int h, int fpsC, int kbpsC) {
  NVENCSTATUS r;
  NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS op = {0}; op.version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER; op.deviceType = NV_ENC_DEVICE_TYPE_OPENGL; op.device = NULL; op.apiVersion = NVENCAPI_VERSION;
  if ((r = nvf.nvEncOpenEncodeSessionEx(&op, &e->enc)) != NV_ENC_SUCCESS) { e->enc = NULL; fprintf(stderr, "ERRO nvenc abrir sessao %d\n", (int)r); fflush(stderr); return -1; }
  e->w = w; e->h = h; e->fps = fpsC;
  NV_ENC_PRESET_CONFIG pc = {0}; pc.version = NV_ENC_PRESET_CONFIG_VER; pc.presetCfg.version = NV_ENC_CONFIG_VER;
  if ((r = nvf.nvEncGetEncodePresetConfigEx(e->enc, NV_ENC_CODEC_H264_GUID, NV_ENC_PRESET_P1_GUID, NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY, &pc)) != NV_ENC_SUCCESS) { fprintf(stderr, "ERRO nvenc preset %d\n", (int)r); fflush(stderr); nvFechar(e); return -1; }
  e->cfg = pc.presetCfg; e->cfg.version = NV_ENC_CONFIG_VER;
  e->cfg.profileGUID = NV_ENC_H264_PROFILE_HIGH_GUID;
  e->cfg.gopLength = (uint32_t)fpsC * 4; e->cfg.frameIntervalP = 1; // sem quadros B; quadro inteiro quando pedido (ou a cada 4 s, como no Windows)
  nvTaxa(e, kbpsC);
  NV_ENC_CONFIG_H264 *hc = &e->cfg.encodeCodecConfig.h264Config;
  hc->idrPeriod = e->cfg.gopLength; hc->repeatSPSPPS = 1; hc->outputAUD = 0;
  // cores: BT.709 16-235, o mesmo que o resto do Aero diz (o NVENC converte o RGB da textura seguindo isto)
  hc->h264VUIParameters.videoSignalTypePresentFlag = 1; hc->h264VUIParameters.videoFormat = 5; hc->h264VUIParameters.videoFullRangeFlag = 0;
  hc->h264VUIParameters.colourDescriptionPresentFlag = 1; hc->h264VUIParameters.colourPrimaries = 1; hc->h264VUIParameters.transferCharacteristics = 1; hc->h264VUIParameters.colourMatrix = 1;
  NV_ENC_INITIALIZE_PARAMS *ip = &e->ini; memset(ip, 0, sizeof *ip);
  ip->version = NV_ENC_INITIALIZE_PARAMS_VER; ip->encodeGUID = NV_ENC_CODEC_H264_GUID; ip->presetGUID = NV_ENC_PRESET_P1_GUID; ip->tuningInfo = NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY;
  ip->encodeWidth = ip->darWidth = ip->maxEncodeWidth = (uint32_t)w; ip->encodeHeight = ip->darHeight = ip->maxEncodeHeight = (uint32_t)h;
  ip->frameRateNum = (uint32_t)fpsC; ip->frameRateDen = 1; ip->enablePTD = 1; ip->encodeConfig = &e->cfg;
  if ((r = nvf.nvEncInitializeEncoder(e->enc, ip)) != NV_ENC_SUCCESS) { fprintf(stderr, "ERRO nvenc iniciar %d\n", (int)r); fflush(stderr); nvFechar(e); return -1; }
  NV_ENC_CREATE_BITSTREAM_BUFFER cb = {0}; cb.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER;
  if (nvf.nvEncCreateBitstreamBuffer(e->enc, &cb) != NV_ENC_SUCCESS) { nvFechar(e); return -1; }
  e->bs = cb.bitstreamBuffer;
  // a textura do canal (RGBA 8 bits = o ABGR do NVENC), onde o OpenGL desenha a imagem no tamanho do canal
  glGenTextures(1, &e->tex); glBindTexture(GL_TEXTURE_2D, e->tex);
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  glGenFramebuffers(1, &e->fbo); glBindFramebuffer(GL_FRAMEBUFFER, e->fbo);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, e->tex, 0);
  if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) { erro("nvenc: alvo de desenho incompleto", 0); nvFechar(e); return -1; }
  NV_ENC_INPUT_RESOURCE_OPENGL_TEX gt = {e->tex, GL_TEXTURE_2D};
  NV_ENC_REGISTER_RESOURCE rr = {0}; rr.version = NV_ENC_REGISTER_RESOURCE_VER; rr.resourceType = NV_ENC_INPUT_RESOURCE_TYPE_OPENGL_TEX;
  rr.width = (uint32_t)w; rr.height = (uint32_t)h; rr.pitch = (uint32_t)w * 4; rr.resourceToRegister = &gt; rr.bufferFormat = NV_ENC_BUFFER_FORMAT_ABGR; rr.bufferUsage = NV_ENC_INPUT_IMAGE;
  if ((r = nvf.nvEncRegisterResource(e->enc, &rr)) != NV_ENC_SUCCESS) { fprintf(stderr, "ERRO nvenc textura %d\n", (int)r); fflush(stderr); nvFechar(e); return -1; }
  e->reg = rr.registeredResource;
  return 0;
}
// a taxa muda sem reabrir (e sem quadro inteiro)
static void nvTrocarTaxa(Nv *e, int kbpsC) {
  nvTaxa(e, kbpsC);
  NV_ENC_RECONFIGURE_PARAMS rp = {0}; rp.version = NV_ENC_RECONFIGURE_PARAMS_VER; rp.reInitEncodeParams = e->ini; rp.reInitEncodeParams.encodeConfig = &e->cfg;
  nvf.nvEncReconfigureEncoder(e->enc, &rp);
}
// codifica o que está na textura do canal e manda. 0 = ok, -1 = o app fechou a leitura, -2 = o codificador falhou
static int nvCodificar(Nv *e, int id, int idr, int64_t n, int64_t capt) {
  NV_ENC_MAP_INPUT_RESOURCE m = {0}; m.version = NV_ENC_MAP_INPUT_RESOURCE_VER; m.registeredResource = e->reg;
  if (nvf.nvEncMapInputResource(e->enc, &m) != NV_ENC_SUCCESS) return -2;
  NV_ENC_PIC_PARAMS pp = {0}; pp.version = NV_ENC_PIC_PARAMS_VER;
  pp.inputWidth = (uint32_t)e->w; pp.inputHeight = (uint32_t)e->h; pp.inputPitch = (uint32_t)e->w; pp.inputBuffer = m.mappedResource; pp.bufferFmt = m.mappedBufferFmt;
  pp.outputBitstream = e->bs; pp.pictureStruct = NV_ENC_PIC_STRUCT_FRAME; pp.inputTimeStamp = (uint64_t)n;
  if (idr) pp.encodePicFlags = NV_ENC_PIC_FLAG_FORCEIDR | NV_ENC_PIC_FLAG_OUTPUT_SPSPPS;
  NVENCSTATUS r = nvf.nvEncEncodePicture(e->enc, &pp);
  int res = 0;
  if (r == NV_ENC_SUCCESS) {
    NV_ENC_LOCK_BITSTREAM lb = {0}; lb.version = NV_ENC_LOCK_BITSTREAM_VER; lb.outputBitstream = e->bs;
    if (nvf.nvEncLockBitstream(e->enc, &lb) == NV_ENC_SUCCESS) {
      int chave = lb.pictureType == NV_ENC_PIC_TYPE_IDR || lb.pictureType == NV_ENC_PIC_TYPE_I;
      if (lb.bitstreamSizeInBytes && mandarVa(lb.bitstreamBufferPtr, (int)lb.bitstreamSizeInBytes, chave, 0, capt, id) < 0) res = -1;
      nvf.nvEncUnlockBitstream(e->enc, e->bs);
    } else res = -2;
  } else if (r != NV_ENC_ERR_NEED_MORE_INPUT) res = -2;
  nvf.nvEncUnmapInputResource(e->enc, m.mappedResource);
  return res;
}

// o laço inteiro com o NVENC (o mesmo ritmo, comandos e avisos do laço do VA-API)
static int rodarNvenc(void) {
  uint32_t no = 0;
  int fdPw = abrirPortal(&no);
  if (fdPw < 0) { fecharPortal(); return 6; }
  if (abrirPipewire(fdPw, no) < 0) { erro("PipeWire", 0); fecharPortal(); return 6; }
  fprintf(stderr, "CODIFICADOR nvenc (NVIDIA, pela textura do OpenGL)\n"); fflush(stderr);
  int64_t n = 0, proximo = agoraUs(), inicio = agoraUs(); int falhas = 0, pronto = 0, codigo = 0; uint32_t usadoW = 0, usadoH = 0;
  while (!sair) {
    lerComandosCore();
    if (sair) break;
    if (fonteAcabou) { if (fonteSemDmabuf) erro("o sistema não entrega a imagem pela placa (DMA-BUF)", 0); fprintf(stderr, "FIM fonte\n"); fflush(stderr); break; }
    proximo += 1000000 / fps;
    if (agoraUs() - proximo > 100000) proximo = agoraUs(); else esperarAte(proximo);
    int64_t capt = av_gettime_relative();
    int algum = 0; for (int i = 0; i < CANAIS; i++) { algum |= canais[i].ativo; if (!canais[i].ativo && nv[i].enc) nvFechar(&nv[i]); }
    if (!algum) continue;
    Quadro q;
    int r = lerFonte(&q);
    if (r == 1) {
      if (!pronto && agoraUs() - inicio > 10000000) { erro("a imagem não chegou", 0); codigo = 7; break; }
      if (pronto && ritmoFixo) { // (1.0.27) nada novo: a textura do canal ainda tem a última imagem; só codifica de novo, no ritmo
        for (int i = 0; i < CANAIS && !sair; i++) {
          Canal *c = &canais[i]; Nv *e = &nv[i];
          if (!c->ativo || !e->enc || c->refazer) continue;
          c->acc += c->fpsC; if (c->acc < fps) continue; c->acc -= fps;
          int idr = c->pedirIdr; c->pedirIdr = 0;
          int k = nvCodificar(e, i, idr, n, capt);
          if (k == -1) sair = 1; else if (k == -2) { nvFechar(e); c->refazer = 1; }
        }
        n++;
      }
      continue;
    }
    if (r < 0) { if (++falhas > fps * 3) { erro("não consegui ler a imagem", 0); codigo = 7; break; } continue; }
    if (q.w < 16 || q.h < 16) { soltarQuadro(&q); continue; } // janela minimizada: segura o último quadro
    if (q.w != usadoW || q.h != usadoH) { // tamanho novo (ou o primeiro): os canais são refeitos
      usadoW = q.w; usadoH = q.h; largB = (int)q.w & ~1; altB = (int)q.h & ~1;
      for (int i = 0; i < CANAIS; i++) { nvFechar(&nv[i]); if (canais[i].ativo) canais[i].refazer = 1; }
    }
    for (int i = 0; i < CANAIS; i++) {
      Canal *c = &canais[i];
      if (!c->ativo || !c->refazer) continue;
      c->refazer = 0; nvFechar(&nv[i]);
      c->altC = (c->alt < altB ? c->alt : altB) & ~1; c->larg = (int)((int64_t)largB * c->altC / altB) & ~1;
      c->fpsC = c->fps < fps ? c->fps : fps; c->acc = fps;
      if (nvAbrir(&nv[i], c->larg, c->altC, c->fpsC, c->kbps) < 0) { c->ativo = 0; if (i == 0 && !pronto) { codigo = 2; break; } continue; }
      c->kbpsAtual = c->kbps; c->pedirIdr = 1;
      fprintf(stderr, "TAXA %d %d\nCANAL %d %d %d %d\n", i, c->kbps, i, c->larg, c->altC, c->fpsC); fflush(stderr);
    }
    if (codigo) { soltarQuadro(&q); break; }
    if (!pronto) {
      if (!nv[0].enc) { soltarQuadro(&q); codigo = 2; break; }
      pronto = 1; fprintf(stderr, "PRONTO %d %d %d\n", canais[0].larg, canais[0].altC, canais[0].fpsC); fflush(stderr);
    }
    EGLImageKHR img = importar(q.n, q.fd, q.off, q.pitch, q.w, q.h, q.formato, q.temMod, q.mod);
    soltarQuadro(&q);
    if (img == EGL_NO_IMAGE_KHR) { if (++falhas > fps * 3) { erro("não consegui converter a imagem", 0); codigo = 7; break; } continue; }
    falhas = 0;
    glBindTexture(GL_TEXTURE_EXTERNAL_OES, texTela); texDeImagem(GL_TEXTURE_EXTERNAL_OES, img);
    glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    static const GLfloat v[] = {-1, -1, 1, -1, -1, 1, 1, 1};
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, v); glEnableVertexAttribArray(0);
    for (int i = 0; i < CANAIS && !sair; i++) {
      Canal *c = &canais[i]; Nv *e = &nv[i];
      if (!c->ativo || !e->enc) continue;
      c->acc += c->fpsC; if (c->acc < fps) continue; c->acc -= fps;
      if (c->kbps != c->kbpsAtual) { nvTrocarTaxa(e, c->kbps); c->kbpsAtual = c->kbps; fprintf(stderr, "TAXA %d %d\n", i, c->kbps); fflush(stderr); }
      glBindFramebuffer(GL_FRAMEBUFFER, e->fbo); glViewport(0, 0, e->w, e->h);
      glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
      glFlush(); // (o NVENC lê a textura no mesmo contexto: a ordem é a da fila do OpenGL)
      int idr = c->pedirIdr; c->pedirIdr = 0;
      int k = nvCodificar(e, i, idr, n, capt);
      if (k == -1) sair = 1;
      else if (k == -2) { fprintf(stderr, "ERRO nvenc codificar canal %d\n", i); fflush(stderr); nvFechar(e); c->refazer = 1; if (i == 0 && ++falhas > 3) { codigo = 3; sair = 1; } }
    }
    n++;
    apagarImagem(dpy, img);
  }
  if (laco) { pw_thread_loop_lock(laco); if (fluxo) pw_stream_disconnect(fluxo); pw_thread_loop_unlock(laco); pw_thread_loop_stop(laco); }
  fecharPortal();
  for (int i = 0; i < CANAIS; i++) nvFechar(&nv[i]);
  return codigo;
}
#else
#define AERO_NV 0
static int nvAbrirBiblioteca(void) { return -1; }
static int rodarNvenc(void) { return 5; }
#endif

int aero_core_main(int argc, char **argv) {
  // (Fase 2) o app pergunta se o aero-core que veio pronto no pacote abre neste PC (se faltar alguma biblioteca do sistema, nem chega aqui)
  if (argc > 1 && !strcmp(argv[1], "--sonda")) { printf("OK\n"); return 0; }
  const char *render = "/dev/dri/renderD128";
  for (int i = 1; i + 1 < argc; i++) {
    if (!strcmp(argv[i], "--render")) render = argv[++i];
    else if (!strcmp(argv[i], "--tipos")) tipos = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--token")) tokenAntes = argv[++i];
    else if (!strcmp(argv[i], "--fps")) fps = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--altura")) altura = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--kbps")) kbps = atoi(argv[++i]);
  }
  if (strncmp(render, "/dev/dri/renderD", 16)) { erro("aparelho inválido", 0); return 2; }
  if (tipos < 1 || tipos > 3) tipos = 3;
  if (fps < 10 || fps > 240) fps = 60;
  if (altura < 360 || altura > 4320) altura = 1080;
  if (kbps < 300 || kbps > 150000) kbps = 4000;
  signal(SIGPIPE, SIG_IGN);
  av_log_set_level(AV_LOG_ERROR);
  canais[0] = (Canal){.ativo = 1, .refazer = 1, .alt = altura, .fps = fps, .kbps = kbps};

  // 1) a placa (OpenGL + VA-API), antes do portal: a lista de arranjos que ela lê vai no pedido ao PipeWire
  if (iniciarGl(render) < 0) { erro("OpenGL da placa (EGL)", 0); return 5; }
  lerModificadores();
  AVBufferRef *vaDev = NULL;
  // (1.0.26) NVIDIA: sem VA-API para codificar, vai pelo NVENC (se o driver tiver). AERO_CORE_NVENC=0 desliga; =1 força (para testar)
  { const char *ev = getenv("AERO_CORE_RITMO_FIXO"); ritmoFixo = !(ev && ev[0] == '0'); }
  const char *evNv = getenv("AERO_CORE_NVENC");
  int r = evNv && evNv[0] == '1' ? -1 : av_hwdevice_ctx_create(&vaDev, AV_HWDEVICE_TYPE_VAAPI, render, NULL, 0);
  if (r < 0 && !(evNv && evNv[0] == '0') && nvAbrirBiblioteca() == 0) { av_buffer_unref(&vaDev); return rodarNvenc(); }
  if (r < 0) { erro("VA-API", r); return 5; }
  { const char *ev = getenv("AERO_CORE_VA"); usarVa = !(ev && ev[0] == '0'); }
  vaDpy = ((AVVAAPIDeviceContext *)((AVHWDeviceContext *)vaDev->data)->hwctx)->display;

  // 2) o seletor do sistema (ou a escolha lembrada) e a imagem pelo PipeWire
  uint32_t no = 0;
  int fdPw = abrirPortal(&no);
  if (fdPw < 0) { fecharPortal(); return 6; }
  if (abrirPipewire(fdPw, no) < 0) { erro("PipeWire", 0); fecharPortal(); return 6; }

  AVPacket *saida = av_packet_alloc();
  AVFrame *fq = av_frame_alloc();
  int64_t n = 0, proximo = agoraUs(), inicio = agoraUs(); int falhas = 0, pronto = 0; uint32_t usadoW = 0, usadoH = 0;
  esperarPlaca = getenv("AERO_CORE_ESPERAR") != NULL;
  if (getenv("AERO_CORE_OPENGL")) direto = 0; // (para comparar)
  if (getenv("AERO_CORE_PARALELO")) paralelo = 1;
  { const char *ev = getenv("AERO_CORE_RITMO_FIXO"); ritmoFixo = !(ev && ev[0] == '0'); }
  if (paralelo) ligarFios();
  const int ritmo = getenv("AERO_CORE_RITMO") != NULL; int64_t marcaRitmo = agoraUs(), chegaramAntes = 0, nAntes = 0;

  while (!sair) {
    lerComandosCore();
    if (sair) break;
    if (fonteAcabou) { if (fonteSemDmabuf) erro("o sistema não entrega a imagem pela placa (DMA-BUF)", 0); fprintf(stderr, "FIM fonte\n"); fflush(stderr); break; }
    proximo += 1000000 / fps;
    if (agoraUs() - proximo > 100000) proximo = agoraUs();
    else esperarAte(proximo);
    int64_t capt = av_gettime_relative();
    if (ritmo && agoraUs() - marcaRitmo >= 5000000) {
      double s5 = (agoraUs() - marcaRitmo) / 1e6;
      fprintf(stderr, "RITMO chegam %.1f desenhados %.1f\n", (chegaram - chegaramAntes) / s5, (n - nAntes) / s5); fflush(stderr);
      marcaRitmo = agoraUs(); chegaramAntes = chegaram; nAntes = n;
    }
    int algum = 0; for (int i = 0; i < CANAIS; i++) algum |= canais[i].ativo;
    if (!algum) continue;

    Quadro q;
    r = lerFonte(&q);
    if (r == 1) {
      if (!pronto && agoraUs() - inicio > 10000000) { erro("a imagem não chegou", 0); break; }
      if (pronto && ritmoFixo && !paralelo) for (int i = 0; i < CANAIS && !sair; i++) if (canais[i].ativo && canais[i].enc) { // (1.0.27) nada novo: repete no ritmo
        Canal *c = &canais[i]; c->acc += c->fpsC; if (c->acc < fps) continue; c->acc -= fps;
        if (repetirVa(c, i, capt) < 0) sair = 1;
      }
      continue;
    }
    if (r < 0) { if (++falhas > fps * 3) { erro("não consegui ler a imagem", 0); break; } continue; }
    if (q.w < 16 || q.h < 16) { soltarQuadro(&q); continue; } // janela minimizada: segura o último quadro

    if (rgb && (q.w != usadoW || q.h != usadoH)) refazerTudo();
    if (rgb && direto && corDe(q.formato) != ((AVHWFramesContext *)rgb->data)->sw_format) refazerTudo();
    if (!rgb && direto && corDe(q.formato) != AV_PIX_FMT_NONE) {
      usadoW = q.w; usadoH = q.h; largB = (int)q.w; altB = (int)q.h;
      rgb = av_hwframe_ctx_alloc(vaDev);
      AVHWFramesContext *fc = (AVHWFramesContext *)rgb->data;
      fc->format = AV_PIX_FMT_VAAPI; fc->sw_format = corDe(q.formato); fc->width = largB; fc->height = altB; fc->initial_pool_size = 0;
      if (av_hwframe_ctx_init(rgb) < 0) { av_buffer_unref(&rgb); direto = 0; fprintf(stderr, "AVISO sem caminho direto: volta ao OpenGL\n"); fflush(stderr); }
    }
    if (!rgb) {
      usadoW = q.w; usadoH = q.h;
      altB = (int)q.h > altura ? altura : (int)q.h;
      largB = (int)((int64_t)q.w * altB / q.h) & ~1; altB &= ~1;
      if (largB < 16) largB = 16;
      if (altB < 16) altB = 16;
      rgb = av_hwframe_ctx_alloc(vaDev);
      AVHWFramesContext *fc = (AVHWFramesContext *)rgb->data;
      fc->format = AV_PIX_FMT_VAAPI; fc->sw_format = AV_PIX_FMT_BGR0; fc->width = largB; fc->height = altB; fc->initial_pool_size = 8;
      if ((r = av_hwframe_ctx_init(rgb)) < 0) { erro("imagens do VA-API", r); soltarQuadro(&q); break; }
    }
    for (int i = 0; i < CANAIS; i++) if (canais[i].ativo && canais[i].refazer) {
      travarCanal(i); vaSoltarCanal(i); int ok = montarCanal(&canais[i], i) >= 0; if (!ok) canais[i].ativo = 0; soltarCanal(i);
      if (!ok && i == 0 && !pronto) break;
    }
    if (!pronto) {
      if (!canais[0].enc) { soltarQuadro(&q); break; }
      pronto = 1; fprintf(stderr, "PRONTO %d %d %d\n", canais[0].larg, canais[0].altC, canais[0].fpsC); fflush(stderr);
    }

    AVFrame *vf = NULL;
    if (direto && ((AVHWFramesContext *)rgb->data)->initial_pool_size == 0) {
      vf = mapearVa(&q); soltarQuadro(&q);
      if (!vf) { direto = 0; refazerTudo(); fprintf(stderr, "AVISO sem caminho direto: volta ao OpenGL\n"); fflush(stderr); continue; } // o próximo quadro já vai pelo OpenGL
      r = 0;
    } else {
      vf = av_frame_alloc();
      if (av_hwframe_get_buffer(rgb, vf, 0) < 0) { av_frame_free(&vf); soltarQuadro(&q); continue; }
      r = esperarPlaca ? desenhar(&q, vf) : desenharSemEsperar(&q, vf);
      soltarQuadro(&q);
    }
    if (r < 0) {
      av_frame_free(&vf);
      if (r == -3) fprintf(stderr, "ERRO formato %.4s mod %llx\n", (char *)&q.formato, (unsigned long long)q.mod);
      if (++falhas > fps * 3) { erro("não consegui converter a imagem", 0); break; }
      continue;
    }
    falhas = 0;
    vf->pts = n++;
    if (paralelo) { // cada canal pega o quadro se for a vez dele (um canal de 30 fps numa captura de 60 pega um sim, outro não)
      for (int i = 0; i < CANAIS; i++) if (canais[i].ativo && canais[i].enc) { Canal *c = &canais[i]; c->acc += c->fpsC; if (c->acc >= fps) { c->acc -= fps; entregar(i, vf, capt); } }
    } else for (int i = 0; i < CANAIS && !sair; i++) if (canais[i].ativo && canais[i].enc) { // (1.0.26) o mesmo ritmo do codificarCanal, pelo codificarNoFio (que tenta o próprio antes)
      Canal *c = &canais[i]; c->acc += c->fpsC; if (c->acc < fps) continue; c->acc -= fps;
      if (codificarNoFio(c, i, vf, fq, saida, capt) < 0) sair = 1;
    }
    av_frame_free(&vf);
  }
  if (laco) { pw_thread_loop_lock(laco); if (fluxo) pw_stream_disconnect(fluxo); pw_thread_loop_unlock(laco); pw_thread_loop_stop(laco); }
  fecharPortal();
  if (paralelo) desligarFios();
  for (int i = 0; i < CANAIS; i++) { vaSoltarCanal(i); fecharCanal(&canais[i]); }
  av_buffer_unref(&rgb);
  av_buffer_unref(&vaDev);
  av_frame_free(&fq); av_packet_free(&saida);
  return 0;
}

#ifdef AERO_CORE_LIB
// (módulo Rust) roda a captura inteira neste fio; volta quando ela acaba. cmdFd: o cano de onde vêm os comandos (fechar = parar)
int aero_core_rodar(int argc, char **argv, int cmdFd) { aeroCmdFd = cmdFd; return aero_core_main(argc, argv); }
#else
int main(int argc, char **argv) { return aero_core_main(argc, argv); }
#endif
