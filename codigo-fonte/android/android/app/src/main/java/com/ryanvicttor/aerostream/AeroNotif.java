package com.ryanvicttor.aerostream;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Shader;
import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.AudioPlaybackConfiguration;
import android.media.audiofx.AcousticEchoCanceler;
import android.os.PowerManager;
import com.getcapacitor.JSArray;
import android.media.MediaScannerConnection;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import android.os.Build;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.drawable.IconCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;

// (0.8.6) notificações de mensagem do Aero no celular, como as do Discord: a foto e o nome de quem mandou e o texto. As mensagens da mesma
// pessoa se empilham numa notificação só (a mais nova embaixo); cada pessoa diferente ganha a dela. Tocar abre a conversa.
@CapacitorPlugin(name = "AeroNotif")
public class AeroNotif extends Plugin {
    private static final String CANAL = AeroPushJob.CANAL;
    private static final String GRUPO = "aero-mensagens";
    private static final int RESUMO = 1;
    private static final Map<String, ArrayList<String[]>> pilhas = new HashMap<>();
    private static final Map<String, Bitmap> fotos = new HashMap<>();
    static volatile boolean naTela = false;
    // (1.0.7) as conversas que o próprio app acabou de avisar (com ele no fundo): o toque do Google que chega logo depois não mostra outra
    static final java.util.concurrent.ConcurrentHashMap<String, Long> avisadas = new java.util.concurrent.ConcurrentHashMap<>();

    @Override
    protected void handleOnResume() {
        super.handleOnResume(); naTela = true;
        AeroToqueServico.parar(getContext(), ""); // (1.0.11) abriu o app: a chamada continua dentro dele
        getContext().getSharedPreferences(AeroPushJob.PREFS, Context.MODE_PRIVATE).edit().putLong("fundo", 0).apply();
        AeroPushAlarme.cancelar(getContext());
        AeroPushJob.avisarFundo(getContext(), false);
        // (1.0.10) voltou da tela "instalar apps desconhecidos": se a pessoa permitiu, a atualização continua sozinha
        PluginCall c = apkEsperando;
        if (c != null) { apkEsperando = null; if (podeInstalar()) baixarApk(c); else { c.setKeepAlive(false); c.reject("cancelado"); try { getBridge().releaseCall(c); } catch (Exception e) { /* ok */ } } }
    }

    // (0.9.2) saiu do app: começa a perguntar ao servidor por mensagem nova (o app no fundo é congelado pelo Android logo depois)
    @Override
    protected void handleOnPause() {
        super.handleOnPause(); naTela = false;
        getContext().getSharedPreferences(AeroPushJob.PREFS, Context.MODE_PRIVATE).edit().putLong("fundo", System.currentTimeMillis()).apply();
        AeroPushAlarme.agendar(getContext());
        AeroPushJob.avisarFundo(getContext(), true);
    }

    // (0.9.1) tela cheia de verdade na tela compartilhada: some a barra de status e a de navegação (voltam puxando da borda), a imagem usa
    // até a área do recorte da câmera e, se a tela de quem compartilha for deitada, o celular gira sozinho
    @PluginMethod
    public void telaCheia(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        final boolean deitar = Boolean.TRUE.equals(call.getBoolean("paisagem", false));
        call.resolve();
        if (getActivity() == null) return;
        getActivity().runOnUiThread(() -> {
            try {
                Window w = getActivity().getWindow();
                WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
                WindowManager.LayoutParams lp = w.getAttributes();
                if (on) {
                    c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    c.hide(WindowInsetsCompat.Type.systemBars());
                    if (Build.VERSION.SDK_INT >= 28) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                    if (deitar) getActivity().setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                } else {
                    c.show(WindowInsetsCompat.Type.systemBars());
                    if (Build.VERSION.SDK_INT >= 28) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
                    getActivity().setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                }
                w.setAttributes(lp);
            } catch (Exception e) { /* fica a tela cheia só dentro do app */ }
        });
    }

    // (1.0.7) a chamada segue com o app em segundo plano (AeroChamada): on=true ao entrar na chamada, on=false ao sair
    @PluginMethod
    public void emChamada(PluginCall call) {
        if (Boolean.TRUE.equals(call.getBoolean("on", false))) AeroChamada.ligar(getContext(), call.getString("titulo", ""));
        else AeroChamada.desligar(getContext());
        call.resolve();
    }

    // (0.9.1) push com o app fechado: guarda o token de push deste aparelho e agenda a checagem em segundo plano (AeroPushJob)
    // (1.0.3) viva-voz na chamada: o WebView põe o som da chamada no alto-falante de ouvir (o do ouvido) e nada trocava. on=true manda
    // para o alto-falante do celular; on=false devolve ao sistema (fone com fio ou Bluetooth, se houver; senão o do ouvido).
    // Responde se há fone conectado, para o botão saber o que mostrar.
    private static int[] volGuardado;
    private static PowerManager.WakeLock prox;
    static void proximidade(Context ctx, boolean ligar) {
        try {
            if (ligar) {
                if (prox == null) { PowerManager pm = (PowerManager) ctx.getApplicationContext().getSystemService(Context.POWER_SERVICE); if (pm == null || !pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return; prox = pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "aero:ouvido"); prox.setReferenceCounted(false); }
                if (!prox.isHeld()) prox.acquire(6 * 3600 * 1000L);
            } else if (prox != null && prox.isHeld()) prox.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY);
        } catch (Exception e) { /* sem sensor */ }
    }

    // (1.0.20) o tipo de cada saída de som, como o app conhece
    private static String tipoSaida(int t) {
        if (t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return "falante";
        if (t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) return "ouvido";
        if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || (Build.VERSION.SDK_INT >= 26 && t == AudioDeviceInfo.TYPE_USB_HEADSET)) return "fio";
        if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER))) return "bt";
        return null;
    }
    // (1.0.20) plugou ou tirou um fone (ou o Bluetooth conectou): avisa o app na hora, para ele escolher a saída de novo
    private android.media.AudioDeviceCallback vigiaSaidas = null;
    private void vigiarSaidas(AudioManager am) {
        if (vigiaSaidas != null) return;
        vigiaSaidas = new android.media.AudioDeviceCallback() {
            @Override public void onAudioDevicesAdded(AudioDeviceInfo[] d) { notifyListeners("somSaidas", new JSObject()); }
            @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] d) { notifyListeners("somSaidas", new JSObject()); }
        };
        try { am.registerAudioDeviceCallback(vigiaSaidas, new android.os.Handler(android.os.Looper.getMainLooper())); } catch (Exception e) { vigiaSaidas = null; }
    }
    private void pararVigiaSaidas(AudioManager am) {
        if (vigiaSaidas == null) return;
        try { am.unregisterAudioDeviceCallback(vigiaSaidas); } catch (Exception e) { /* ok */ }
        vigiaSaidas = null;
    }

    @PluginMethod
    public void vivaVoz(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false)), fim = Boolean.TRUE.equals(call.getBoolean("fim", false));
        AudioManager am = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        JSObject r = new JSObject();
        if (am == null) { r.put("ok", false); call.resolve(r); return; }
        boolean fone = false;
        try {
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                int t = d.getType();
                if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                    || t == AudioDeviceInfo.TYPE_USB_HEADSET || (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET)) fone = true;
            }
        } catch (Exception e) { /* ok */ }
        final boolean alto = Boolean.TRUE.equals(call.getBoolean("alto", false));
        // (1.0.20) POR ONDE SAI O SOM: "auto" (Bluetooth > fone com fio > alto-falante), "autoOuvido" (Bluetooth > fone com fio > ouvido),
        // ou o que a pessoa escolheu na janelinha: "falante", "ouvido", "fio", "bt". Antes o viva-voz (ligado por padrão) escolhia o alto-falante
        // À FORÇA no Android 12+, e o fone com fio (ou Bluetooth) plugado era ignorado
        String saida = call.getString("saida", null);
        if (saida == null) saida = on ? "auto" : "autoOuvido"; // app antigo
        String[] ordem;
        switch (saida) {
            case "falante": ordem = new String[] { "falante" }; break;
            case "ouvido": ordem = new String[] { "ouvido" }; break;
            case "fio": ordem = new String[] { "fio", "bt", "falante" }; break;
            case "bt": ordem = new String[] { "bt", "fio", "falante" }; break;
            case "autoOuvido": ordem = new String[] { "bt", "fio", "ouvido" }; break;
            default: ordem = new String[] { "bt", "fio", "falante" };
        }
        boolean ok = true; String rota = null;
        JSArray saidas = new JSArray();
        try {
            if (!fim) {
                if (am.getMode() != AudioManager.MODE_IN_COMMUNICATION) am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                vigiarSaidas(am);
            }
            if (Build.VERSION.SDK_INT >= 31) {
                java.util.List<AudioDeviceInfo> disp = am.getAvailableCommunicationDevices();
                java.util.Set<String> vistos = new java.util.HashSet<>();
                for (AudioDeviceInfo d : disp) { String k = tipoSaida(d.getType()); if (k != null && vistos.add(k)) { JSObject o = new JSObject(); o.put("k", k); o.put("nome", String.valueOf(d.getProductName())); saidas.put(o); } }
                if (fim) am.clearCommunicationDevice();
                else {
                    AudioDeviceInfo alvo = null;
                    for (String k : ordem) { for (AudioDeviceInfo d : disp) if (k.equals(tipoSaida(d.getType()))) { alvo = d; break; } if (alvo != null) break; }
                    if (alvo != null) {
                        rota = tipoSaida(alvo.getType());
                        AudioDeviceInfo atual = am.getCommunicationDevice();
                        ok = (atual != null && atual.getId() == alvo.getId()) || am.setCommunicationDevice(alvo);
                        // (1.0.8) alguns aparelhos recusam o jeito novo para o alto-falante: vai pelo antigo, que continua valendo
                        if (!ok && "falante".equals(rota)) { try { am.setSpeakerphoneOn(true); ok = am.isSpeakerphoneOn(); } catch (Exception e2) { /* ok */ } }
                    } else { am.clearCommunicationDevice(); ok = true; }
                }
            } else {
                boolean temBt = false, temFio = false;
                for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP) temBt = true;
                    if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || (Build.VERSION.SDK_INT >= 26 && t == AudioDeviceInfo.TYPE_USB_HEADSET)) temFio = true;
                }
                for (String k : new String[] { "bt", "fio", "falante", "ouvido" }) {
                    if (("bt".equals(k) && !temBt) || ("fio".equals(k) && !temFio) || ("ouvido".equals(k) && temFio)) continue;
                    JSObject o = new JSObject(); o.put("k", k); o.put("nome", ""); saidas.put(o);
                }
                if (fim) { try { am.stopBluetoothSco(); am.setBluetoothScoOn(false); } catch (Exception e2) { /* ok */ } am.setSpeakerphoneOn(false); }
                else {
                    for (String k : ordem) { if (("bt".equals(k) && !temBt) || ("fio".equals(k) && !temFio)) continue; rota = k; break; }
                    if ("bt".equals(rota)) { am.setSpeakerphoneOn(false); if (!am.isBluetoothScoOn()) { am.startBluetoothSco(); am.setBluetoothScoOn(true); } }
                    else { try { if (am.isBluetoothScoOn()) { am.stopBluetoothSco(); am.setBluetoothScoOn(false); } } catch (Exception e2) { /* ok */ } am.setSpeakerphoneOn("falante".equals(rota)); }
                }
            }
            // (1.0.12) viva-voz o mais alto possível: o volume da chamada e o de mídia (o som das vozes pode sair por qualquer um dos dois)
            if (!fim && alto && "falante".equals(rota)) {
                try { am.setStreamVolume(AudioManager.STREAM_VOICE_CALL, am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL), 0); } catch (Exception e) { /* ok */ }
                try { am.setStreamVolume(AudioManager.STREAM_MUSIC, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC), 0); } catch (Exception e) { /* ok */ }
            }
            if (fim) { if (am.getMode() == AudioManager.MODE_IN_COMMUNICATION) am.setMode(AudioManager.MODE_NORMAL); pararVigiaSaidas(am); } // (1.0.10) o som do celular volta ao normal
        } catch (Exception e) { ok = false; }
        // (1.0.12) modo chamada (som no ouvido): o sensor de proximidade apaga a tela ao encostar no rosto, como numa ligação comum
        proximidade(getContext(), !fim && "ouvido".equals(rota));
        r.put("saidas", saidas); if (rota != null) r.put("rota", rota);
        if (fim && volGuardado != null) { // a chamada acabou: os volumes voltam a ser os de antes
            try { am.setStreamVolume(AudioManager.STREAM_VOICE_CALL, volGuardado[0], 0); } catch (Exception e) { /* ok */ }
            try { am.setStreamVolume(AudioManager.STREAM_MUSIC, volGuardado[1], 0); } catch (Exception e) { /* ok */ }
            volGuardado = null;
        }
        // (1.0.12) por qual tipo de saída as vozes estão tocando: 1 = mídia (não obedece ouvido/alto-falante), 2 = chamada. O app usa isto para
        // abrir de novo a saída das vozes como "chamada" quando a pessoa escolhe ouvir pelo ouvido
        try {
            JSArray usos = new JSArray();
            if (Build.VERSION.SDK_INT >= 26) for (AudioPlaybackConfiguration pc : am.getActivePlaybackConfigurations()) usos.put(pc.getAudioAttributes().getUsage());
            r.put("usos", usos);
            r.put("aec", AcousticEchoCanceler.isAvailable());
        } catch (Exception e) { /* ok */ }
        r.put("ok", ok); r.put("fone", fone);
        // (1.0.10) para o log da chamada: como o som do aparelho está agora (sem nada da conta, só o estado do som)
        try {
            r.put("modo", am.getMode()); r.put("falante", am.isSpeakerphoneOn());
            if (Build.VERSION.SDK_INT >= 31) { AudioDeviceInfo d = am.getCommunicationDevice(); r.put("disp", d == null ? -1 : d.getType()); }
            r.put("volVoz", am.getStreamVolume(AudioManager.STREAM_VOICE_CALL)); r.put("maxVoz", am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL));
            r.put("volMidia", am.getStreamVolume(AudioManager.STREAM_MUSIC)); r.put("maxMidia", am.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
        } catch (Exception e) { /* ok */ }
        call.resolve(r);
    }

    @PluginMethod
    public void guardarPush(PluginCall call) {
        String t = call.getString("t", ""), api = call.getString("api", "");
        if (t == null || !t.matches("[A-Za-z0-9]{40}") || api == null || !api.startsWith("https://")) { call.reject("inválido"); return; }
        getContext().getSharedPreferences(AeroPushJob.PREFS, Context.MODE_PRIVATE).edit().putString("t", t).putString("api", api).apply();
        AeroPushJob.agendar(getContext());
        AeroFcm.registrar(getContext()); // (1.0.3) o aviso na hora pelo push do Google
        if (!naTela) AeroPushAlarme.agendar(getContext());
        call.resolve();
    }

    @PluginMethod
    public void limparPush(PluginCall call) {
        getContext().getSharedPreferences(AeroPushJob.PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        AeroPushJob.cancelar(getContext());
        call.resolve();
    }

    // O player do Spotify fica num iframe: só o embed carrega dentro do app, e fora da lista "allowNavigation" ele não recebe a
    // ponte nativa (plugins). Os demais links do Spotify seguem o caminho normal (abrem fora).
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (url != null && "https".equals(url.getScheme()) && "open.spotify.com".equals(url.getHost())) {
            String p = url.getPath();
            if (p != null && p.startsWith("/embed/")) return false;
        }
        return null;
    }

    @Override
    public void load() {
        criarCanal();
        naTela = true;
        avisarClique(getActivity() != null ? getActivity().getIntent() : null);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        avisarClique(intent);
    }

    private void avisarClique(Intent intent) {
        if (intent == null) return;
        String cid = intent.getStringExtra("aeroCid");
        if (cid == null) return;
        intent.removeExtra("aeroCid");
        JSObject d = new JSObject();
        d.put("cid", cid);
        if (intent.getBooleanExtra("aeroAtender", false)) { d.put("atender", true); intent.removeExtra("aeroAtender"); } // (1.0.11) "Atender" na tela de chamada
        notifyListeners("clique", d, true);
    }

    private void criarCanal() { criarCanal(getContext()); }

    // (0.9.2) o canal antigo nascia sem vibração em alguns celulares: este já vem com vibração, som e luz
    static void criarCanal(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        try { if (nm.getNotificationChannel("aero-mensagens") != null) nm.deleteNotificationChannel("aero-mensagens"); } catch (Exception e) { /* ok */ }
        if (nm.getNotificationChannel(CANAL) != null) return;
        NotificationChannel c = new NotificationChannel(CANAL, "Mensagens", NotificationManager.IMPORTANCE_HIGH);
        c.setDescription("Mensagens do Aero Talk");
        c.enableVibration(true);
        c.setVibrationPattern(new long[] { 0, 250, 120, 250 });
        c.enableLights(true);
        c.setLockscreenVisibility(android.app.Notification.VISIBILITY_PRIVATE);
        nm.createNotificationChannel(c);
    }

    private boolean pode() {
        return Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    // (1.0.11) o toque escolhido no app, para a tela de chamada tocar com o app fechado (o app manda de novo quando a escolha muda)
    static File arquivoToque(Context ctx) {
        File d = new File(ctx.getFilesDir(), "toque");
        File[] l = d.listFiles();
        return l != null && l.length > 0 ? l[0] : null;
    }

    @PluginMethod
    public void guardarToque(PluginCall call) {
        final String b64 = call.getString("b64", "");
        String ext = call.getString("ext", "wav");
        final String e2 = ext != null && ext.matches("^[a-z0-9]{1,5}$") ? ext : "wav";
        new Thread(() -> {
            try {
                File d = new File(getContext().getFilesDir(), "toque");
                if (!d.isDirectory()) d.mkdirs();
                File[] velhos = d.listFiles();
                if (velhos != null) for (File f : velhos) f.delete();
                if (b64 != null && !b64.isEmpty()) {
                    byte[] bs = Base64.decode(b64, Base64.DEFAULT);
                    if (bs.length > 6 * 1048576) { call.reject("grande"); return; }
                    try (FileOutputStream o = new FileOutputStream(new File(d, "toque." + e2))) { o.write(bs); }
                }
                call.resolve();
            } catch (Exception ex) { call.reject("falhou"); }
        }).start();
    }

    // (1.0.11) Android 14+: a tela de chamada por cima da tela bloqueada precisa da permissão "tela cheia" (o atalho abre o lugar certo)
    @PluginMethod
    public void telaChamada(PluginCall call) {
        boolean pode = true;
        if (Build.VERSION.SDK_INT >= 34) { NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE); pode = nm == null || nm.canUseFullScreenIntent(); }
        if (!pode && call.getBoolean("pedir", false) && getActivity() != null) {
            try { getActivity().startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + getContext().getPackageName()))); } catch (Exception e) { /* ok */ }
        }
        JSObject r = new JSObject();
        r.put("pode", pode);
        call.resolve(r);
    }

    @PluginMethod
    public void permitir(PluginCall call) {
        if (!pode() && getActivity() != null && Build.VERSION.SDK_INT >= 33) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 7061);
        } else if (pode() && getActivity() != null && Build.VERSION.SDK_INT >= 23) {
            // (1.0.13) uma vez só (depois das notificações): o Android pergunta se o Aero pode ficar fora da economia de bateria, como os apps
            // de chamada. Com a economia, as ligações chegavam vários segundos atrasadas e o celular não conseguia tocar com o app no fundo
            try {
                PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
                android.content.SharedPreferences sp = getContext().getSharedPreferences("aero-app", Context.MODE_PRIVATE);
                String pkg = getContext().getPackageName();
                if (pm != null && !pm.isIgnoringBatteryOptimizations(pkg) && !sp.getBoolean("bateria", false)) {
                    sp.edit().putBoolean("bateria", true).apply();
                    getActivity().startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + pkg)));
                }
            } catch (Exception e) { /* ok */ }
        }
        JSObject r = new JSObject();
        r.put("ok", pode());
        call.resolve(r);
    }

    // (1.0.13) a ligação chegou pela conexão do app, com ele no fundo: a tela de chamada toca na hora, sem esperar o push do Google
    @PluginMethod
    public void tocarChamada(PluginCall call) {
        try {
            String cid = call.getString("cid", "");
            if (cid == null || cid.isEmpty()) { call.reject("inválido"); return; }
            org.json.JSONObject x = new org.json.JSONObject();
            x.put("cid", cid);
            x.put("de", call.getString("de", "Aero"));
            x.put("cod", call.getString("cod", ""));
            Object av = call.getData().opt("av");
            x.put("av", av == null ? "" : String.valueOf(av));
            x.put("g", call.getString("g", ""));
            x.put("ch", call.getString("ch", "a"));
            AeroToqueServico.tocar(getContext(), x);
        } catch (Exception e) { /* o push do Google toca depois */ }
        call.resolve();
    }

    @PluginMethod
    public void pararChamada(PluginCall call) {
        AeroToqueServico.parar(getContext(), call.getString("cid", ""));
        call.resolve();
    }

    @PluginMethod
    public void mostrar(PluginCall call) {
        final String grupo = call.getString("grupo", "aero");
        final String nome = call.getString("nome", "Aero");
        final String titulo = call.getString("titulo", nome);
        final String texto = call.getString("texto", "");
        final String icone = call.getString("icone", "");
        final String cid = call.getString("cid", "");
        if (cid != null && !cid.isEmpty()) avisadas.put(cid, System.currentTimeMillis()); // (1.0.7) o push do Google não repete este aviso
        call.resolve();
        new Thread(() -> {
            try {
                Bitmap foto = fotoDe(icone);
                synchronized (pilhas) {
                    ArrayList<String[]> l = pilhas.get(grupo);
                    if (l == null) { l = new ArrayList<>(); pilhas.put(grupo, l); }
                    l.add(new String[] { texto, String.valueOf(System.currentTimeMillis()) });
                    while (l.size() > 8) l.remove(0);
                    publicar(grupo, nome, titulo, foto, cid, new ArrayList<>(l));
                }
            } catch (Exception e) { /* sem notificação: o aviso dentro do app já apareceu */ }
        }).start();
    }

    @PluginMethod
    public void limpar(PluginCall call) {
        String grupo = call.getString("grupo", "");
        NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        synchronized (pilhas) {
            if (grupo == null || grupo.isEmpty()) {
                pilhas.clear();
                if (nm != null) nm.cancelAll();
            } else {
                pilhas.remove(grupo);
                if (nm != null) { nm.cancel(grupo.hashCode()); if (pilhas.isEmpty()) nm.cancel(RESUMO); }
            }
        }
        call.resolve();
    }

    private Bitmap fotoDe(String url) {
        if (url == null || !url.startsWith("https://")) return null;
        synchronized (fotos) { if (fotos.containsKey(url)) return fotos.get(url); }
        Bitmap b = null;
        try {
            HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
            con.setConnectTimeout(4000);
            con.setReadTimeout(5000);
            try (InputStream in = con.getInputStream()) { b = BitmapFactory.decodeStream(in); }
            con.disconnect();
            if (b != null) b = redonda(b);
        } catch (Exception e) { b = null; }
        synchronized (fotos) { if (fotos.size() > 40) fotos.clear(); fotos.put(url, b); }
        return b;
    }

    private static Bitmap redonda(Bitmap src) {
        int t = Math.min(256, Math.min(src.getWidth(), src.getHeight()));
        Bitmap q = Bitmap.createScaledBitmap(src, t, t, true);
        Bitmap out = Bitmap.createBitmap(t, t, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(out);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setShader(new BitmapShader(q, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        c.drawCircle(t / 2f, t / 2f, t / 2f, p);
        return out;
    }

    private void publicar(String grupo, String nome, String titulo, Bitmap foto, String cid, ArrayList<String[]> msgs) {
        if (!pode()) return;
        Context ctx = getContext();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        Person.Builder pb = new Person.Builder().setName(nome).setKey(grupo);
        if (foto != null) pb.setIcon(IconCompat.createWithBitmap(foto));
        Person quem = pb.build();
        NotificationCompat.MessagingStyle estilo = new NotificationCompat.MessagingStyle(new Person.Builder().setName("Você").build());
        if (!titulo.equals(nome)) { estilo.setConversationTitle(titulo); estilo.setGroupConversation(true); }
        for (String[] m : msgs) estilo.addMessage(m[0], Long.parseLong(m[1]), quem);
        Intent abrir = new Intent(ctx, MainActivity.class);
        abrir.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        abrir.putExtra("aeroCid", cid);
        int id = grupo.hashCode();
        PendingIntent pi = PendingIntent.getActivity(ctx, id, abrir, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder n = new NotificationCompat.Builder(ctx, CANAL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setContentTitle(titulo)
            .setContentText(msgs.get(msgs.size() - 1)[0])
            .setStyle(estilo)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setGroup(GRUPO)
            .setContentIntent(pi);
        if (foto != null) n.setLargeIcon(foto);
        nm.notify(id, n.build());
        if (pilhas.size() > 1) {
            NotificationCompat.Builder r = new NotificationCompat.Builder(ctx, CANAL)
                .setSmallIcon(android.R.drawable.stat_notify_chat)
                .setContentTitle("Aero")
                .setGroup(GRUPO)
                .setGroupSummary(true)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                .setAutoCancel(true);
            nm.notify(RESUMO, r.build());
        }
    }

    // (1.0.2) baixar foto, vídeo ou anexo no celular: o WebView do Android ignora o "download" dos links, então a interface manda o
    // arquivo para cá. Foto vai para Imagens/Aero, vídeo para Filmes/Aero (aparecem na galeria) e o resto para Downloads/Aero
    @PluginMethod
    public void salvarArquivo(PluginCall call) {
        final String nome0 = call.getString("nome", "arquivo"), mime0 = call.getString("mime", "application/octet-stream"), b64 = call.getString("dados", "");
        final String nome = (nome0 == null || nome0.isEmpty() ? "arquivo" : nome0).replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
        final String mime = mime0 == null || mime0.isEmpty() ? "application/octet-stream" : mime0;
        if (Build.VERSION.SDK_INT < 29 && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            if (getActivity() != null) ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE }, 4242);
            call.reject("permissao"); return;
        }
        new Thread(() -> {
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                boolean foto = mime.startsWith("image/"), video = mime.startsWith("video/");
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentResolver r = getContext().getContentResolver();
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.MediaColumns.DISPLAY_NAME, nome);
                    v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    v.put(MediaStore.MediaColumns.RELATIVE_PATH, (foto ? Environment.DIRECTORY_PICTURES : video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS) + "/Aero");
                    v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    Uri onde = foto ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI : video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                    Uri uri = r.insert(onde, v);
                    if (uri == null) throw new Exception("sem lugar");
                    try (OutputStream o = r.openOutputStream(uri)) { if (o == null) throw new Exception("sem lugar"); o.write(bytes); }
                    v.clear(); v.put(MediaStore.MediaColumns.IS_PENDING, 0); r.update(uri, v, null, null);
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(foto ? Environment.DIRECTORY_PICTURES : video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS), "Aero");
                    if (!dir.exists()) dir.mkdirs();
                    File f = new File(dir, nome); int n = 1; String base = nome.contains(".") ? nome.substring(0, nome.lastIndexOf('.')) : nome, ext = nome.contains(".") ? nome.substring(nome.lastIndexOf('.')) : "";
                    while (f.exists()) f = new File(dir, base + " (" + (n++) + ")" + ext);
                    try (FileOutputStream o = new FileOutputStream(f)) { o.write(bytes); }
                    MediaScannerConnection.scanFile(getContext(), new String[] { f.getAbsolutePath() }, new String[] { mime }, null);
                }
                call.resolve();
            } catch (Exception e) { call.reject(String.valueOf(e.getMessage())); }
        }).start();
    }

    // (1.0.10) atualizar o próprio app do celular: baixa o APK oficial mais novo e abre o instalador do Android por cima (mesma assinatura,
    // os dados ficam). O endereço é fixo aqui dentro: a interface só pede "atualiza", nunca diz de onde baixar
    private static final String APK_URL = "https://github.com/penumbradeveloper/aero-stream/releases/latest/download/AeroStream-Android.apk";
    private static volatile boolean baixandoApk = false;
    private PluginCall apkEsperando = null;

    private boolean podeInstalar() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }

    @PluginMethod
    public void atualizarApk(PluginCall call) {
        if (baixandoApk) { call.reject("baixando"); return; }
        if (!podeInstalar()) {
            // Android 8+: a primeira vez, a pessoa permite o Aero instalar atualizações; ao voltar, continua sozinho (handleOnResume)
            if (apkEsperando != null) apkEsperando.reject("cancelado");
            apkEsperando = call; call.setKeepAlive(true);
            try {
                Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                JSObject r = new JSObject(); r.put("etapa", "permitir"); notifyListeners("apk", r);
            } catch (Exception e) { apkEsperando = null; call.setKeepAlive(false); call.reject("sem-permissao"); }
            return;
        }
        baixarApk(call);
    }

    private void baixarApk(PluginCall call) {
        baixandoApk = true;
        if (call.isKeptAlive()) { call.setKeepAlive(false); try { getBridge().releaseCall(call); } catch (Exception e) { /* ok */ } }
        new Thread(() -> {
            File dir = new File(getContext().getCacheDir(), "apk"), f = new File(dir, "aero.apk");
            try {
                if (!dir.exists()) dir.mkdirs();
                if (f.exists()) f.delete();
                HttpURLConnection con = null; URL u = new URL(APK_URL);
                for (int i = 0; i < 6; i++) { // o GitHub manda para o arquivo em outro endereço (sempre https)
                    con = (HttpURLConnection) u.openConnection(); con.setInstanceFollowRedirects(false); con.setConnectTimeout(20000); con.setReadTimeout(30000);
                    int st = con.getResponseCode();
                    if (st >= 300 && st < 400) { String loc = con.getHeaderField("Location"); con.disconnect(); u = new URL(u, loc); if (!"https".equals(u.getProtocol())) throw new Exception("endereco"); continue; }
                    if (st != 200) throw new Exception("http " + st);
                    break;
                }
                long total = con.getContentLengthLong(), feito = 0; int ultimo = -1;
                try (InputStream in = con.getInputStream(); FileOutputStream o = new FileOutputStream(f)) {
                    byte[] b = new byte[65536]; int n;
                    while ((n = in.read(b)) > 0) {
                        o.write(b, 0, n); feito += n;
                        int p = total > 0 ? (int) (feito * 100 / total) : -1;
                        if (p != ultimo && (p - ultimo >= 2 || p == 100)) { ultimo = p; JSObject r = new JSObject(); r.put("etapa", "baixando"); r.put("p", p); notifyListeners("apk", r); }
                    }
                }
                con.disconnect();
                // confere: é o Aero, e é mais novo que o instalado (o Android ainda confere a assinatura ao instalar)
                PackageManager pm = getContext().getPackageManager();
                android.content.pm.PackageInfo novo = pm.getPackageArchiveInfo(f.getAbsolutePath(), 0), atual = pm.getPackageInfo(getContext().getPackageName(), 0);
                if (novo == null || !getContext().getPackageName().equals(novo.packageName)) throw new Exception("arquivo");
                long vn = Build.VERSION.SDK_INT >= 28 ? novo.getLongVersionCode() : novo.versionCode, va = Build.VERSION.SDK_INT >= 28 ? atual.getLongVersionCode() : atual.versionCode;
                if (vn <= va) { f.delete(); baixandoApk = false; JSObject r = new JSObject(); r.put("igual", true); r.put("versao", novo.versionName); call.resolve(r); return; }
                Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                baixandoApk = false;
                JSObject r = new JSObject(); r.put("instalando", true); r.put("versao", novo.versionName); call.resolve(r);
            } catch (Exception e) { baixandoApk = false; f.delete(); call.reject(String.valueOf(e.getMessage())); }
        }).start();
    }
}
