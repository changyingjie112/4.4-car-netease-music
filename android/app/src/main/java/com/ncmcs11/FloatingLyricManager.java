package com.ncmcs11;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * Native system-level floating lyric bar (desktop/navigation overlay).
 * <p>
 * Compatible with Android 4.4 (TYPE_PHONE) through Android 8.0+ (TYPE_APPLICATION_OVERLAY).
 * Supports drag-to-reposition with persisted coordinates and a lock mode (FLAG_NOT_TOUCHABLE)
 * so touches pass through to navigation maps underneath.
 */
public final class FloatingLyricManager {
  private static final String PREF_NAME = "ncmcs11_prefs";
  private static final String KEY_ENABLED = "overlay_lyric_enabled";
  private static final String KEY_LOCKED = "overlay_lyric_locked";
  private static final String KEY_X = "overlay_lyric_x";
  private static final String KEY_Y = "overlay_lyric_y";

  private static final Handler mainHandler = new Handler(Looper.getMainLooper());
  private static WindowManager windowManager;
  private static WindowManager.LayoutParams layoutParams;
  private static LinearLayout rootView;
  private static TextView lyricTextView;
  private static TextView lockBtn;
  private static TextView closeBtn;

  private static volatile boolean visible = false;
  private static volatile boolean locked = false;
  private static volatile String currentText = "车机网易云 · 准备播放";

  private FloatingLyricManager() {}

  public static boolean canDrawOverlays(Context context) {
    if (Build.VERSION.SDK_INT >= 23) {
      return Settings.canDrawOverlays(context);
    }
    return true;
  }

  public static void requestOverlayPermission(Context context) {
    if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(context)) {
      try {
        Intent intent = new Intent(
          Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
          Uri.parse("package:" + context.getPackageName())
        );
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
      } catch (Exception ignored) {}
    }
  }

  public static boolean isEnabled(Context context) {
    if (context == null) return visible;
    return context.getApplicationContext()
      .getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
      .getBoolean(KEY_ENABLED, false);
  }

  public static boolean isLocked(Context context) {
    if (context == null) return locked;
    return context.getApplicationContext()
      .getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
      .getBoolean(KEY_LOCKED, false);
  }

  public static boolean setEnabled(final Context context, final boolean enable) {
    final Context app = context.getApplicationContext();
    if (enable && !canDrawOverlays(app)) {
      mainHandler.post(new Runnable() {
        @Override public void run() {
          Toast.makeText(app, "请先授予悬浮窗权限", Toast.LENGTH_SHORT).show();
          requestOverlayPermission(app);
        }
      });
      return false;
    }
    app.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
      .edit().putBoolean(KEY_ENABLED, enable).apply();
    mainHandler.post(new Runnable() {
      @Override public void run() {
        if (enable) showInternal(app);
        else hideInternal();
      }
    });
    return true;
  }

  public static void setLocked(final Context context, final boolean lock) {
    final Context app = context.getApplicationContext();
    locked = lock;
    app.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
      .edit().putBoolean(KEY_LOCKED, lock).apply();
    mainHandler.post(new Runnable() {
      @Override public void run() {
        applyLockState();
      }
    });
  }

  public static void syncOnStartup(final Context context) {
    final Context app = context.getApplicationContext();
    locked = isLocked(app);
    if (isEnabled(app) && canDrawOverlays(app)) {
      mainHandler.post(new Runnable() {
        @Override public void run() { showInternal(app); }
      });
    }
  }

  public static void updateLyric(final String text) {
    final String safe = (text == null || text.trim().isEmpty()) ? "♪" : text.trim();
    currentText = safe;
    mainHandler.post(new Runnable() {
      @Override public void run() {
        if (lyricTextView != null) {
          lyricTextView.setText(safe);
        }
      }
    });
  }

  public static void hideAll() {
    mainHandler.post(new Runnable() {
      @Override public void run() { hideInternal(); }
    });
  }

  private static void showInternal(final Context app) {
    if (visible && rootView != null) {
      if (lyricTextView != null) lyricTextView.setText(currentText);
      applyLockState();
      return;
    }
    if (!canDrawOverlays(app)) return;

    windowManager = (WindowManager) app.getSystemService(Context.WINDOW_SERVICE);
    if (windowManager == null) return;

    SharedPreferences sp = app.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
    locked = sp.getBoolean(KEY_LOCKED, false);
    int savedX = sp.getInt(KEY_X, 0);
    int savedY = sp.getInt(KEY_Y, dp(app, 18));

    int type = Build.VERSION.SDK_INT >= 26
      ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      : WindowManager.LayoutParams.TYPE_PHONE;

    int flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
      | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN;
    if (locked) {
      flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
    }

    layoutParams = new WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT,
      WindowManager.LayoutParams.WRAP_CONTENT,
      type,
      flags,
      PixelFormat.TRANSLUCENT
    );
    layoutParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
    layoutParams.x = savedX;
    layoutParams.y = savedY;

    rootView = new LinearLayout(app);
    rootView.setOrientation(LinearLayout.HORIZONTAL);
    rootView.setGravity(Gravity.CENTER_VERTICAL);
    rootView.setPadding(dp(app, 18), dp(app, 8), dp(app, 12), dp(app, 8));

    GradientDrawable bg = new GradientDrawable();
    bg.setColor(0xCC12121A);
    bg.setCornerRadius(dp(app, 24));
    bg.setStroke(dp(app, 1), 0x44FFFFFF);
    if (Build.VERSION.SDK_INT >= 16) rootView.setBackground(bg);
    else rootView.setBackgroundDrawable(bg);

    lyricTextView = new TextView(app);
    lyricTextView.setText(currentText);
    lyricTextView.setTextColor(Color.WHITE);
    lyricTextView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
    lyricTextView.setTypeface(Typeface.DEFAULT_BOLD);
    lyricTextView.setSingleLine(true);
    lyricTextView.setEllipsize(TextUtils.TruncateAt.END);
    lyricTextView.setMaxWidth(dp(app, 620));
    lyricTextView.setShadowLayer(4f, 0f, 1f, 0xCC000000);

    lockBtn = makeActionBtn(app, "锁定", 0x33FFFFFF);
    lockBtn.setOnClickListener(new View.OnClickListener() {
      @Override public void onClick(View v) {
        setLocked(app, true);
        Toast.makeText(app, "悬浮歌词已锁定，可在应用设置中解锁", Toast.LENGTH_SHORT).show();
      }
    });

    closeBtn = makeActionBtn(app, "关闭", 0x44EC4141);
    closeBtn.setOnClickListener(new View.OnClickListener() {
      @Override public void onClick(View v) {
        setEnabled(app, false);
      }
    });

    rootView.addView(lyricTextView);
    LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    btnLp.leftMargin = dp(app, 10);
    rootView.addView(lockBtn, btnLp);

    LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    closeLp.leftMargin = dp(app, 6);
    rootView.addView(closeBtn, closeLp);

    rootView.setOnTouchListener(new View.OnTouchListener() {
      private int initX, initY;
      private float downX, downY;

      @Override public boolean onTouch(View v, MotionEvent event) {
        if (locked || layoutParams == null || windowManager == null) return false;
        switch (event.getAction()) {
          case MotionEvent.ACTION_DOWN:
            initX = layoutParams.x;
            initY = layoutParams.y;
            downX = event.getRawX();
            downY = event.getRawY();
            return true;
          case MotionEvent.ACTION_MOVE:
            layoutParams.x = initX + Math.round(event.getRawX() - downX);
            layoutParams.y = initY + Math.round(event.getRawY() - downY);
            try { windowManager.updateViewLayout(rootView, layoutParams); } catch (Exception ignored) {}
            return true;
          case MotionEvent.ACTION_UP:
            app.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).edit()
              .putInt(KEY_X, layoutParams.x)
              .putInt(KEY_Y, layoutParams.y)
              .apply();
            return true;
        }
        return false;
      }
    });

    try {
      windowManager.addView(rootView, layoutParams);
      visible = true;
      applyLockState();
    } catch (Exception e) {
      visible = false;
      rootView = null;
    }
  }

  private static void applyLockState() {
    if (!visible || rootView == null || layoutParams == null || windowManager == null) return;
    if (locked) {
      layoutParams.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
      if (lockBtn != null) lockBtn.setVisibility(View.GONE);
      if (closeBtn != null) closeBtn.setVisibility(View.GONE);
    } else {
      layoutParams.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
      if (lockBtn != null) lockBtn.setVisibility(View.VISIBLE);
      if (closeBtn != null) closeBtn.setVisibility(View.VISIBLE);
    }
    try { windowManager.updateViewLayout(rootView, layoutParams); } catch (Exception ignored) {}
  }

  private static void hideInternal() {
    if (windowManager != null && rootView != null) {
      try { windowManager.removeView(rootView); } catch (Exception ignored) {}
    }
    rootView = null;
    lyricTextView = null;
    lockBtn = null;
    closeBtn = null;
    layoutParams = null;
    visible = false;
  }

  private static TextView makeActionBtn(Context ctx, String label, int bgColor) {
    TextView btn = new TextView(ctx);
    btn.setText(label);
    btn.setTextColor(0xFFEEEEF4);
    btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
    btn.setPadding(dp(ctx, 10), dp(ctx, 4), dp(ctx, 10), dp(ctx, 4));
    GradientDrawable d = new GradientDrawable();
    d.setColor(bgColor);
    d.setCornerRadius(dp(ctx, 12));
    if (Build.VERSION.SDK_INT >= 16) btn.setBackground(d);
    else btn.setBackgroundDrawable(d);
    return btn;
  }

  private static int dp(Context ctx, int value) {
    return Math.round(TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP, value, ctx.getResources().getDisplayMetrics()));
  }
}
