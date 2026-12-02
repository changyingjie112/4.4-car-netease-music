package com.ncmcs11;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.Charset;
import java.util.Arrays;
import java.util.Comparator;
import java.util.concurrent.ConcurrentHashMap;

import javax.net.ssl.HttpsURLConnection;

/**
 * Local loopback HTTP proxy for audio streams with cache-while-streaming (LRU).
 * <p>
 * Android 4.4's {@code <audio>} element uses Stagefright, which lacks TLS 1.2 SNI,
 * cannot follow HTTP→HTTPS 302 redirects, and omits {@code Referer}. This proxy
 * handles all three on the Java side and optionally caches completed MP3 streams
 * under {@code cacheDir/audio_cache} for instant offline/weak-signal playback.
 */
public final class AudioStreamProxy {
  private static final String TAG = "AudioProxy";
  private static final Charset UTF8 = Charset.forName("UTF-8");
  private static final int MAX_REDIRECTS = 5;
  private static final String UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36";
  private static final long MAX_CACHE_BYTES = 500L * 1024L * 1024L; // 500 MB
  private static final String PREF_NAME = "ncmcs11_prefs";
  private static final String KEY_CACHE_ENABLED = "audio_cache_enabled";

  private static AudioStreamProxy instance;
  private static volatile File cacheDir;
  private static volatile boolean cacheEnabled = true;
  private static final ConcurrentHashMap<String, Object> writeLocks = new ConcurrentHashMap<String, Object>();

  private final ServerSocket serverSocket;
  private final int port;
  private volatile boolean running = true;

  private AudioStreamProxy() throws IOException {
    serverSocket = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
    port = serverSocket.getLocalPort();
    Thread acceptThread = new Thread(new Runnable() {
      @Override public void run() { acceptLoop(); }
    }, "audio-proxy-accept");
    acceptThread.setDaemon(true);
    acceptThread.start();
    Log.i(TAG, "Audio stream proxy started on 127.0.0.1:" + port);
  }

  /** Start the singleton proxy without Context (legacy). */
  public static synchronized void start() {
    start(null);
  }

  /** Start the singleton proxy with Context to enable disk caching. */
  public static synchronized void start(Context context) {
    if (context != null) {
      Context app = context.getApplicationContext();
      cacheDir = new File(app.getCacheDir(), "audio_cache");
      if (!cacheDir.exists()) cacheDir.mkdirs();
      SharedPreferences sp = app.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
      cacheEnabled = sp.getBoolean(KEY_CACHE_ENABLED, true);
      cleanStaleTempFiles();
    }
    if (instance != null) return;
    try { instance = new AudioStreamProxy(); }
    catch (IOException e) { Log.e(TAG, "Failed to start audio proxy", e); }
  }

  /** Stop the singleton proxy. */
  public static synchronized void stop() {
    if (instance == null) return;
    instance.running = false;
    try { instance.serverSocket.close(); } catch (IOException ignored) {}
    instance = null;
  }

  public static void setCacheEnabled(Context context, boolean enabled) {
    cacheEnabled = enabled;
    if (context != null) {
      context.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        .edit().putBoolean(KEY_CACHE_ENABLED, enabled).apply();
    }
  }

  public static boolean isCacheEnabled(Context context) {
    if (context != null) {
      cacheEnabled = context.getApplicationContext()
        .getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        .getBoolean(KEY_CACHE_ENABLED, true);
    }
    return cacheEnabled;
  }

  public static long getCacheSizeBytes() {
    File dir = cacheDir;
    if (dir == null || !dir.exists()) return 0L;
    File[] files = dir.listFiles();
    if (files == null) return 0L;
    long total = 0L;
    for (File f : files) {
      if (f.isFile() && f.getName().endsWith(".mp3")) total += f.length();
    }
    return total;
  }

  public static int getCacheCount() {
    File dir = cacheDir;
    if (dir == null || !dir.exists()) return 0;
    File[] files = dir.listFiles();
    if (files == null) return 0;
    int count = 0;
    for (File f : files) {
      if (f.isFile() && f.getName().endsWith(".mp3")) count++;
    }
    return count;
  }

  public static void clearCache() {
    File dir = cacheDir;
    if (dir == null || !dir.exists()) return;
    File[] files = dir.listFiles();
    if (files == null) return;
    for (File f : files) {
      if (f.isFile()) f.delete();
    }
  }

  private static void cleanStaleTempFiles() {
    File dir = cacheDir;
    if (dir == null || !dir.exists()) return;
    File[] files = dir.listFiles();
    if (files == null) return;
    for (File f : files) {
      if (f.isFile() && f.getName().endsWith(".tmp")) f.delete();
    }
  }

  public static String wrapUrl(String remoteUrl) {
    return wrapUrl(remoteUrl, null);
  }

  /**
   * Wrap a remote audio URL into a local proxy URL with an optional cache key.
   */
  public static String wrapUrl(String remoteUrl, String cacheKey) {
    if (remoteUrl == null || remoteUrl.isEmpty()) return remoteUrl;
    AudioStreamProxy proxy = instance;
    if (proxy == null) return remoteUrl;
    String token = Base64.encodeToString(remoteUrl.getBytes(UTF8), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    String url = "http://127.0.0.1:" + proxy.port + "/stream?u=" + token;
    if (cacheKey != null && !cacheKey.isEmpty()) {
      String safe = sanitizeKey(cacheKey);
      if (!safe.isEmpty()) url += "&k=" + safe;
    }
    return url;
  }

  private static String sanitizeKey(String raw) {
    if (raw == null) return "";
    return raw.replaceAll("[^a-zA-Z0-9._-]", "_");
  }

  private void acceptLoop() {
    while (running) {
      try {
        final Socket client = serverSocket.accept();
        Thread handler = new Thread(new Runnable() {
          @Override public void run() { handleClient(client); }
        }, "audio-proxy-stream");
        handler.setDaemon(true);
        handler.start();
      } catch (IOException e) {
        if (running) Log.w(TAG, "Accept error", e);
      }
    }
  }

  private void handleClient(Socket client) {
    try {
      client.setSoTimeout(30000);
      InputStream in = client.getInputStream();
      String requestLine = readLine(in);
      if (requestLine == null || requestLine.isEmpty()) return;

      String rangeHeader = null;
      String line;
      while ((line = readLine(in)) != null && !line.isEmpty()) {
        if (line.regionMatches(true, 0, "Range:", 0, 6)) {
          rangeHeader = line.substring(6).trim();
        }
      }

      String[] parts = requestLine.split(" ");
      if (parts.length < 2) return;
      String method = parts[0].toUpperCase();
      boolean isHead = "HEAD".equals(method);
      String path = parts[1];

      String token = extractParam(path, "u");
      if (token == null || token.isEmpty()) {
        sendError(client, 400, "Missing u= parameter");
        return;
      }
      String cacheKey = sanitizeKey(extractParam(path, "k"));

      String remoteUrl;
      try {
        remoteUrl = new String(Base64.decode(token, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING), UTF8);
      } catch (Exception e) {
        sendError(client, 400, "Invalid token");
        return;
      }

      // Check local cache hit first
      if (cacheEnabled && !cacheKey.isEmpty() && cacheDir != null) {
        File cached = new File(cacheDir, cacheKey + ".mp3");
        if (cached.exists() && cached.length() > 0) {
          cached.setLastModified(System.currentTimeMillis());
          serveCachedFile(client, cached, rangeHeader, isHead);
          return;
        }
      }

      proxyStream(client, remoteUrl, cacheKey, rangeHeader, isHead);
    } catch (Exception e) {
      Log.w(TAG, "Client handler error", e);
    } finally {
      try { client.close(); } catch (IOException ignored) {}
    }
  }

  private static String extractParam(String path, String name) {
    int q = path.indexOf('?');
    if (q < 0) return null;
    String query = path.substring(q + 1);
    int hash = query.indexOf('#');
    if (hash >= 0) query = query.substring(0, hash);
    String prefix = name + "=";
    for (String pair : query.split("&")) {
      if (pair.startsWith(prefix)) return pair.substring(prefix.length());
    }
    return null;
  }

  private void serveCachedFile(Socket client, File file, String rangeHeader, boolean isHead) throws IOException {
    long totalLen = file.length();
    long start = 0;
    long end = totalLen - 1;
    boolean isRange = false;

    if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
      isRange = true;
      String spec = rangeHeader.substring(6).trim();
      int comma = spec.indexOf(',');
      if (comma >= 0) spec = spec.substring(0, comma).trim();
      int dash = spec.indexOf('-');
      if (dash >= 0) {
        String sStart = spec.substring(0, dash).trim();
        String sEnd = spec.substring(dash + 1).trim();
        try {
          if (!sStart.isEmpty()) {
            start = Long.parseLong(sStart);
            end = sEnd.isEmpty() ? totalLen - 1 : Math.min(Long.parseLong(sEnd), totalLen - 1);
          } else if (!sEnd.isEmpty()) {
            long suffix = Long.parseLong(sEnd);
            start = Math.max(0, totalLen - suffix);
            end = totalLen - 1;
          }
        } catch (NumberFormatException ignored) {}
      }
    }

    if (start < 0 || start >= totalLen || end < start) {
      StringBuilder resp = new StringBuilder();
      resp.append("HTTP/1.1 416 Range Not Satisfiable\r\n");
      resp.append("Content-Range: bytes */").append(totalLen).append("\r\n");
      resp.append("Connection: close\r\n\r\n");
      OutputStream out = client.getOutputStream();
      out.write(resp.toString().getBytes(UTF8));
      out.flush();
      return;
    }

    long contentLen = end - start + 1;
    StringBuilder response = new StringBuilder();
    response.append("HTTP/1.1 ").append(isRange ? "206 Partial Content" : "200 OK").append("\r\n");
    response.append("Content-Type: audio/mpeg\r\n");
    response.append("Content-Length: ").append(contentLen).append("\r\n");
    if (isRange) {
      response.append("Content-Range: bytes ").append(start).append("-").append(end).append("/").append(totalLen).append("\r\n");
    }
    response.append("Accept-Ranges: bytes\r\n");
    response.append("Connection: close\r\n\r\n");

    OutputStream out = client.getOutputStream();
    out.write(response.toString().getBytes(UTF8));
    out.flush();

    if (isHead) return;

    RandomAccessFile raf = null;
    try {
      raf = new RandomAccessFile(file, "r");
      raf.seek(start);
      byte[] buf = new byte[16384];
      long remaining = contentLen;
      while (remaining > 0) {
        int toRead = (int) Math.min(buf.length, remaining);
        int n = raf.read(buf, 0, toRead);
        if (n == -1) break;
        out.write(buf, 0, n);
        remaining -= n;
      }
      out.flush();
    } finally {
      if (raf != null) try { raf.close(); } catch (IOException ignored) {}
    }
  }

  private void proxyStream(Socket client, String urlStr, String cacheKey, String rangeHeader, boolean isHead) throws Exception {
    HttpURLConnection conn = null;
    InputStream upstream = null;
    File tempFile = null;
    FileOutputStream cacheOut = null;
    boolean cacheCompleted = false;
    long expectedLength = -1L;
    long writtenBytes = 0L;
    try {
      int redirects = 0;
      String currentUrl = urlStr;
      while (true) {
        URL url = new URL(currentUrl);
        conn = (HttpURLConnection) url.openConnection();
        if (conn instanceof HttpsURLConnection) {
          ((HttpsURLConnection) conn).setSSLSocketFactory(new Tls12SocketFactory());
        }
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod(isHead ? "HEAD" : "GET");
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        conn.setRequestProperty("User-Agent", UA);
        conn.setRequestProperty("Referer", "https://music.163.com/");
        conn.setRequestProperty("Accept-Encoding", "identity");
        if (rangeHeader != null) {
          conn.setRequestProperty("Range", rangeHeader);
        }

        int status = conn.getResponseCode();
        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
          String location = conn.getHeaderField("Location");
          conn.disconnect();
          conn = null;
          if (location == null || location.isEmpty() || ++redirects > MAX_REDIRECTS) {
            sendError(client, 502, "Too many redirects or missing Location");
            return;
          }
          if (location.startsWith("/")) {
            URL base = new URL(currentUrl);
            location = base.getProtocol() + "://" + base.getHost()
              + (base.getPort() > 0 ? ":" + base.getPort() : "") + location;
          }
          currentUrl = location;
          continue;
        }

        String contentType = conn.getContentType();
        if (contentType == null || contentType.isEmpty()) contentType = "audio/mpeg";
        int contentLength = conn.getContentLength();
        String contentRange = conn.getHeaderField("Content-Range");
        String lenHeader = conn.getHeaderField("Content-Length");
        if (lenHeader != null && !lenHeader.isEmpty()) {
          try { expectedLength = Long.parseLong(lenHeader.trim()); } catch (NumberFormatException ignored) {}
        } else if (contentLength >= 0) {
          expectedLength = contentLength;
        }

        StringBuilder response = new StringBuilder();
        String reason = status == 200 ? "OK" : (status == 206 ? "Partial Content" : "");
        response.append("HTTP/1.1 ").append(status).append(" ").append(reason).append("\r\n");
        response.append("Content-Type: ").append(contentType).append("\r\n");
        if (lenHeader != null && !lenHeader.isEmpty()) {
          response.append("Content-Length: ").append(lenHeader).append("\r\n");
        } else if (contentLength >= 0) {
          response.append("Content-Length: ").append(contentLength).append("\r\n");
        }
        if (contentRange != null) {
          response.append("Content-Range: ").append(contentRange).append("\r\n");
        }
        response.append("Accept-Ranges: bytes\r\n");
        response.append("Connection: close\r\n");
        response.append("\r\n");

        OutputStream out = client.getOutputStream();
        out.write(response.toString().getBytes(UTF8));
        out.flush();

        if (!isHead) {
          boolean fromStart = rangeHeader == null || "bytes=0-".equals(rangeHeader);
          boolean canCache = cacheEnabled && !cacheKey.isEmpty() && cacheDir != null && fromStart
            && (status == 200 || (status == 206 && contentRange != null && contentRange.startsWith("bytes 0-")));
          if (canCache) {
            File target = new File(cacheDir, cacheKey + ".mp3");
            if (!target.exists()) {
              tempFile = new File(cacheDir, cacheKey + "." + Thread.currentThread().getId() + ".tmp");
              try {
                cacheOut = new FileOutputStream(tempFile);
              } catch (IOException ignored) {
                tempFile = null;
                cacheOut = null;
              }
            }
          }

          upstream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
          if (upstream != null) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = upstream.read(buf)) != -1) {
              out.write(buf, 0, n);
              out.flush();
              if (cacheOut != null) {
                try {
                  cacheOut.write(buf, 0, n);
                  writtenBytes += n;
                } catch (IOException ignored) {
                  try { cacheOut.close(); } catch (IOException ignored2) {}
                  cacheOut = null;
                  if (tempFile != null) tempFile.delete();
                  tempFile = null;
                }
              }
            }
            if (cacheOut != null && writtenBytes > 0 && (expectedLength <= 0 || writtenBytes == expectedLength)) {
              cacheCompleted = true;
            }
          }
        }
        return;
      }
    } catch (Exception e) {
      try { sendError(client, 502, e.getMessage()); } catch (Exception ignored) {}
    } finally {
      if (cacheOut != null) {
        try { cacheOut.flush(); cacheOut.close(); } catch (IOException ignored) {}
      }
      if (tempFile != null) {
        if (cacheCompleted && !cacheKey.isEmpty() && cacheDir != null) {
          Object lock = writeLocks.putIfAbsent(cacheKey, new Object());
          if (lock == null) lock = writeLocks.get(cacheKey);
          synchronized (lock) {
            File finalFile = new File(cacheDir, cacheKey + ".mp3");
            if (!finalFile.exists() && tempFile.renameTo(finalFile)) {
              evictOldCacheIfNeeded();
            } else {
              tempFile.delete();
            }
          }
        } else {
          tempFile.delete();
        }
      }
      if (upstream != null) try { upstream.close(); } catch (IOException ignored) {}
      if (conn != null) conn.disconnect();
    }
  }

  private static synchronized void evictOldCacheIfNeeded() {
    File dir = cacheDir;
    if (dir == null || !dir.exists()) return;
    File[] files = dir.listFiles();
    if (files == null) return;
    long total = 0L;
    for (File f : files) {
      if (f.isFile() && f.getName().endsWith(".mp3")) total += f.length();
    }
    if (total <= MAX_CACHE_BYTES) return;
    Arrays.sort(files, new Comparator<File>() {
      @Override public int compare(File a, File b) {
        return Long.compare(a.lastModified(), b.lastModified());
      }
    });
    for (File f : files) {
      if (total <= MAX_CACHE_BYTES) break;
      if (f.isFile() && f.getName().endsWith(".mp3")) {
        long len = f.length();
        if (f.delete()) total -= len;
      }
    }
  }

  private void sendError(Socket client, int status, String message) {
    try {
      String body = "{\"error\":\"" + (message == null ? "proxy error" : message.replace("\"", "'")) + "\"}";
      String response = "HTTP/1.1 " + status + " Error\r\n"
        + "Content-Type: application/json\r\n"
        + "Content-Length: " + body.length() + "\r\n"
        + "Connection: close\r\n\r\n" + body;
      OutputStream out = client.getOutputStream();
      out.write(response.getBytes(UTF8));
      out.flush();
    } catch (IOException ignored) {}
  }

  private static String readLine(InputStream in) throws IOException {
    StringBuilder sb = new StringBuilder(128);
    int c;
    while ((c = in.read()) != -1) {
      if (c == '\n') break;
      if (c != '\r') sb.append((char) c);
    }
    return c == -1 && sb.length() == 0 ? null : sb.toString();
  }
}
