package com.ryanvicttor.aerostream;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.SystemClock;

// (0.9.2) com o Aero no fundo ou fechado, o Android acorda este aviso a cada pouco (mesmo com a tela apagada, no ritmo que o sistema
// deixa) e ele pergunta ao servidor se chegou mensagem. Logo depois de sair do app pergunta mais vezes; depois, com mais calma.
public class AeroPushAlarme extends BroadcastReceiver {
    private static final long RAPIDO = 60 * 1000L, CALMO = 4 * 60 * 1000L, JANELA = 30 * 60 * 1000L;

    private static PendingIntent pi(Context ctx) {
        Intent i = new Intent(ctx, AeroPushAlarme.class);
        return PendingIntent.getBroadcast(ctx, 7063, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void agendar(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(AeroPushJob.PREFS, Context.MODE_PRIVATE);
        if (sp.getString("t", "").isEmpty()) return;
        long fundo = sp.getLong("fundo", 0), agora = System.currentTimeMillis();
        boolean logo = fundo > 0 && agora - fundo < JANELA;
        // (1.0.3) o push do Google avisa na hora. (1.0.7) mesmo assim, na meia hora depois de sair do app fica uma conferência a cada 5 min:
        // se o toque do Google se perder (rede do celular, economia de bateria da marca), a mensagem chega em minutos e não em 15+
        if (sp.getBoolean("fcm", false) && !logo) return;
        long espera = sp.getBoolean("fcm", false) ? 5 * 60 * 1000L : logo ? RAPIDO : CALMO;
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        try { am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + espera, pi(ctx)); } catch (Exception e) { /* fica o agendamento de 15 min */ }
    }

    static void cancelar(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(pi(ctx));
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        final Context ctx = context.getApplicationContext();
        final PendingResult pr = goAsync();
        new Thread(() -> {
            try { AeroPushJob.checar(ctx); } catch (Exception e) { /* tenta na próxima */ }
            if (!AeroNotif.naTela) agendar(ctx);
            pr.finish();
        }).start();
    }
}
