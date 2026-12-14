// (1.0.26, transmissão nova, passo 2) Codificador H.264 próprio do Aero Core no Linux, falando direto com a placa (VA-API), sem o FFmpeg no meio.
// Por quê: o FFmpeg não deixa escolher qual quadro serve de base para o próximo. Aqui escolhemos, e isso dá as CAMADAS de quadros:
//
//   quadro:  0    1    2    3    4    5    6    7    8 ...
//   camada:  T0   T2   T1   T2   T0   T2   T1   T2   T0
//   base:    -    0    0    2    0    4    4    6    4
//
//   T0 (1 a cada 4) só usa o T0 anterior; T1 usa o T0; T2 (metade de todos) usa o mais novo e NINGUÉM usa o T2 como base.
//   Então, para uma pessoa só, dá para pular os T2 (60 -> 30 fps) ou os T2 e T1 (60 -> 15 fps) sem estragar a imagem dela,
//   e sem nada a mais para quem transmite: é a MESMA codificação para todos (o custo: ~5% a mais de dados que o "sempre o anterior").
//   A RX 580 não faz camadas sozinha (max_num_temporal_layers_minus1=0), mas aceita a escolha da base: basta.
//
// Extra: trocar a taxa NÃO reabre o codificador nem manda quadro inteiro (o FFmpeg reabria): a qualidade sobe e desce sem engasgo.
// Sem qualquer peça (driver antigo, placa sem isso), vaAbrir devolve NULL e o Aero Core usa o FFmpeg como antes.
// Criado por Ryan Victtor.
#include <va/va.h>
#include <va/va_enc_h264.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

// ---------------------------------------------------------------- bits (cabeçalhos SPS/PPS/fatia)
typedef struct { uint8_t b[512]; int n; uint32_t acc; int nb; } VaBits; // n = bytes prontos, acc/nb = bits pendentes
static void vbPut(VaBits *w, uint32_t v, int bits) { for (int i = bits - 1; i >= 0; i--) { w->acc = (w->acc << 1) | ((v >> i) & 1); if (++w->nb == 8) { if (w->n < (int)sizeof w->b) w->b[w->n++] = (uint8_t)w->acc; w->acc = 0; w->nb = 0; } } }
static void vbUe(VaBits *w, uint32_t v) { uint32_t x = v + 1; int len = 0; while ((x >> len) > 1) len++; vbPut(w, 0, len); vbPut(w, x, len + 1); }
static void vbSe(VaBits *w, int32_t v) { vbUe(w, v <= 0 ? (uint32_t)(-2 * v) : (uint32_t)(2 * v - 1)); }
static void vbFim(VaBits *w) { vbPut(w, 1, 1); while (w->nb) vbPut(w, 0, 1); } // rbsp_trailing_bits
// NAL com código de início e os bytes anti-confusão (00 00 0x -> 00 00 03 0x); devolve o tamanho em BITS (o que o VA-API pede)
static int vaNal(uint8_t *out, int cap, int refIdc, int tipo, const VaBits *r, int comFim) {
  int o = 0; const uint8_t ini[4] = {0, 0, 0, 1}; memcpy(out, ini, 4); o = 4;
  out[o++] = (uint8_t)((refIdc << 5) | tipo);
  int zeros = 0;
  for (int i = 0; i < r->n && o < cap - 2; i++) {
    if (zeros >= 2 && r->b[i] <= 3) { out[o++] = 3; zeros = 0; }
    out[o++] = r->b[i]; zeros = r->b[i] ? 0 : zeros + 1;
  }
  int bits = o * 8;
  if (!comFim && r->nb) { // fatia: os bits que sobraram (o resto da fatia a placa escreve)
    out[o] = (uint8_t)(r->acc << (8 - r->nb)); bits += r->nb;
  }
  return bits;
}

// ---------------------------------------------------------------- o codificador
#define VA_REC 4 // imagens reconstruídas: T0, T1 e a atual (+1 de folga)
typedef struct {
  VADisplay d; VAConfigID cfg; VAContextID ctx;
  VASurfaceID rec[VA_REC]; int usoRec[VA_REC]; // 0 livre, 1 = T0 guardado, 2 = T1 guardado, 3 = em uso agora
  VABufferID saida[2]; int pend; // async: o quadro anterior ainda na placa (pend = índice da saída, -1 nenhum)
  int pendCamada, pendChave; int64_t pendHora; int pendCodigo;
  int w, h, mbw, mbh, fps, kbps, kbpsNovo, nivel;
  int k;            // quadros desde o último inteiro
  int voltarTaxa;   // o quadro inteiro ganhou taxa maior: o próximo volta à de sempre
  int vbr, alvo;    // (1.0.26) taxa variável com teto (se a placa tiver) e a média em % do teto
  int frameNum;     // frame_num do próximo quadro
  int idrId;
  int recT0, recT1; int fnT0, fnT1, pocT0, pocT1; // as bases guardadas (índice em rec, frame_num, ordem)
  int cor[4];       // primárias, transferência, matriz, faixa completa (do FFmpeg; -1 = não diz)
  uint8_t *buf; int bufCap; // o quadro pronto (cópia do que a placa escreveu)
} VaH264;

static int vaOk(VAStatus s, const char *onde) { if (s != VA_STATUS_SUCCESS) { fprintf(stderr, "ERRO va %s %s\n", onde, vaErrorStr(s)); fflush(stderr); return 0; } return 1; }

static int vaNivel(int w, int h, int fps) {
  long mbs = (long)((w + 15) / 16) * ((h + 15) / 16), mbps = mbs * fps;
  if (mbs <= 8192 && mbps <= 522240) return 42;
  if (mbs <= 22080 && mbps <= 983040) return 51;
  if (mbs <= 36864 && mbps <= 2073600) return 52;
  return 52; // (acima: os decodificadores olham pouco o nível)
}

static void vaFechar(VaH264 *e) {
  if (!e) return;
  for (int i = 0; i < 2; i++) if (e->saida[i] != VA_INVALID_ID) vaDestroyBuffer(e->d, e->saida[i]);
  if (e->ctx != VA_INVALID_ID) vaDestroyContext(e->d, e->ctx);
  vaDestroySurfaces(e->d, e->rec, VA_REC);
  if (e->cfg != VA_INVALID_ID) vaDestroyConfig(e->d, e->cfg);
  free(e->buf); free(e);
}

// cor: as do quadro que chega (para o vídeo sair com as mesmas cores do FFmpeg); -1 = não diz
static VaH264 *vaAbrir(VADisplay d, int w, int h, int fps, int kbps, const int cor[4]) {
  VaH264 *e = calloc(1, sizeof *e); if (!e) return NULL;
  e->d = d; e->cfg = VA_INVALID_ID; e->ctx = VA_INVALID_ID; e->saida[0] = e->saida[1] = VA_INVALID_ID; e->pend = -1;
  for (int i = 0; i < VA_REC; i++) e->rec[i] = VA_INVALID_SURFACE;
  e->w = w; e->h = h; e->mbw = (w + 15) / 16; e->mbh = (h + 15) / 16; e->fps = fps; e->kbps = e->kbpsNovo = kbps; e->nivel = vaNivel(w, h, fps);
  e->recT0 = e->recT1 = -1; memcpy(e->cor, cor, sizeof e->cor);
  VAConfigAttrib at[3] = {{VAConfigAttribRTFormat, 0}, {VAConfigAttribRateControl, 0}, {VAConfigAttribEncPackedHeaders, 0}};
  if (!vaOk(vaGetConfigAttributes(d, VAProfileH264Main, VAEntrypointEncSlice, at, 3), "atributos")) goto falhou;
  if (!(at[0].value & VA_RT_FORMAT_YUV420) || !(at[1].value & VA_RC_CBR) || at[2].value == VA_ATTRIB_NOT_SUPPORTED ||
      (at[2].value & (VA_ENC_PACKED_HEADER_SEQUENCE | VA_ENC_PACKED_HEADER_SLICE)) != (VA_ENC_PACKED_HEADER_SEQUENCE | VA_ENC_PACKED_HEADER_SLICE)) {
    fprintf(stderr, "ERRO va a placa não aceita o necessário\n"); fflush(stderr); goto falhou;
  }
  // (1.0.26) TAXA VARIÁVEL COM TETO: a taxa pedida vira o teto e a média fica nele (alvo 100%). Medido na RX 580 (VCE): a imagem em
  // movimento sai igual à da taxa fixa (31,79 dB nos dois) e a tela parada gasta ~15% menos (a taxa fixa enchia até o valor pedido).
  // Placa sem esse modo, ou que recusar: taxa fixa, como antes. AERO_VA_RC=cbr força a fixa; AERO_VA_ALVO=<%> troca a média (para medir)
  { const char *m = getenv("AERO_VA_RC"); e->vbr = !(m && !strcmp(m, "cbr")) && (at[1].value & VA_RC_VBR);
    const char *a = getenv("AERO_VA_ALVO"); e->alvo = a && atoi(a) >= 30 && atoi(a) <= 100 ? atoi(a) : 100; }
  VAConfigAttrib ped[3] = {{VAConfigAttribRTFormat, VA_RT_FORMAT_YUV420}, {VAConfigAttribRateControl, e->vbr ? VA_RC_VBR : VA_RC_CBR},
                           {VAConfigAttribEncPackedHeaders, VA_ENC_PACKED_HEADER_SEQUENCE | VA_ENC_PACKED_HEADER_SLICE}};
  if (vaCreateConfig(d, VAProfileH264Main, VAEntrypointEncSlice, ped, 3, &e->cfg) != VA_STATUS_SUCCESS && e->vbr) { e->vbr = 0; ped[1].value = VA_RC_CBR; e->cfg = VA_INVALID_ID; }
  if (e->cfg == VA_INVALID_ID && !vaOk(vaCreateConfig(d, VAProfileH264Main, VAEntrypointEncSlice, ped, 3, &e->cfg), "config")) goto falhou;
  if (!vaOk(vaCreateSurfaces(d, VA_RT_FORMAT_YUV420, (unsigned)(e->mbw * 16), (unsigned)(e->mbh * 16), e->rec, VA_REC, NULL, 0), "reconstruidas")) goto falhou;
  if (!vaOk(vaCreateContext(d, e->cfg, e->mbw * 16, e->mbh * 16, VA_PROGRESSIVE, e->rec, VA_REC, &e->ctx), "contexto")) goto falhou;
  unsigned tam = (unsigned)(e->mbw * e->mbh * 400 + 65536); // folga generosa: um quadro inteiro de alta qualidade cabe
  for (int i = 0; i < 2; i++) if (!vaOk(vaCreateBuffer(d, e->ctx, VAEncCodedBufferType, tam, 1, NULL, &e->saida[i]), "saida")) goto falhou;
  e->bufCap = (int)tam; e->buf = malloc(tam); if (!e->buf) goto falhou;
  return e;
falhou:
  vaFechar(e); return NULL;
}

static void vaTaxa(VaH264 *e, int kbps) { if (e && kbps > 0) e->kbpsNovo = kbps; } // vale no próximo quadro, sem reabrir

static int vaBuf(VaH264 *e, VABufferType t, unsigned tam, void *dados, VABufferID *ids, int *n) {
  if (!vaOk(vaCreateBuffer(e->d, e->ctx, t, tam, 1, dados, &ids[*n]), "buffer")) return 0;
  (*n)++; return 1;
}
static int vaMisc(VaH264 *e, VAEncMiscParameterType tipo, const void *p, unsigned tam, VABufferID *ids, int *n) {
  uint8_t m[sizeof(VAEncMiscParameterBuffer) + 128] = {0};
  VAEncMiscParameterBuffer *mb = (VAEncMiscParameterBuffer *)m; mb->type = tipo; memcpy(mb->data, p, tam);
  return vaBuf(e, VAEncMiscParameterBufferType, (unsigned)(sizeof(VAEncMiscParameterBuffer) + tam), m, ids, n);
}
static int vaPacked(VaH264 *e, int tipo, const uint8_t *dados, int bits, VABufferID *ids, int *n) {
  VAEncPackedHeaderParameterBuffer p = {.type = (uint32_t)tipo, .bit_length = (uint32_t)bits, .has_emulation_bytes = 1};
  return vaBuf(e, VAEncPackedHeaderParameterBufferType, sizeof p, &p, ids, n) &&
         vaBuf(e, VAEncPackedHeaderDataBufferType, (unsigned)((bits + 7) / 8), (void *)dados, ids, n);
}

static int vaSeqPps(VaH264 *e, uint8_t *out, int cap) {
  VaBits s = {0};
  vbPut(&s, 77, 8); vbPut(&s, 0, 8); vbPut(&s, (uint32_t)e->nivel, 8); // Main, sem restrições, nível
  vbUe(&s, 0);              // sps id
  vbUe(&s, 4);              // log2_max_frame_num_minus4 (256)
  vbUe(&s, 2);              // pic_order_cnt_type 2: a ordem de mostrar = a de decodificar (nada espera nada)
  vbUe(&s, 2);              // max_num_ref_frames: T0 e T1
  vbPut(&s, 1, 1);          // buracos no frame_num permitidos: quem recebe só os T0 (15 fps) pula frame_num de propósito
  vbUe(&s, (uint32_t)e->mbw - 1); vbUe(&s, (uint32_t)e->mbh - 1);
  vbPut(&s, 1, 1);          // frame_mbs_only
  vbPut(&s, 1, 1);          // direct_8x8_inference
  int cb = e->mbh * 16 - e->h, cr = e->mbw * 16 - e->w;
  vbPut(&s, (cb || cr) ? 1 : 0, 1);
  if (cb || cr) { vbUe(&s, 0); vbUe(&s, (uint32_t)cr / 2); vbUe(&s, 0); vbUe(&s, (uint32_t)cb / 2); }
  vbPut(&s, 1, 1);          // VUI
  vbPut(&s, 0, 1);          // aspect_ratio
  vbPut(&s, 0, 1);          // overscan
  int temCor = e->cor[0] >= 0 || e->cor[1] >= 0 || e->cor[2] >= 0, temFaixa = e->cor[3] >= 0;
  vbPut(&s, (temCor || temFaixa) ? 1 : 0, 1); // video_signal_type
  if (temCor || temFaixa) {
    vbPut(&s, 5, 3); vbPut(&s, e->cor[3] > 0 ? 1 : 0, 1); vbPut(&s, temCor ? 1 : 0, 1);
    if (temCor) { vbPut(&s, (uint32_t)(e->cor[0] >= 0 ? e->cor[0] : 2), 8); vbPut(&s, (uint32_t)(e->cor[1] >= 0 ? e->cor[1] : 2), 8); vbPut(&s, (uint32_t)(e->cor[2] >= 0 ? e->cor[2] : 2), 8); }
  }
  vbPut(&s, 0, 1);          // chroma_loc
  vbPut(&s, 0, 1);          // timing
  vbPut(&s, 0, 1); vbPut(&s, 0, 1); // hrd nal/vcl
  vbPut(&s, 0, 1);          // pic_struct
  vbPut(&s, 1, 1);          // bitstream_restriction: nenhum quadro espera (max_num_reorder_frames 0) -> quem assiste mostra na hora
  vbPut(&s, 1, 1); vbUe(&s, 0); vbUe(&s, 0); vbUe(&s, 15); vbUe(&s, 15); vbUe(&s, 0); vbUe(&s, 2);
  vbFim(&s);
  int o = vaNal(out, cap, 3, 7, &s, 1) / 8;
  VaBits p = {0};
  vbUe(&p, 0); vbUe(&p, 0); // pps id, sps id
  vbPut(&p, 1, 1);          // CABAC
  vbPut(&p, 0, 1);          // bottom_field_pic_order
  vbUe(&p, 0);              // slice groups
  vbUe(&p, 0); vbUe(&p, 0); // refs ativas l0/l1 = 1
  vbPut(&p, 0, 1); vbPut(&p, 0, 2); // sem pesos
  vbSe(&p, 0); vbSe(&p, 0); vbSe(&p, 0); // qp inicial 26, qs, croma
  vbPut(&p, 1, 1);          // deblocking_filter_control_present
  vbPut(&p, 0, 1); vbPut(&p, 0, 1);
  vbFim(&p);
  o += vaNal(out + o, cap - o, 3, 8, &p, 1) / 8;
  return o * 8;
}

// envia um quadro (NV12 na placa) e devolve o ANTERIOR pronto (a placa trabalha um quadro na frente, como o FFmpeg com async 2).
// idr = quadro inteiro. *dados/*tam/*camada/*chave/*hora = o quadro pronto (tam 0 = nada ainda). 0 = ok, <0 = erro (o canal volta ao FFmpeg)
static int vaCodificar(VaH264 *e, VASurfaceID src, int idr, int64_t hora, uint8_t **dados, int *tam, int *camada, int *chave, int64_t *horaPronto) {
  *tam = 0;
  if (idr || e->recT0 < 0) { idr = 1; e->k = 0; e->frameNum = 0; e->recT0 = e->recT1 = -1; for (int i = 0; i < VA_REC; i++) if (e->usoRec[i] != 3) e->usoRec[i] = 0; }
  int pos = e->k & 3, cam = idr ? 0 : pos == 0 ? 0 : pos == 2 ? 1 : 2, ref = cam != 2;
  // a base: T0 -> o T0 anterior; T1 -> o T0; T2 -> o mais novo (T1 se pos 3, T0 se pos 1)
  int base = idr ? -1 : cam == 0 ? e->recT0 : cam == 1 ? e->recT0 : (pos == 3 && e->recT1 >= 0 ? e->recT1 : e->recT0);
  int fnBase = base == e->recT0 ? e->fnT0 : e->fnT1, pocBase = base == e->recT0 ? e->pocT0 : e->pocT1;
  int atual = -1; for (int i = 0; i < VA_REC; i++) if (!e->usoRec[i]) { atual = i; break; }
  if (atual < 0) { fprintf(stderr, "ERRO va sem imagem livre\n"); fflush(stderr); return -1; }
  int fn = e->frameNum & 255, poc = idr ? 0 : 2 * e->k - (ref ? 0 : 1);
  int s = e->pend < 0 ? 0 : 1 - e->pend; // a saída livre

  VABufferID ids[16]; int n = 0; int ok = 1;
  int reconf = idr || e->kbpsNovo != e->kbps || e->voltarTaxa;
  if (reconf) {
    e->kbps = e->kbpsNovo;
    // (passo 3) o quadro inteiro do MEIO do vídeo (alguém perdeu algo ou entrou) sai para todos. Com a taxa de sempre, o controle o espremia:
    // a imagem de todo mundo borrava (36 -> 24 dB, medido com a tela de verdade) e levava ~1/3 s para voltar. Só nesse quadro a taxa vale x6
    // (o quadro fica com ~6x o tamanho de um comum: ~90 ms da taxa): cai só para ~30 dB e volta em ~5 quadros. O seguinte volta ao normal.
    // (x8 e x12 quase não borram, mas o quadro pesa mais na internet de quem está no limite.) AERO_VA_MULT_IDR=<n> troca (para medir)
    static int multIdr = 0; if (!multIdr) { const char *m = getenv("AERO_VA_MULT_IDR"); multIdr = m && atoi(m) >= 1 && atoi(m) <= 20 ? atoi(m) : 6; }
    int mult = idr && e->idrId > 0 ? multIdr : 1;
    e->voltarTaxa = mult != 1;
    VAEncSequenceParameterBufferH264 sq = {0};
    sq.level_idc = (uint8_t)e->nivel; sq.intra_period = sq.intra_idr_period = (uint32_t)e->fps * 30; sq.ip_period = 1;
    sq.bits_per_second = (uint32_t)e->kbps * 1000; sq.max_num_ref_frames = 2;
    sq.picture_width_in_mbs = (uint16_t)e->mbw; sq.picture_height_in_mbs = (uint16_t)e->mbh;
    sq.seq_fields.bits.chroma_format_idc = 1; sq.seq_fields.bits.frame_mbs_only_flag = 1; sq.seq_fields.bits.direct_8x8_inference_flag = 1;
    sq.seq_fields.bits.log2_max_frame_num_minus4 = 4; sq.seq_fields.bits.pic_order_cnt_type = 2;
    int cb = e->mbh * 16 - e->h, cr = e->mbw * 16 - e->w;
    sq.frame_cropping_flag = (cb || cr) ? 1 : 0; sq.frame_crop_right_offset = (uint32_t)cr / 2; sq.frame_crop_bottom_offset = (uint32_t)cb / 2;
    sq.vui_parameters_present_flag = 1; sq.vui_fields.bits.bitstream_restriction_flag = 1; sq.vui_fields.bits.motion_vectors_over_pic_boundaries_flag = 1;
    sq.vui_fields.bits.log2_max_mv_length_horizontal = 15; sq.vui_fields.bits.log2_max_mv_length_vertical = 15;
    ok = ok && vaBuf(e, VAEncSequenceParameterBufferType, sizeof sq, &sq, ids, &n);
    VAEncMiscParameterRateControl rc = {0};
    rc.bits_per_second = (uint32_t)(e->kbps * mult) * 1000; rc.target_percentage = e->vbr ? (uint32_t)e->alvo : 100; rc.window_size = 1000; rc.initial_qp = 26; rc.min_qp = 10; rc.max_qp = 51;
    ok = ok && vaMisc(e, VAEncMiscParameterTypeRateControl, &rc, sizeof rc, ids, &n);
    VAEncMiscParameterHRD hrd = {0}; hrd.buffer_size = (uint32_t)((int64_t)e->kbps * mult * 1000 * 2 / e->fps); hrd.initial_buffer_fullness = hrd.buffer_size / 2;
    ok = ok && vaMisc(e, VAEncMiscParameterTypeHRD, &hrd, sizeof hrd, ids, &n); // ~2 quadros: cada quadro com tamanho estável (como antes)
    VAEncMiscParameterFrameRate fr = {0}; fr.framerate = (uint32_t)e->fps;
    ok = ok && vaMisc(e, VAEncMiscParameterTypeFrameRate, &fr, sizeof fr, ids, &n);
  }
  VAEncPictureParameterBufferH264 pp = {0};
  pp.CurrPic.picture_id = e->rec[atual]; pp.CurrPic.frame_idx = (uint32_t)fn; pp.CurrPic.TopFieldOrderCnt = pp.CurrPic.BottomFieldOrderCnt = poc;
  for (int i = 0; i < 16; i++) { pp.ReferenceFrames[i].picture_id = VA_INVALID_SURFACE; pp.ReferenceFrames[i].flags = VA_PICTURE_H264_INVALID; }
  int nr = 0;
  if (!idr) {
    if (e->recT0 >= 0) { VAPictureH264 *r = &pp.ReferenceFrames[nr++]; r->picture_id = e->rec[e->recT0]; r->frame_idx = (uint32_t)e->fnT0; r->flags = VA_PICTURE_H264_SHORT_TERM_REFERENCE; r->TopFieldOrderCnt = r->BottomFieldOrderCnt = e->pocT0; }
    if (e->recT1 >= 0) { VAPictureH264 *r = &pp.ReferenceFrames[nr++]; r->picture_id = e->rec[e->recT1]; r->frame_idx = (uint32_t)e->fnT1; r->flags = VA_PICTURE_H264_SHORT_TERM_REFERENCE; r->TopFieldOrderCnt = r->BottomFieldOrderCnt = e->pocT1; }
  }
  pp.coded_buf = e->saida[s]; pp.frame_num = (uint16_t)fn; pp.pic_init_qp = 26;
  pp.pic_fields.bits.idr_pic_flag = (uint32_t)idr; pp.pic_fields.bits.reference_pic_flag = (uint32_t)ref;
  pp.pic_fields.bits.entropy_coding_mode_flag = 1; pp.pic_fields.bits.deblocking_filter_control_present_flag = 1;
  ok = ok && vaBuf(e, VAEncPictureParameterBufferType, sizeof pp, &pp, ids, &n);

  VAEncSliceParameterBufferH264 sl = {0};
  sl.num_macroblocks = (uint32_t)(e->mbw * e->mbh); sl.macroblock_info = VA_INVALID_ID;
  sl.slice_type = idr ? 2 : 0; sl.idr_pic_id = (uint16_t)e->idrId; sl.pic_order_cnt_lsb = 0;
  for (int i = 0; i < 32; i++) { sl.RefPicList0[i].picture_id = sl.RefPicList1[i].picture_id = VA_INVALID_SURFACE; sl.RefPicList0[i].flags = sl.RefPicList1[i].flags = VA_PICTURE_H264_INVALID; }
  if (!idr) { VAPictureH264 *r = &sl.RefPicList0[0]; r->picture_id = e->rec[base]; r->frame_idx = (uint32_t)fnBase; r->flags = VA_PICTURE_H264_SHORT_TERM_REFERENCE; r->TopFieldOrderCnt = r->BottomFieldOrderCnt = pocBase; }
  // a lista padrão começa pelo mais novo; o T0 (que usa o T0 anterior, não o T1 mais novo) precisa da troca na lista
  int trocar = !idr && cam == 0 && e->recT1 >= 0;
  ok = ok && vaBuf(e, VAEncSliceParameterBufferType, sizeof sl, &sl, ids, &n);

  uint8_t hdr[256]; int bits;
  if (idr) { bits = vaSeqPps(e, hdr, sizeof hdr); ok = ok && vaPacked(e, VAEncPackedHeaderSequence, hdr, bits, ids, &n); }
  VaBits sh = {0};
  vbUe(&sh, 0); vbUe(&sh, idr ? 7 : 5); vbUe(&sh, 0); // first_mb, tipo (I/P, todas iguais), pps
  vbPut(&sh, (uint32_t)fn, 8);
  if (idr) vbUe(&sh, (uint32_t)e->idrId);
  if (!idr) {
    vbPut(&sh, 0, 1); // num_ref_idx_active_override
    vbPut(&sh, trocar ? 1 : 0, 1);
    if (trocar) { vbUe(&sh, 0); vbUe(&sh, (uint32_t)(((fn - fnBase + 256) & 255) - 1)); vbUe(&sh, 3); }
  }
  if (ref) { if (idr) { vbPut(&sh, 0, 1); vbPut(&sh, 0, 1); } else vbPut(&sh, 0, 1); } // dec_ref_pic_marking: janela deslizante (2 bases)
  if (!idr) vbUe(&sh, 0); // cabac_init_idc
  vbSe(&sh, 0);           // slice_qp_delta
  vbUe(&sh, 0); vbSe(&sh, 0); vbSe(&sh, 0); // deblocking
  bits = vaNal(hdr, sizeof hdr, ref ? (idr ? 3 : 2) : 0, idr ? 5 : 1, &sh, 0);
  ok = ok && vaPacked(e, VAEncPackedHeaderSlice, hdr, bits, ids, &n);

  if (ok) ok = vaOk(vaBeginPicture(e->d, e->ctx, src), "begin") && vaOk(vaRenderPicture(e->d, e->ctx, ids, n), "render") && vaOk(vaEndPicture(e->d, e->ctx), "end");
  for (int i = 0; i < n; i++) vaDestroyBuffer(e->d, ids[i]);
  if (!ok) return -1;

  // o anterior: pronto?
  if (e->pend >= 0) {
    VACodedBufferSegment *seg = NULL;
    if (!vaOk(vaMapBuffer(e->d, e->saida[e->pend], (void **)&seg), "map")) return -1;
    int t = 0;
    for (; seg; seg = seg->next) { if (t + (int)seg->size > e->bufCap) break; memcpy(e->buf + t, seg->buf, seg->size); t += (int)seg->size; }
    vaUnmapBuffer(e->d, e->saida[e->pend]);
    *dados = e->buf; *tam = t; *camada = e->pendCamada; *chave = e->pendChave; *horaPronto = e->pendHora;
  }
  e->pend = s; e->pendCamada = cam; e->pendChave = idr; e->pendHora = hora;

  // as bases daqui para frente (a janela deslizante do H.264 faz o mesmo do outro lado: fica com as 2 mais novas)
  if (idr) e->idrId = (e->idrId + 1) & 0xffff;
  if (cam == 0) { if (e->recT0 >= 0) e->usoRec[e->recT0] = 0; if (!idr && e->recT1 >= 0) { /* o T1 antigo continua até o próximo T1 */ }
                  e->recT0 = atual; e->fnT0 = fn; e->pocT0 = poc; e->usoRec[atual] = 1; }
  else if (cam == 1) { if (e->recT1 >= 0) e->usoRec[e->recT1] = 0; e->recT1 = atual; e->fnT1 = fn; e->pocT1 = poc; e->usoRec[atual] = 2; }
  // (T2: a imagem reconstruída não fica com ninguém; a placa só escreve nela enquanto codifica, e o próximo quadro sai depois deste)
  if (ref) e->frameNum++;
  e->k++;
  return 0;
}
