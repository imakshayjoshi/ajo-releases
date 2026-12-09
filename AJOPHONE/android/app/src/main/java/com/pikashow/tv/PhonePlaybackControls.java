package com.pikashow.tv;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.media.AudioManager;
import android.os.Build;
import android.provider.Settings;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

/**
 * Phone WebView only. Install on the UI thread; never install in a TV variant.
 * addJavascriptInterface is frame-wide: expose this only to trusted app content.
 */
public final class PhonePlaybackControls {
    private final Activity activity;
    private final String accessToken = java.util.UUID.randomUUID().toString();

    // The raw Java interface is frame-wide. Only the trusted top document gets
    // a closure containing this per-activity token, never remote embed frames.
    public void install(WebView webView) {
        webView.addJavascriptInterface(this, "_AjoPhonePlayback");
    }

    public void injectTrustedBridge(WebView webView) {
        String script = "(()=>{if(window.top!==window||location.origin!=='https://localhost')return;"
            + "const native=window._AjoPhonePlayback,token=" + org.json.JSONObject.quote(accessToken) + ";"
            + "window.AndroidPlaybackControls=Object.freeze({"
            + "getVolume:()=>native.getVolume(token),setVolume:v=>native.setVolume(token,v),"
            + "getBrightness:()=>native.getBrightness(token),setBrightness:v=>native.setBrightness(token,v),"
            + "restoreBrightness:()=>native.restoreBrightness(token)});})()";
        webView.evaluateJavascript(script, null);
    }

    private boolean authorized(String token) { return accessToken.equals(token); }
    private final AudioManager audio;
    private final boolean phone;
    // JS interfaces run on a WebView background thread; getters never wait on UI.
    private volatile float windowBrightness;
    // Original brightness and ownership are used only on the UI thread.
    private float originalBrightness;
    private boolean brightnessOverridden;

    // Keep the legacy TV feature guard too, so old/non-Leanback TVs cannot change volume.
    @SuppressWarnings("deprecation")
    public PhonePlaybackControls(Activity activity) {
        this.activity = activity;
        audio = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
        UiModeManager modes = (UiModeManager) activity.getSystemService(Context.UI_MODE_SERVICE);
        PackageManager packages = activity.getPackageManager();
        phone = (modes == null || modes.getCurrentModeType() != Configuration.UI_MODE_TYPE_TELEVISION)
                && !packages.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
                && !packages.hasSystemFeature(PackageManager.FEATURE_TELEVISION);
        windowBrightness = activity.getWindow().getAttributes().screenBrightness;
    }

    private static double clamp(double value, double min, double max) {
        return Math.max(min, Math.min(max, value));
    }

    private int minVolume() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? audio.getStreamMinVolume(AudioManager.STREAM_MUSIC) : 0;
    }

    /** Normalized current media volume; -1 means unavailable (use web fallback). */
    @JavascriptInterface
    public double getVolume(String token) {
        if (!authorized(token) || !phone || audio == null) return -1;
        try {
            if (audio.isVolumeFixed()) return -1;
            int min = minVolume();
            int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            if (max <= min) return -1;
            if (audio.isStreamMute(AudioManager.STREAM_MUSIC)) return 0;
            return clamp((audio.getStreamVolume(AudioManager.STREAM_MUSIC) - min)
                    / (double) (max - min), 0, 1);
        } catch (RuntimeException ignored) { return -1; }
    }

    @JavascriptInterface
    public void setVolume(String token, double value) {
        if (!authorized(token) || !phone || audio == null || !Double.isFinite(value)) return;
        final double level = clamp(value, 0, 1);
        activity.runOnUiThread(() -> {
            if (activity.isDestroyed()) return;
            try {
                if (audio.isVolumeFixed()) return;
                int min = minVolume();
                int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                if (max <= min) return;
                int index = (int) Math.round(min + level * (max - min));
                audio.setStreamVolume(AudioManager.STREAM_MUSIC,
                        Math.max(min, Math.min(max, index)), 0);
            } catch (RuntimeException ignored) { /* Device policy/DND may refuse. */ }
        });
    }

    /** Effective starting level without modifying global Settings.System values. */
    @JavascriptInterface
    public double getBrightness(String token) {
        if (!authorized(token) || !phone) return -1;
        float current = windowBrightness;
        if (current >= 0) return clamp(current, 0.05, 1);
        try {
            return clamp(Settings.System.getInt(activity.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS, 128) / 255.0, 0.05, 1);
        } catch (RuntimeException ignored) { return 0.5; }
    }

    @JavascriptInterface
    public void setBrightness(String token, double value) {
        if (!authorized(token) || !phone || !Double.isFinite(value)) return;
        final float level = (float) clamp(value, 0.05, 1);
        activity.runOnUiThread(() -> {
            if (activity.isDestroyed()) return;
            Window window = activity.getWindow();
            WindowManager.LayoutParams params = window.getAttributes();
            if (!brightnessOverridden) {
                // Preserve -1 too: restoring it restores Android's automatic policy.
                originalBrightness = params.screenBrightness;
                brightnessOverridden = true;
            }
            params.screenBrightness = level;
            window.setAttributes(params);
            windowBrightness = level;
        });
    }

    @JavascriptInterface
    public void restoreBrightness(String token) {
        if (!authorized(token) || !phone) return;
        activity.runOnUiThread(() -> {
            if (!brightnessOverridden) return;
            if (!activity.isDestroyed()) {
                Window window = activity.getWindow();
                WindowManager.LayoutParams params = window.getAttributes();
                params.screenBrightness = originalBrightness;
                window.setAttributes(params);
            }
            windowBrightness = originalBrightness;
            brightnessOverridden = false;
        });
    }
}
