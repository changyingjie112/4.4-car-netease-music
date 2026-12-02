package com.ncmcs11;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

/**
 * Exposed to the web UI as window.Android. The web app pushes playback state and
 * server-URL changes up here; the native side calls back into the web via
 * window.__bridge.onMediaKey(...) for 方控.
 */
public class Bridge {
  private static final String TAG = "NCMcs11";
  private final MainActivity activity;

  Bridge(MainActivity a) { this.activity = a; }

  @JavascriptInterface
  public void setMedia(String title, String artist, String artUrl) {
    MusicService.updateMedia(activity.getApplicationContext(), title, artist, artUrl);
  }

  @JavascriptInterface
  public void setPlaying(boolean playing) {
    MusicService.updateState(activity.getApplicationContext(), playing);
  }

  @JavascriptInterface
  public String getServer() {
    return activity.currentUrl();
  }

  @JavascriptInterface
  public boolean hasGateKey() {
    return !activity.currentGateKey().isEmpty();
  }

  @JavascriptInterface
  public void resyncGateCookie() {
    activity.runOnUiThread(new Runnable() { @Override public void run() { activity.syncGateCookie(); } });
  }

  @JavascriptInterface
  public void setServer(final String url) {
    activity.runOnUiThread(new Runnable() { @Override public void run() { activity.setServer(url); } });
  }

  @JavascriptInterface
  public void setServerConfig(final String url, final String gateKey) {
    activity.runOnUiThread(new Runnable() {
      @Override public void run() { activity.setServerConfig(url, gateKey); }
    });
  }

  @JavascriptInterface
  public void openServerDialog() {
    activity.runOnUiThread(new Runnable() { @Override public void run() { activity.showServerDialog(false); } });
  }

  @JavascriptInterface
  public void captureScreenshot(String viewName, String zoom) {
    activity.captureScreenshot(viewName, zoom);
  }

  @JavascriptInterface
  public boolean supportsScreenshotFeedback() {
    return BuildConfig.SCREENSHOT_FEEDBACK_ENABLED;
  }

  @JavascriptInterface
  public void backupAuth(String cookie, String uid, String name, String avatar) {
    activity.getSharedPreferences("ncmcs11_auth", Context.MODE_PRIVATE).edit()
      .putString("cookie", cookie == null ? "" : cookie)
      .putString("uid", uid == null ? "" : uid)
      .putString("name", name == null ? "" : name)
      .putString("avatar", avatar == null ? "" : avatar)
      .apply();
  }

  @JavascriptInterface
  public String getBackupAuth() {
    SharedPreferences sp = activity.getSharedPreferences("ncmcs11_auth", Context.MODE_PRIVATE);
    String cookie = sp.getString("cookie", "");
    if (cookie.isEmpty()) return "";
    try {
      return new JSONObject()
        .put("cookie", cookie)
        .put("uid", sp.getString("uid", ""))
        .put("name", sp.getString("name", ""))
        .put("avatar", sp.getString("avatar", ""))
        .toString();
    } catch (Exception e) {
      return "";
    }
  }

  @JavascriptInterface
  public void clearBackupAuth() {
    activity.getSharedPreferences("ncmcs11_auth", Context.MODE_PRIVATE).edit().clear().apply();
  }

  // ---- Audio Cache (Feature 1) ----
  @JavascriptInterface
  public boolean isAudioCacheEnabled() {
    return AudioStreamProxy.isCacheEnabled(activity);
  }

  @JavascriptInterface
  public void setAudioCacheEnabled(boolean enabled) {
    AudioStreamProxy.setCacheEnabled(activity, enabled);
  }

  @JavascriptInterface
  public String getAudioCacheStats() {
    try {
      return new JSONObject()
        .put("bytes", AudioStreamProxy.getCacheSizeBytes())
        .put("count", AudioStreamProxy.getCacheCount())
        .toString();
    } catch (Exception e) {
      return "{\"bytes\":0,\"count\":0}";
    }
  }

  @JavascriptInterface
  public void clearAudioCache() {
    AudioStreamProxy.clearCache();
  }

  // ---- Floating Lyric Overlay (Feature 3) ----
  @JavascriptInterface
  public boolean isOverlayLyricEnabled() {
    return FloatingLyricManager.isEnabled(activity);
  }

  @JavascriptInterface
  public boolean setOverlayLyricEnabled(boolean enabled) {
    return FloatingLyricManager.setEnabled(activity, enabled);
  }

  @JavascriptInterface
  public boolean isOverlayLyricLocked() {
    return FloatingLyricManager.isLocked(activity);
  }

  @JavascriptInterface
  public void setOverlayLyricLocked(boolean locked) {
    FloatingLyricManager.setLocked(activity, locked);
  }

  @JavascriptInterface
  public void setOverlayLyric(String text) {
    FloatingLyricManager.updateLyric(text);
  }

  @JavascriptInterface
  public void log(String msg) { Log.d(TAG, "web: " + msg); }
}
