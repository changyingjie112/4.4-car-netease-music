package com.ncmcs11;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import android.webkit.WebView;

/**
 * WebView subclass that prevents Android from freezing timers, audio, and
 * JavaScript execution when the Activity goes to the background.
 * <p>
 * On stock Android 4.4 car head-units, switching to the built-in navigation
 * app causes the system to call {@code onWindowVisibilityChanged(View.GONE)}
 * on the WebView. The default implementation pauses all JS timers and media
 * playback — which means a song finishing while the user is looking at the
 * map will never trigger the {@code ended} event and auto-advance stops.
 * <p>
 * By always forwarding {@code View.VISIBLE}, the WebView keeps running its
 * event loop, and the {@code <audio>} element + PromisePolyfill {@code setTimeout}
 * chains continue working normally.
 */
public class AlwaysActiveWebView extends WebView {
  public AlwaysActiveWebView(Context context) { super(context); }
  public AlwaysActiveWebView(Context context, AttributeSet attrs) { super(context, attrs); }
  public AlwaysActiveWebView(Context context, AttributeSet attrs, int defStyleAttr) { super(context, attrs, defStyleAttr); }

  @Override
  protected void onWindowVisibilityChanged(int visibility) {
    // Always report VISIBLE so the WebView never suspends timers / audio.
    super.onWindowVisibilityChanged(View.VISIBLE);
  }
}
