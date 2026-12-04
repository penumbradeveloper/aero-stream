package com.ryanvicttor.aerostream;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.animation.LinearInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Locale;
import org.json.JSONObject;

// (1.0.11) a tela de chamada do Aero com o app fechado: acende o celular e aparece por cima da tela bloqueada. Céu de vidro com bolhas
// subindo, a foto de quem liga dentro de uma bolha com ondas, e os dois botões de vidro (Recusar / Atender). Desenhada à mão, sem layout
// pesado: abre na hora até num celular simples.
public class AeroToque extends Activity {
    static volatile AeroToque atual;
    private ValueAnimator anim;
    private Fundo fundo;
    private Foto foto;

    static void fechar() { AeroToque a = atual; if (a != null) a.runOnUiThread(a::finish); }

    private float dp(float v) { return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()); }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        JSONObject x = AeroToqueServico.dados;
        if (x == null || AeroToqueServico.cidAtual.isEmpty()) { finish(); return; }
        atual = this;
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true); }
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.parseColor("#06283f"));
        w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        boolean en = !Locale.getDefault().getLanguage().equals("pt");
        final String cid = x.optString("cid", "");

        FrameLayout raiz = new FrameLayout(this);
        fundo = new Fundo(this);
        raiz.addView(fundo, new FrameLayout.LayoutParams(-1, -1));

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.setPadding((int) dp(24), (int) dp(72), (int) dp(24), (int) dp(56));
        raiz.addView(col, new FrameLayout.LayoutParams(-1, -1));

        TextView marca = texto("Aero Talk", 13, 0xCCFFFFFF, false);
        marca.setLetterSpacing(0.18f);
        col.addView(marca);

        foto = new Foto(this);
        LinearLayout.LayoutParams lf = new LinearLayout.LayoutParams((int) dp(230), (int) dp(230));
        lf.topMargin = (int) dp(36);
        col.addView(foto, lf);

        TextView nome = texto(AeroToqueServico.nomeDe(x), 30, Color.WHITE, true);
        nome.setMaxLines(2);
        nome.setShadowLayer(dp(8), 0, dp(1), 0x66001a33);
        LinearLayout.LayoutParams ln = new LinearLayout.LayoutParams(-1, -2);
        ln.topMargin = (int) dp(18);
        col.addView(nome, ln);
        TextView sub = texto(AeroToqueServico.textoDe(x) + "…", 15, 0xDDE6F6FF, false);
        LinearLayout.LayoutParams ls = new LinearLayout.LayoutParams(-1, -2);
        ls.topMargin = (int) dp(6);
        col.addView(sub, ls);

        View mola = new View(this);
        col.addView(mola, new LinearLayout.LayoutParams(1, 0, 1f));

        LinearLayout botoes = new LinearLayout(this);
        botoes.setOrientation(LinearLayout.HORIZONTAL);
        botoes.setGravity(Gravity.CENTER);
        botoes.addView(botao(false, en ? "Decline" : "Recusar", () -> {
            AeroToqueServico.recusar(this, cid);
            AeroToqueServico.parar(this, "");
            finish();
        }), new LinearLayout.LayoutParams(0, -2, 1f));
        botoes.addView(botao(true, en ? "Answer" : "Atender", () -> {
            AeroToqueServico.parar(this, "");
            if (Build.VERSION.SDK_INT >= 26) {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null) km.requestDismissKeyguard(this, null);
            }
            startActivity(AeroToqueServico.atenderIntent(this, cid));
            finish();
        }), new LinearLayout.LayoutParams(0, -2, 1f));
        col.addView(botoes, new LinearLayout.LayoutParams(-1, -2));
        setContentView(raiz);

        anim = ValueAnimator.ofFloat(0f, 1f);
        anim.setDuration(6000);
        anim.setRepeatCount(ValueAnimator.INFINITE);
        anim.setInterpolator(new LinearInterpolator());
        anim.addUpdateListener((a) -> { float t = (float) a.getAnimatedValue(); fundo.t = t; foto.t = t; fundo.invalidate(); foto.invalidate(); });
        anim.start();
        carregarFoto(x);
    }

    private TextView texto(String s, float sp, int cor, boolean forte) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(cor);
        t.setGravity(Gravity.CENTER);
        t.setTypeface(Typeface.create("sans-serif", forte ? Typeface.BOLD : Typeface.NORMAL));
        return t;
    }

    // botão de vidro redondo: gradiente com brilho em cima, aro claro e o desenho do telefone (deitado e vermelho para recusar)
    private View botao(boolean atender, String rotulo, Runnable acao) {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setGravity(Gravity.CENTER_HORIZONTAL);
        Botao v = new Botao(this, atender);
        v.setContentDescription(rotulo);
        v.setOnClickListener((q) -> acao.run());
        l.addView(v, new LinearLayout.LayoutParams((int) dp(78), (int) dp(78)));
        TextView t = texto(rotulo, 14, Color.WHITE, false);
        LinearLayout.LayoutParams lt = new LinearLayout.LayoutParams(-2, -2);
        lt.topMargin = (int) dp(10);
        l.addView(t, lt);
        return l;
    }

    private void carregarFoto(JSONObject x) {
        final String cod = x.optString("cod", ""), av = x.optString("av", "");
        SharedPreferences sp = getSharedPreferences(AeroPushJob.PREFS, Context.MODE_PRIVATE);
        final String api = sp.getString("api", "");
        final String ini = AeroToqueServico.nomeDe(x);
        foto.inicial = ini.isEmpty() ? "?" : ini.substring(0, 1).toUpperCase(Locale.ROOT);
        if (cod.isEmpty() || av.isEmpty() || av.equals("0") || !api.startsWith("https://") || !x.optString("g", "").isEmpty()) return;
        new Thread(() -> {
            try {
                HttpURLConnection con = (HttpURLConnection) new URL(api + "/api/avatar/" + URLEncoder.encode(cod, "UTF-8") + "?v=" + URLEncoder.encode(av, "UTF-8")).openConnection();
                con.setConnectTimeout(5000);
                con.setReadTimeout(6000);
                Bitmap bm = null;
                if (con.getResponseCode() == 200) { try (InputStream in = con.getInputStream()) { bm = BitmapFactory.decodeStream(in); } }
                con.disconnect();
                final Bitmap f = bm;
                if (f != null) runOnUiThread(() -> { foto.foto = f; foto.invalidate(); });
            } catch (Exception e) { /* fica a inicial */ }
        }).start();
    }

    @Override
    public void onBackPressed() { moveTaskToBack(true); } // voltar só esconde: continua tocando no aviso

    @Override
    protected void onDestroy() { if (anim != null) anim.cancel(); if (atual == this) atual = null; super.onDestroy(); }

    // o céu do Aero: azul profundo que clareia no alto, um brilho de aurora e bolhas de vidro subindo devagar
    static class Fundo extends View {
        float t;
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG), aro = new Paint(Paint.ANTI_ALIAS_FLAG);
        final float[][] bolhas = { { .12f, .9f, 26, 0f }, { .82f, .7f, 40, .3f }, { .3f, .4f, 14, .55f }, { .65f, .2f, 22, .8f }, { .9f, .95f, 12, .15f }, { .45f, .85f, 30, .65f }, { .2f, .15f, 18, .4f } };
        Fundo(Context c) { super(c); aro.setStyle(Paint.Style.STROKE); }
        @Override
        protected void onDraw(Canvas c) {
            int w = getWidth(), h = getHeight();
            float d = getResources().getDisplayMetrics().density;
            p.setShader(new LinearGradient(0, 0, 0, h, new int[] { 0xFF2C8FD6, 0xFF0E5A92, 0xFF06283F }, new float[] { 0f, .45f, 1f }, Shader.TileMode.CLAMP));
            c.drawRect(0, 0, w, h, p);
            p.setShader(new RadialGradient(w * .5f, h * .08f, w * .9f, new int[] { 0x6699E6FF, 0x0099E6FF }, null, Shader.TileMode.CLAMP));
            c.drawRect(0, 0, w, h, p);
            p.setShader(new RadialGradient(w * .2f, h * 1.05f, w * .8f, new int[] { 0x5533D6A0, 0x0033D6A0 }, null, Shader.TileMode.CLAMP));
            c.drawRect(0, 0, w, h, p);
            p.setShader(null);
            for (float[] b : bolhas) {
                float fase = (t + b[3]) % 1f, r = b[2] * d;
                float y = h * (1.1f - fase * 1.25f) + (b[1] - .5f) * 40 * d, x = w * b[0] + (float) Math.sin((fase + b[3]) * 6.283) * 10 * d;
                int alfa = (int) (255 * Math.min(1f, Math.min(fase * 4, (1 - fase) * 3)));
                p.setShader(new RadialGradient(x - r * .3f, y - r * .35f, r * 1.2f, new int[] { Color.argb(alfa * 70 / 255, 255, 255, 255), Color.argb(alfa * 12 / 255, 200, 240, 255) }, null, Shader.TileMode.CLAMP));
                c.drawCircle(x, y, r, p);
                p.setShader(null);
                aro.setStrokeWidth(1.2f * d);
                aro.setColor(Color.argb(alfa * 110 / 255, 255, 255, 255));
                c.drawCircle(x, y, r, aro);
            }
        }
    }

    // a foto de quem liga numa bolha de vidro, com ondas saindo dela enquanto toca
    static class Foto extends View {
        float t;
        Bitmap foto;
        String inicial = "?";
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG), aro = new Paint(Paint.ANTI_ALIAS_FLAG), txt = new Paint(Paint.ANTI_ALIAS_FLAG);
        Foto(Context c) { super(c); aro.setStyle(Paint.Style.STROKE); txt.setColor(Color.WHITE); txt.setTextAlign(Paint.Align.CENTER); txt.setTypeface(Typeface.create("sans-serif", Typeface.BOLD)); }
        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), cx = w / 2, cy = getHeight() / 2f, d = getResources().getDisplayMetrics().density, r = 62 * d;
            for (int i = 0; i < 3; i++) { // ondas
                float f = ((t * 3) + i / 3f) % 1f;
                aro.setStrokeWidth(2 * d);
                aro.setColor(Color.argb((int) (150 * (1 - f)), 190, 240, 255));
                c.drawCircle(cx, cy, r + f * (w / 2 - r - 2 * d), aro);
            }
            p.setShader(null);
            p.setColor(0x33FFFFFF);
            c.drawCircle(cx, cy, r + 7 * d, p);
            if (foto != null) {
                Matrixa.desenhar(c, foto, cx, cy, r, p);
            } else {
                p.setShader(new LinearGradient(0, cy - r, 0, cy + r, 0xFF5BC0F5, 0xFF1C6FB0, Shader.TileMode.CLAMP));
                c.drawCircle(cx, cy, r, p);
                p.setShader(null);
                txt.setTextSize(52 * d);
                c.drawText(inicial, cx, cy + 18 * d, txt);
            }
            p.setShader(new LinearGradient(0, cy - r, 0, cy, 0x88FFFFFF, 0x00FFFFFF, Shader.TileMode.CLAMP)); // brilho de vidro em cima
            c.save();
            Path meia = new Path();
            meia.addOval(cx - r * .82f, cy - r * .95f, cx + r * .82f, cy - r * .05f, Path.Direction.CW);
            c.clipPath(meia);
            c.drawCircle(cx, cy, r, p);
            c.restore();
            p.setShader(null);
            aro.setStrokeWidth(2.5f * d);
            aro.setColor(0xEEFFFFFF);
            c.drawCircle(cx, cy, r, aro);
        }
    }

    static class Matrixa {
        static void desenhar(Canvas c, Bitmap b, float cx, float cy, float r, Paint p) {
            BitmapShader s = new BitmapShader(b, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
            android.graphics.Matrix m = new android.graphics.Matrix();
            float esc = (2 * r) / Math.min(b.getWidth(), b.getHeight());
            m.setScale(esc, esc);
            m.postTranslate(cx - b.getWidth() * esc / 2, cy - b.getHeight() * esc / 2);
            s.setLocalMatrix(m);
            p.setShader(s);
            c.drawCircle(cx, cy, r, p);
            p.setShader(null);
        }
    }

    // botão de vidro: verde (atender) ou vermelho (recusar), com o telefone desenhado
    static class Botao extends View {
        final boolean atender;
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG), aro = new Paint(Paint.ANTI_ALIAS_FLAG);
        Botao(Context c, boolean atender) { super(c); this.atender = atender; aro.setStyle(Paint.Style.STROKE); setClickable(true); setFocusable(true); }
        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), cx = w / 2, cy = getHeight() / 2f, d = getResources().getDisplayMetrics().density, r = w / 2 - 3 * d;
            float aperto = isPressed() ? .94f : 1f;
            r *= aperto;
            int a = atender ? 0xFF5BE08A : 0xFFFF7A7A, b2 = atender ? 0xFF14A04C : 0xFFD0262E;
            p.setShader(new LinearGradient(0, cy - r, 0, cy + r, a, b2, Shader.TileMode.CLAMP));
            c.drawCircle(cx, cy, r, p);
            p.setShader(new LinearGradient(0, cy - r, 0, cy, 0xAAFFFFFF, 0x10FFFFFF, Shader.TileMode.CLAMP));
            c.drawOval(cx - r * .78f, cy - r * .94f, cx + r * .78f, cy - r * .02f, p);
            p.setShader(null);
            aro.setStrokeWidth(1.5f * d);
            aro.setColor(0xCCFFFFFF);
            c.drawCircle(cx, cy, r, aro);
            // o telefone: um fone curvo (deitado no recusar)
            c.save();
            c.rotate(atender ? -20 : 115, cx, cy);
            Path fone = new Path();
            float s = r * .42f;
            fone.moveTo(cx - s, cy - s * .55f);
            fone.cubicTo(cx - s * .6f, cy - s * 1.05f, cx + s * .6f, cy - s * 1.05f, cx + s, cy - s * .55f);
            fone.lineTo(cx + s * .95f, cy - s * .05f);
            fone.lineTo(cx + s * .5f, cy + s * .02f);
            fone.lineTo(cx + s * .48f, cy - s * .35f);
            fone.cubicTo(cx + s * .2f, cy - s * .5f, cx - s * .2f, cy - s * .5f, cx - s * .48f, cy - s * .35f);
            fone.lineTo(cx - s * .5f, cy + s * .02f);
            fone.lineTo(cx - s * .95f, cy - s * .05f);
            fone.close();
            p.setColor(Color.WHITE);
            c.translate(0, s * .25f);
            c.drawPath(fone, p);
            c.restore();
        }
        @Override
        protected void drawableStateChanged() { super.drawableStateChanged(); invalidate(); }
    }
}
