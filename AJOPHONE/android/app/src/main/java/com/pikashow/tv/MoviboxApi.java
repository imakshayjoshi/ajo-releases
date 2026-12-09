package com.pikashow.tv;

import android.util.Base64;
import android.webkit.JavascriptInterface;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Native bridge for MovieBox TV API (Transsion / hisavana.com).
 *
 * Implements the GatewayInterceptor HMAC-MD5 signing algorithm extracted from
 * MovieBox TV v1.2.0.0923.03 (APK reverse engineering, Dec 3 2026).
 *
 * Signing string format:
 *   METHOD\n
 *   Accept\n
 *   Content-Type\n
 *   Content-Length\n
 *   Timestamp\n
 *   Body-MD5-Hex\n
 *   Path?SortedQueryParams
 *
 * Signature header: x-tr-signature: {timestamp}|2|{base64_hmac_md5}
 *
 * Exposed to JS as window.MoviboxApi:
 *   moviboxGet(path, paramsJson)  → JSON string or null
 *   moviboxPost(path, body)       → JSON string or null
 *   moviboxPlayInfo(subjectId, se, ep) → JSON string or null
 *   moviboxSearch(query)          → JSON string or null
 */
public class MoviboxApi {

    // Secret from MovieBox TV AndroidManifest.xml meta-data "gateway_secret_online"
    private static final String SECRET_B64 = "76iRl07s0xSN9jqmEWAt79EBJZulIQIsV64FZr2O";

    // API hosts in priority order — first one that responds wins
    private static final String[] HOSTS = {
        "dcdn-api.hisavana.com",
        "api.hisavana.com",
        "cc-api.hisavana.com"
    };

    private static final int TIMEOUT_MS = 8000;

    private final byte[] secretBytes;

    public MoviboxApi() {
        this.secretBytes = Base64.decode(SECRET_B64, Base64.NO_WRAP);
    }

    // ─── JS-callable methods ────────────────────────────────────────────────────

    @JavascriptInterface
    public String moviboxGet(String path, String paramsJson) {
        return request("GET", path, paramsJson, null);
    }

    @JavascriptInterface
    public String moviboxPost(String path, String body) {
        return request("POST", path, null, body != null ? body : "{}");
    }

    @JavascriptInterface
    public String moviboxPlayInfo(String subjectId, int se, int ep) {
        // Build query params for play-info endpoint
        StringBuilder qs = new StringBuilder();
        qs.append("subjectId=").append(urlEncode(subjectId));
        if (se > 0) qs.append("&se=").append(se);
        if (ep > 0) qs.append("&ep=").append(ep);
        String path = "/wefeed-tv-bff/subject/play-info/v2?" + qs;
        return request("GET", path, null, null);
    }

    @JavascriptInterface
    public String moviboxSearch(String query) {
        String path = "/wefeed-tv-bff/search/result?keyword=" + urlEncode(query)
                + "&page=1&perPage=20";
        return request("GET", path, null, null);
    }

    // ─── Core request method ────────────────────────────────────────────────────

    private String request(String method, String fullPath, String paramsJson, String body) {
        // Parse query from fullPath if present
        String path;
        String query = "";
        int qIdx = fullPath.indexOf('?');
        if (qIdx >= 0) {
            path = fullPath.substring(0, qIdx);
            query = fullPath.substring(qIdx + 1);
        } else {
            path = fullPath;
        }

        // Append paramsJson as additional query params if GET
        if (paramsJson != null && !paramsJson.isEmpty() && "GET".equals(method)) {
            String extra = jsonToQueryString(paramsJson);
            if (!extra.isEmpty()) {
                query = query.isEmpty() ? extra : query + "&" + extra;
            }
        }

        String accept = "*/*";
        String contentType = "application/json";
        String bodyStr = body != null ? body : "";

        for (String host : HOSTS) {
            try {
                String result = doRequest(host, path, query, method, accept, contentType, bodyStr);
                if (result != null) return result;
            } catch (Exception ignored) {}
        }
        return null;
    }

    private String doRequest(String host, String path, String query, String method,
                             String accept, String contentType, String body) throws Exception {
        long timestamp = System.currentTimeMillis();

        // Body MD5 hex
        String bodyMd5 = "";
        if (!body.isEmpty()) {
            bodyMd5 = md5Hex(body);
        }

        // Content-Length
        String contentLength = body.isEmpty() ? "" : String.valueOf(body.getBytes(StandardCharsets.UTF_8).length);

        // Sort query params
        String sortedQuery = sortQueryParams(query);

        // Build signing string
        String fullQuery = sortedQuery.isEmpty() ? "" : "?" + sortedQuery;
        String signString = method.toUpperCase() + "\n"
                + accept + "\n"
                + contentType + "\n"
                + contentLength + "\n"
                + timestamp + "\n"
                + bodyMd5 + "\n"
                + path + fullQuery;

        // HMAC-MD5
        String signature = hmacMd5(signString);
        String xTrSignature = timestamp + "|2|" + signature;

        // Build URL
        String urlStr = "https://" + host + path + fullQuery;
        URL url = new URL(urlStr);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method.toUpperCase());
        conn.setConnectTimeout(TIMEOUT_MS);
        conn.setReadTimeout(TIMEOUT_MS);
        conn.setRequestProperty("Accept", accept);
        conn.setRequestProperty("Content-Type", contentType);
        conn.setRequestProperty("x-tr-signature", xTrSignature);
        conn.setRequestProperty("User-Agent", "okhttp/4.9.3");

        if (!body.isEmpty() && "POST".equalsIgnoreCase(method)) {
            conn.setDoOutput(true);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            }
        }

        int code = conn.getResponseCode();
        if (code < 200 || code >= 300) {
            conn.disconnect();
            return null;
        }

        BufferedReader reader = new BufferedReader(
                new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) {
            sb.append(line);
        }
        reader.close();
        conn.disconnect();
        return sb.toString();
    }

    // ─── Crypto helpers ─────────────────────────────────────────────────────────

    private String hmacMd5(String data) {
        try {
            Mac mac = Mac.getInstance("HmacMD5");
            mac.init(new SecretKeySpec(secretBytes, "HmacMD5"));
            byte[] raw = mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(raw, Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    private static String md5Hex(String data) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("MD5");
            byte[] raw = md.digest(data.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : raw) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    // ─── Utility ────────────────────────────────────────────────────────────────

    private static String sortQueryParams(String query) {
        if (query == null || query.isEmpty()) return "";
        TreeMap<String, String> params = new TreeMap<>();
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq < 0) {
                params.put(urlDecode(pair), "");
            } else {
                params.put(urlDecode(pair.substring(0, eq)), urlDecode(pair.substring(eq + 1)));
            }
        }
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> entry : params.entrySet()) {
            if (entry.getKey().isEmpty()) continue;
            if (sb.length() > 0) sb.append("&");
            sb.append(entry.getKey()).append("=").append(entry.getValue());
        }
        return sb.toString();
    }

    private static String jsonToQueryString(String json) {
        // Minimal JSON-to-query-string: handles flat {"key":"value"} objects
        try {
            StringBuilder sb = new StringBuilder();
            json = json.trim();
            if (json.startsWith("{")) json = json.substring(1);
            if (json.endsWith("}")) json = json.substring(0, json.length() - 1);
            for (String pair : json.split(",")) {
                pair = pair.trim();
                int colon = pair.indexOf(':');
                if (colon < 0) continue;
                String key = pair.substring(0, colon).trim().replace("\"", "");
                String val = pair.substring(colon + 1).trim().replace("\"", "");
                if (key.isEmpty()) continue;
                if (sb.length() > 0) sb.append("&");
                sb.append(urlEncode(key)).append("=").append(urlEncode(val));
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static String urlEncode(String s) {
        try {
            return java.net.URLEncoder.encode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }

    private static String urlDecode(String s) {
        try {
            return java.net.URLDecoder.decode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }
}
