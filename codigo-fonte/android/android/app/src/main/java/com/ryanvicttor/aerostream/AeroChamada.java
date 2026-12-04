package com.ryanvicttor.aerostream;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

// (1.0.7) a chamada continua com o Aero em segundo plano (abriu outro app, apagou a tela), como no Discord e no WhatsApp.
// Sem isto o Android congelava o app e cortava o microfone segundos depois de sair dele, e a pessoa caía da chamada.
// Enquanto houver chamada fica a notificação fixa "Em chamada" (o Android exige); tocar nela volta para o Aero. Criado por Ryan Victtor.
public class AeroChamada extends Service {
    static final String CANAL = "aero-chamada";
    private static final int ID = 7101;
    private PowerManager.WakeLock trava;
    private WifiManager.WifiLock wifi;

    static void ligar(Context ctx, String titulo) {
        Intent i = new Intent(ctx, AeroChamada.class).putExtra("titulo", titulo == null ? "" : titulo);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
        } catch (Exception e) { /* o sistema recusou (sem permissão do microfone): a chamada segue enquanto o app estiver aberto */ }
    }
    static void desligar(Context ctx) {
        try { ctx.stopService(new Intent(ctx, AeroChamada.class)); } catch (Exception e) { /* ok */ }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String titulo = intent != null ? intent.getStringExtra("titulo") : null;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm != null && nm.getNotificationChannel(CANAL) == null) {
            NotificationChannel c = new NotificationChannel(CANAL, "Chamada em andamento", NotificationManager.IMPORTANCE_LOW);
            c.setShowBadge(false); c.setSound(null, null); c.enableVibration(false);
            nm.createNotificationChannel(c);
        }
        Intent abrir = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (abrir != null) abrir.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent pi = abrir == null ? null : PendingIntent.getActivity(this, ID, abrir, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(this, CANAL)
            .setSmallIcon(getApplicationInfo().icon)
            .setContentTitle(titulo == null || titulo.isEmpty() ? "Em chamada" : titulo)
            .setContentText("Toque para voltar à chamada")
            .setOngoing(true).setOnlyAlertOnce(true).setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pi)
            .build();
        try {
            int tipo = Build.VERSION.SDK_INT >= 30 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0;
            ServiceCompat.startForeground(this, ID, n, tipo);
        } catch (Exception e) {
            // Android 14+: sem a permissão do microfone ainda não dá para ficar em primeiro plano como microfone; tenta só como som
            try { ServiceCompat.startForeground(this, ID, n, Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0); }
            catch (Exception e2) { stopSelf(); return START_NOT_STICKY; }
        }
        // o processador e o Wi-Fi não dormem no meio da chamada (a voz não pica com a tela apagada)
        try {
            if (trava == null) { PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE); trava = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aero:chamada"); trava.setReferenceCounted(false); }
            if (!trava.isHeld()) trava.acquire(6 * 3600 * 1000L);
        } catch (Exception e) { /* ok */ }
        try {
            if (wifi == null) { WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE); wifi = wm.createWifiLock(Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF, "aero:chamada"); wifi.setReferenceCounted(false); }
            if (!wifi.isHeld()) wifi.acquire();
        } catch (Exception e) { /* ok */ }
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) { stopSelf(); } // fechou o app pela lista de recentes: a chamada acaba junto

    @Override
    public void onDestroy() {
        try { if (trava != null && trava.isHeld()) trava.release(); } catch (Exception e) { /* ok */ }
        try { if (wifi != null && wifi.isHeld()) wifi.release(); } catch (Exception e) { /* ok */ }
        AeroNotif.proximidade(this, false); // (1.0.12) a chamada acabou: o sensor de proximidade para de apagar a tela
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
