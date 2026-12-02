package com.ncmcs11;

import android.util.Base64;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.Charset;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;

/** Requests only the endpoints used by the bundled UI. No local or remote gateway. */
public final class NativeApi {
  private static final Charset UTF8 = Charset.forName("UTF-8");
  private static final String WEB = "https://music.163.com";
  private static final String API = "https://interface.music.163.com";
  private static final String EAPI = "https://interfacepc.music.163.com";
  private static final String PUBLIC_KEY = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB";
  private static final String BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  private static final String UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36";
  private final MainActivity activity;
  private final ExecutorService workers = Executors.newFixedThreadPool(6);
  private final SecureRandom random = new SecureRandom();
  private final String qrDeviceId = newDeviceId();
  private final LinkedHashMap<String, PlaylistIds> playlistIds = new LinkedHashMap<String, PlaylistIds>(3, 0.75f, true) {
    @Override protected boolean removeEldestEntry(java.util.Map.Entry<String, PlaylistIds> eldest) {
      return size() > 2;
    }
  };

  NativeApi(MainActivity activity) { this.activity = activity; }

  @JavascriptInterface
  public void request(final int id, final String endpoint, final String parameters, final String cookie) {
    workers.execute(new Runnable() {
      @Override public void run() {
        try {
          JSONObject result = dispatch(endpoint, new JSONObject(parameters), cookie == null ? "" : cookie);
          callback(id, true, result.toString());
        } catch (Exception e) {
          callback(id, false, e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        }
      }
    });
  }

  private void callback(int id, boolean success, String payload) {
    // Encode the whole payload as ASCII. Android 4.4 WebView treats raw Unicode
    // line separators in evaluated JavaScript as syntax errors.
    String encoded = Base64.encodeToString(payload.getBytes(UTF8), Base64.NO_WRAP);
    activity.evalJs("window.__nativeApiResult&&window.__nativeApiResult(" + id + "," + success + "," + JSONObject.quote(encoded) + ")");
  }

  private JSONObject dispatch(String endpoint, JSONObject p, String cookie) throws Exception {
    if ("login/qr/key".equals(endpoint)) {
      JSONObject data = new JSONObject().put("type", "3");
      JSONObject raw = post(WEB, "/api/login/qrcode/unikey", data, "qr-eapi", "");
      return new JSONObject().put("code", 200).put("data", raw);
    }
    if ("login/qr/check".equals(endpoint)) {
      JSONObject data = new JSONObject().put("key", p.optString("key")).put("type", "3");
      Response response = send(WEB, "/api/login/qrcode/client/login", data, "qr-eapi", "");
      JSONObject raw = new JSONObject(response.body);
      if (raw.optInt("code") == 803) raw.put("cookie", response.cookies);
      return raw;
    }
    if ("login/status".equals(endpoint)) {
      JSONObject raw = post(WEB, "/api/w/nuser/account/get", new JSONObject(), "weapi", cookie);
      return new JSONObject().put("data", raw);
    }
    if ("user/playlist".equals(endpoint)) {
      JSONObject data = new JSONObject().put("uid", p.optString("uid"))
        .put("offset", p.optInt("offset", 0)).put("limit", p.optInt("limit", 100))
        .put("includeVideo", true);
      return post(WEB, "/api/user/playlist", data, "weapi", cookie);
    }
    if ("playlist/track/all".equals(endpoint)) {
      String playlistId = p.optString("id");
      String cacheKey = playlistId + ":" + cookieValue(cookie, "MUSIC_U").hashCode();
      JSONArray tracks;
      synchronized (playlistIds) {
        PlaylistIds cached = playlistIds.get(cacheKey);
        tracks = cached != null && System.currentTimeMillis() - cached.loadedAt < 5 * 60 * 1000
          ? cached.ids : null;
      }
      if (tracks == null) {
        // n=0 leaves trackIds intact while omitting the duplicate full track objects.
        JSONObject list = post(API, "/api/v6/playlist/detail", new JSONObject()
          .put("id", playlistId).put("n", 0).put("s", 8), "api", cookie);
        tracks = list.getJSONObject("playlist").getJSONArray("trackIds");
        synchronized (playlistIds) { playlistIds.put(cacheKey, new PlaylistIds(tracks)); }
      }
      JSONArray selected = new JSONArray();
      int start = Math.max(0, p.optInt("offset", 0));
      int end = Math.min(tracks.length(), start + Math.min(100, Math.max(1, p.optInt("limit", 50))));
      for (int i = start; i < end; i++) selected.put(new JSONObject().put("id", tracks.getJSONObject(i).getLong("id")));
      JSONObject detail = post(API, "/api/v3/song/detail", new JSONObject().put("c", selected.toString()), "api", cookie);
      detail.put("total", tracks.length());
      return detail;
    }
    if ("song/detail".equals(endpoint)) {
      JSONArray ids = new JSONArray();
      for (String id : p.optString("ids").split(",")) {
        if (!id.trim().isEmpty()) ids.put(new JSONObject().put("id", Long.parseLong(id.trim())));
      }
      return post(WEB, "/api/v3/song/detail", new JSONObject().put("c", ids.toString()), "weapi", cookie);
    }
    if ("song/url/v1".equals(endpoint)) {
      String level = p.optString("level", "exhigh");
      // Android 4.4 Stagefright cannot stream-parse FLAC reliably; force MP3 container.
      // Also downgrade lossless/hires to exhigh — 4.4 lacks codec support for those.
      if ("lossless".equals(level) || "hires".equals(level)) level = "exhigh";
      JSONObject data = new JSONObject().put("ids", "[" + p.optString("id") + "]")
        .put("level", level).put("encodeType", "mp3");
      // The older eapi route avoids the enhanced server's xeapi runtime.
      JSONObject result = post(EAPI, "/api/song/enhance/player/url/v1", data, "eapi", cookie);
      if (result.optInt("code") == 301) return result;
      if (hasPlayableUrl(result)) { wrapProxyUrl(result); return result; }
      // Some songs are still available through the legacy bitrate route.
      JSONObject fallback = post(WEB, "/api/song/enhance/player/url", new JSONObject()
        .put("ids", "[\"" + p.optString("id") + "\"]")
        .put("br", 320000), "weapi", cookie);
      if (fallback.optInt("code") == 301) return fallback;
      if (hasPlayableUrl(fallback)) { wrapProxyUrl(fallback); return fallback; }
      return new JSONObject().put("code", 200)
        .put("data", new JSONArray().put(new JSONObject().put("url", JSONObject.NULL)));
    }
    if ("lyric".equals(endpoint)) return post(API, "/api/song/lyric", new JSONObject()
      .put("id", p.optString("id")).put("tv", -1).put("lv", -1)
      .put("rv", -1).put("kv", -1).put("_nmclfl", 1), "api", cookie);
    if ("personal_fm".equals(endpoint)) return post(WEB, "/api/v1/radio/get", new JSONObject(), "weapi", cookie);
    if ("recommend/songs".equals(endpoint)) return post(WEB,
      "/api/v3/discovery/recommend/songs", new JSONObject(), "weapi", cookie);
    if ("recommend/resource".equals(endpoint)) return post(WEB,
      "/api/v1/discovery/recommend/resource", new JSONObject(), "weapi", cookie);
    if ("toplist/detail".equals(endpoint)) return post(WEB,
      "/api/toplist/detail", new JSONObject(), "weapi", cookie);
    if ("top/playlist".equals(endpoint)) return post(WEB, "/api/playlist/list", new JSONObject()
      .put("cat", "全部").put("order", "hot").put("total", true)
      .put("offset", p.optInt("offset", 0)).put("limit", p.optInt("limit", 12)), "weapi", cookie);
    if ("likelist".equals(endpoint)) return post(API, "/api/song/like/get", new JSONObject()
      .put("uid", p.optString("uid")), "api", cookie);
    if ("like".equals(endpoint)) return post(WEB, "/api/radio/like", new JSONObject()
      .put("alg", "itembased").put("trackId", p.optString("id"))
      .put("like", "true".equals(p.optString("t"))).put("time", "3"), "weapi", cookie);
    if ("search".equals(endpoint)) {
      JSONObject searchResult = post(WEB, "/api/cloudsearch/get/web", new JSONObject()
        .put("s", p.optString("keywords")).put("type", 1)
        .put("offset", p.optInt("offset", 0)).put("limit", p.optInt("limit", 40)), "weapi", cookie);
      // Normalize: cloudsearch returns {result:{songs:[...]}} like the old search API
      return searchResult;
    }
    throw new IllegalArgumentException("Unsupported endpoint: " + endpoint);
  }

  private static boolean hasPlayableUrl(JSONObject result) {
    JSONArray items = result.optJSONArray("data");
    JSONObject first = items == null ? null : items.optJSONObject(0);
    return first != null && !first.isNull("url") && !first.optString("url").isEmpty()
      && first.isNull("freeTrialInfo");
  }

  /** Replace data[0].url with a local proxy address so <audio> can fetch via plain HTTP. */
  private static void wrapProxyUrl(JSONObject result) {
    try {
      JSONArray items = result.optJSONArray("data");
      if (items == null) return;
      JSONObject first = items.optJSONObject(0);
      if (first == null || first.isNull("url")) return;
      String rawUrl = first.optString("url");
      String songId = first.optString("id");
      int br = first.optInt("br", 0);
      String cacheKey = songId.isEmpty() ? "" : (songId + "_" + br);
      if (!rawUrl.isEmpty()) first.put("url", AudioStreamProxy.wrapUrl(rawUrl, cacheKey));
    } catch (Exception ignored) {}
  }

  private static final class PlaylistIds {
    final JSONArray ids;
    final long loadedAt = System.currentTimeMillis();
    PlaylistIds(JSONArray ids) { this.ids = ids; }
  }

  private JSONObject post(String host, String path, JSONObject data, String mode, String cookie) throws Exception {
    return new JSONObject(send(host, path, data, mode, cookie).body);
  }

  private Response send(String host, String path, JSONObject data, String mode, String cookie) throws Exception {
    String urlPath = path;
    JSONObject form;
    if ("weapi".equals(mode)) {
      urlPath = path.replaceFirst("^/api/", "/weapi/");
      data.put("csrf_token", cookieValue(cookie, "__csrf"));
      form = weapi(data);
    } else if ("qr-eapi".equals(mode)) {
      urlPath = path.replaceFirst("^/api/", "/eapi/");
      form = eapi(path, data);
    } else if ("eapi".equals(mode)) {
      urlPath = path.replaceFirst("^/api/", "/eapi/");
      JSONObject header = new JSONObject().put("os", "pc").put("appver", "3.1.17.204416")
        .put("deviceId", "ncmcs11").put("requestId", System.currentTimeMillis() + "_0000")
        .put("__csrf", cookieValue(cookie, "__csrf"));
      if (!cookieValue(cookie, "MUSIC_U").isEmpty()) header.put("MUSIC_U", cookieValue(cookie, "MUSIC_U"));
      data.put("header", header);
      form = eapi(path, data);
    } else form = data;
    URL url = new URL(host + urlPath);
    HttpURLConnection conn = (HttpURLConnection) url.openConnection();
    try {
      if (conn instanceof HttpsURLConnection) ((HttpsURLConnection) conn).setSSLSocketFactory(new Tls12SocketFactory());
      conn.setRequestMethod("POST");
      conn.setConnectTimeout(15000);
      conn.setReadTimeout(20000);
      conn.setDoOutput(true);
      conn.setRequestProperty("User-Agent", "qr-eapi".equals(mode)
        ? "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)" : UA);
      conn.setRequestProperty("Referer", WEB + "/");
      conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
      conn.setRequestProperty("Accept", "application/json");
      if ("qr-eapi".equals(mode)) conn.setRequestProperty("Cookie", qrCookieHeader());
      else conn.setRequestProperty("Cookie", (cookie.isEmpty() ? "" : cookie + "; ") + "os=pc; appver=3.1.17.204416");
      byte[] body = formEncode(form).getBytes(UTF8);
      conn.setFixedLengthStreamingMode(body.length);
      OutputStream out = conn.getOutputStream();
      out.write(body);
      out.close();
      int status = conn.getResponseCode();
      if (status == 429) throw new Exception("请求过于频繁，请稍后重试");
      if (status >= 500) throw new Exception("网易云服务暂不可用（HTTP " + status + "）");
      InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
      String response = in == null ? "" : readAll(in);
      List<String> setCookies = new ArrayList<String>();
      for (int i = 1; conn.getHeaderFieldKey(i) != null || conn.getHeaderField(i) != null; i++) {
        if ("Set-Cookie".equalsIgnoreCase(conn.getHeaderFieldKey(i))) {
          String raw = conn.getHeaderField(i);
          if (raw != null) setCookies.add(raw.split(";", 2)[0]);
        }
      }
      if (response.isEmpty()) throw new Exception("网易云返回空响应 (HTTP " + status + ")");
      return new Response(response, join(setCookies, "; "));
    } finally { conn.disconnect(); }
  }

  private JSONObject weapi(JSONObject data) throws Exception {
    String secret = "";
    for (int i = 0; i < 16; i++) secret += BASE62.charAt(random.nextInt(BASE62.length()));
    String first = Base64.encodeToString(aes("AES/CBC/PKCS5Padding", "0CoJUm6Qyw8W8jud", "0102030405060708", data.toString()), Base64.NO_WRAP);
    String params = Base64.encodeToString(aes("AES/CBC/PKCS5Padding", secret, "0102030405060708", first), Base64.NO_WRAP);
    byte[] reversed = new StringBuilder(secret).reverse().toString().getBytes(UTF8);
    byte[] padded = new byte[128];
    System.arraycopy(reversed, 0, padded, padded.length - reversed.length, reversed.length);
    java.security.PublicKey publicKey = KeyFactory.getInstance("RSA").generatePublic(
      new X509EncodedKeySpec(Base64.decode(PUBLIC_KEY, Base64.DEFAULT)));
    Cipher rsa = Cipher.getInstance("RSA/ECB/NoPadding");
    rsa.init(Cipher.ENCRYPT_MODE, publicKey);
    return new JSONObject().put("params", params).put("encSecKey", hex(rsa.doFinal(padded)));
  }

  private JSONObject eapi(String path, JSONObject data) throws Exception {
    String message = "nobody" + path + "use" + data.toString() + "md5forencrypt";
    String digest = hex(MessageDigest.getInstance("MD5").digest(message.getBytes(UTF8)));
    String source = path + "-36cd479b6b5-" + data.toString() + "-36cd479b6b5-" + digest;
    return new JSONObject().put("params", hex(aes("AES/ECB/PKCS5Padding", "e82ckenh8dichen8", null, source)).toUpperCase());
  }

  private String newDeviceId() {
    String digits = "0123456789ABCDEF";
    StringBuilder id = new StringBuilder(52);
    for (int i = 0; i < 52; i++) id.append(digits.charAt(random.nextInt(16)));
    return id.toString();
  }

  private String qrCookieHeader() throws Exception {
    long now = System.currentTimeMillis();
    String[] names = { "osver", "deviceId", "os", "appver", "versioncode", "mobilename",
      "buildver", "resolution", "__csrf", "channel", "requestId" };
    String[] values = { "Microsoft-Windows-10-Professional-build-19045-64bit", qrDeviceId,
      "pc", "3.1.17.204416", "140", "", String.valueOf(now / 1000),
      "1920x1080", "", "netease", now + "_" + String.format(java.util.Locale.US, "%04d", random.nextInt(1000)) };
    StringBuilder header = new StringBuilder();
    for (int i = 0; i < names.length; i++) {
      if (i > 0) header.append("; ");
      header.append(URLEncoder.encode(names[i], "UTF-8")).append('=')
        .append(URLEncoder.encode(values[i], "UTF-8"));
    }
    return header.toString();
  }

  private static byte[] aes(String transformation, String key, String iv, String value) throws Exception {
    Cipher cipher = Cipher.getInstance(transformation);
    SecretKeySpec spec = new SecretKeySpec(key.getBytes(UTF8), "AES");
    if (iv == null) cipher.init(Cipher.ENCRYPT_MODE, spec);
    else cipher.init(Cipher.ENCRYPT_MODE, spec, new IvParameterSpec(iv.getBytes(UTF8)));
    return cipher.doFinal(value.getBytes(UTF8));
  }

  private static String cookieValue(String cookie, String key) {
    for (String part : cookie.split(";")) {
      String item = part.trim();
      if (item.startsWith(key + "=")) return item.substring(key.length() + 1);
    }
    return "";
  }

  private static String formEncode(JSONObject form) throws Exception {
    List<String> pairs = new ArrayList<String>();
    Iterator<String> keys = form.keys();
    while (keys.hasNext()) {
      String key = keys.next();
      pairs.add(URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(String.valueOf(form.get(key)), "UTF-8"));
    }
    return join(pairs, "&");
  }

  private static String readAll(InputStream in) throws Exception {
    try {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buf = new byte[8192];
      int n;
      while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
      return new String(out.toByteArray(), UTF8);
    } finally { in.close(); }
  }

  private static String hex(byte[] bytes) {
    StringBuilder result = new StringBuilder(bytes.length * 2);
    for (byte b : bytes) result.append(String.format("%02x", b & 0xff));
    return result.toString();
  }

  private static String join(List<String> parts, String separator) {
    StringBuilder result = new StringBuilder();
    for (String part : parts) {
      if (result.length() > 0) result.append(separator);
      result.append(part);
    }
    return result.toString();
  }

  private static final class Response {
    final String body;
    final String cookies;
    Response(String body, String cookies) { this.body = body; this.cookies = cookies; }
  }
}
