package com.ryanvicttor.aerostream;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

// (1.0.11) alguém está ligando com o Aero fechado ou no fundo: o celular acende, mostra a tela de chamada do Aero (mesmo bloqueado) e toca
// o toque escolhido no app, vibrando de tempos em tempos, até atender, recusar, quem ligou desistir ou passar 45 s.
public class AeroToqueServico extends Service {
    static final String CANAL = "aero-chamadas";
    static final int ID = 7064;
    static final long DURA = 45000;
    static volatile String cidAtual = "";
    static volatile AeroToqueServico atual;
    static volatile JSONObject dados;
    private final Handler h = new Handler(Looper.getMainLooper());
    private MediaPlayer mp;
    private Vibrator vib;

    // chamado pelo push (AeroPushJob): começa a tocar. Se o Android não deixar abrir o serviço agora, mostra só o aviso
    static void tocar(Context ctx, JSONObject x) {
        Context c = ctx.getApplicationContext();
        // (1.0.13) já está tocando esta chamada (o app avisou primeiro e o push do Google chegou depois): não recomeça
        String cid = x.optString("cid", "");
        if (!cid.isEmpty() && cid.equals(cidAtual) && atual != null) return;
        dados = x;
        Intent i = new Intent(c, AeroToqueServico.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
        } catch (Exception e) {
            try { NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE); if (nm != null) nm.notify(ID, aviso(c, x)); } catch (Exception e2) { /* sem aviso */ }
        }
    }

    // para de tocar (o app abriu, atendeu, recusou, ou a chamada acabou). cid vazio = qualquer uma
    static void parar(Context ctx, String cid) {
        if (cid != null && !cid.isEmpty() && !cid.equals(cidAtual)) return;
        AeroToqueServico s = atual;
        if (s != null) s.encerrar();
        else { try { NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE); if (nm != null) nm.cancel(ID); } catch (Exception e) { /* ok */ } }
        AeroToque.fechar();
        cidAtual = "";
    }

    static void criarCanal(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CANAL) != null) return;
        boolean en = !Locale.getDefault().getLanguage().equals("pt");
        NotificationChannel c = new NotificationChannel(CANAL, en ? "Calls" : "Chamadas", NotificationManager.IMPORTANCE_HIGH);
        c.setDescription(en ? "Incoming Aero Talk calls" : "Chamadas recebidas no Aero Talk");
        c.setSound(null, null); // o toque e a vibração saem daqui (o toque escolhido no app), não do canal
        c.enableVibration(false);
        c.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        c.setBypassDnd(false);
        nm.createNotificationChannel(c);
    }

    static String nomeDe(JSONObject x) { String g = x.optString("g", ""), de = x.optString("de", "Aero"); return g.isEmpty() ? de : g; }
    static String textoDe(JSONObject x) {
        boolean en = !Locale.getDefault().getLanguage().equals("pt"), video = "v".equals(x.optString("ch", ""));
        String g = x.optString("g", ""), de = x.optString("de", "");
        String tipo = video ? (en ? "Video call" : "Chamada de vídeo") : (en ? "Voice call" : "Chamada de voz");
        return g.isEmpty() ? tipo + " · Aero Talk" : de + " · " + tipo;
    }

    static Notification aviso(Context c, JSONObject x) {
        criarCanal(c);
        boolean en = !Locale.getDefault().getLanguage().equals("pt");
        String cid = x.optString("cid", "");
        Intent tela = new Intent(c, AeroToque.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        PendingIntent piTela = PendingIntent.getActivity(c, 1, tela, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent piAtender = PendingIntent.getActivity(c, 2, atenderIntent(c, cid), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent rec = new Intent(c, AeroToqueServico.class).putExtra("acao", "recusar").putExtra("cid", cid);
        PendingIntent piRecusar = PendingIntent.getService(c, 3, rec, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder n = new NotificationCompat.Builder(c, CANAL)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(nomeDe(x))
            .setContentText(textoDe(x))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(true)
            .setSilent(true)
            .setTimeoutAfter(DURA)
            .setContentIntent(piTela)
            .setFullScreenIntent(piTela, true)
            .addAction(0, en ? "Decline" : "Recusar", piRecusar)
            .addAction(0, en ? "Answer" : "Atender", piAtender);
        return n.build();
    }

    static Intent atenderIntent(Context c, String cid) {
        return new Intent(c, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra("aeroCid", cid).putExtra("aeroAtender", true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String acao = intent != null ? intent.getStringExtra("acao") : null;
        if ("recusar".equals(acao)) { recusar(this, intent.getStringExtra("cid")); encerrar(); return START_NOT_STICKY; }
        JSONObject x = dados;
        if (x == null) { stopSelf(); return START_NOT_STICKY; }
        atual = this;
        cidAtual = x.optString("cid", "");
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, aviso(this, x), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(ID, aviso(this, x));
        } catch (Exception e) {
            // (1.0.12) o Android não deixou ficar em primeiro plano: fica só o aviso de chamada (com Atender/Recusar). Seguir rodando sem
            // primeiro plano fazia o sistema derrubar o app segundos depois, e o aviso sumia junto
            try { NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE); if (nm != null) nm.notify(ID, aviso(this, x)); } catch (Exception e2) { /* ok */ }
            atual = null; stopSelf(); return START_NOT_STICKY;
        }
        h.removeCallbacksAndMessages(null);
        tocarSom();
        h.postDelayed(this::encerrar, DURA);
        return START_NOT_STICKY;
    }

    // o toque escolhido no app (guardado pelo app num arquivo); sem ele, o toque do celular. Segue o modo do celular: silencioso não toca
    // nem vibra, só vibrar só vibra
    private void tocarSom() {
        pararSom();
        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        int modo = am != null ? am.getRingerMode() : AudioManager.RINGER_MODE_NORMAL;
        AudioAttributes aa = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        if (modo == AudioManager.RINGER_MODE_NORMAL) {
            try {
                File f = AeroNotif.arquivoToque(this);
                Uri u = f != null && f.length() > 44 ? Uri.fromFile(f) : RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                mp = new MediaPlayer();
                mp.setAudioAttributes(aa);
                mp.setDataSource(this, u);
                mp.setLooping(true);
                mp.setOnPreparedListener(MediaPlayer::start);
                mp.prepareAsync();
            } catch (Exception e) { pararSom(); }
        }
        if (modo != AudioManager.RINGER_MODE_SILENT) {
            try {
                vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                long[] p = { 0, 700, 350, 700, 1600 }; // duas vibradas e uma pausa, de novo e de novo
                if (vib != null) { if (Build.VERSION.SDK_INT >= 26) vib.vibrate(VibrationEffect.createWaveform(p, 0), aa); else vib.vibrate(p, 0, aa); }
            } catch (Exception e) { /* sem vibração */ }
        }
    }

    private void pararSom() {
        if (mp != null) { try { mp.stop(); } catch (Exception e) { /* ok */ } try { mp.release(); } catch (Exception e) { /* ok */ } mp = null; }
        if (vib != null) { try { vib.cancel(); } catch (Exception e) { /* ok */ } vib = null; }
    }

    void encerrar() {
        h.removeCallbacksAndMessages(null);
        pararSom();
        if (atual == this) atual = null;
        try { if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true); } catch (Exception e) { /* ok */ }
        try { NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE); if (nm != null) nm.cancel(ID); } catch (Exception e) { /* ok */ }
        AeroToque.fechar();
        stopSelf();
    }

    // "Recusar" sem abrir o app: o servidor avisa quem ligou com o token de push deste aparelho (ele só serve para isso e para as novidades)
    static void recusar(Context ctx, String cid) {
        final Context c = ctx.getApplicationContext();
        if (cid == null || cid.isEmpty()) return;
        new Thread(() -> {
            try {
                SharedPreferences sp = c.getSharedPreferences(AeroPushJob.PREFS, Context.MODE_PRIVATE);
                String t = sp.getString("t", ""), api = sp.getString("api", "");
                if (t.isEmpty() || !api.startsWith("https://")) return;
                HttpURLConnection con = (HttpURLConnection) new URL(api + "/api/push/recusar").openConnection();
                con.setConnectTimeout(8000);
                con.setReadTimeout(8000);
                con.setRequestMethod("POST");
                con.setDoOutput(true);
                con.setRequestProperty("Content-Type", "application/json");
                JSONObject corpo = new JSONObject();
                corpo.put("t", t);
                corpo.put("cid", cid);
                try (OutputStream o = con.getOutputStream()) { o.write(corpo.toString().getBytes(StandardCharsets.UTF_8)); }
                con.getResponseCode();
                con.disconnect();
            } catch (Exception e) { /* quem ligou vê "Ninguém atendeu" */ }
        }).start();
    }

    @Override
    public void onDestroy() { pararSom(); h.removeCallbacksAndMessages(null); if (atual == this) atual = null; super.onDestroy(); }

    @Override
    public IBinder onBind(Intent i) { return null; }
}
