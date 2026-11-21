package com.chipmunks.ocrlab;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

final class CloudConfig {
    final String baseUrl;
    final String model;
    final String apiKey;

    CloudConfig(String baseUrl, String model, String apiKey) {
        this.baseUrl = baseUrl;
        this.model = model;
        this.apiKey = apiKey;
    }
    boolean isConfigured() {
        try { validate(this); return true; } catch (IllegalArgumentException error) { return false; }
    }
    static void validate(CloudConfig config) {
        validateSettings(config);
        if (config.apiKey.isEmpty()) throw new IllegalArgumentException("请先填写 API Key");
    }
    static void validateSettings(CloudConfig config) {
        if (config == null) throw new IllegalArgumentException("云端配置无效");
        validateBaseUrl(config.baseUrl);
        if (config.model == null || !config.model.matches("[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}")) {
            throw new IllegalArgumentException("模型名称无效");
        }
        if (config.apiKey == null || config.apiKey.length() > 512) throw new IllegalArgumentException("API Key 格式无效");
        for (int index = 0; index < config.apiKey.length(); index++) {
            char c = config.apiKey.charAt(index);
            if (c < 0x21 || c > 0x7e) throw new IllegalArgumentException("API Key 格式无效");
        }
    }
    static void validateBaseUrl(String baseUrl) {
        try {
            if (baseUrl == null || baseUrl.length() > 512) throw new URISyntaxException("", "");
            URI uri = new URI(baseUrl);
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
            boolean officialHost = host.equals("dashscope.aliyuncs.com")
                    || host.matches("ws-[a-z0-9-]+\\.cn-beijing\\.maas\\.aliyuncs\\.com");
            if (!"https".equals(uri.getScheme()) || !officialHost || uri.getPort() != -1
                    || uri.getUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null
                    || !"/compatible-mode/v1".equals(uri.getRawPath())) throw new URISyntaxException("", "");
        } catch (URISyntaxException error) {
            throw new IllegalArgumentException("仅支持阿里云北京官方 HTTPS 兼容接口地址");
        }
    }
}
