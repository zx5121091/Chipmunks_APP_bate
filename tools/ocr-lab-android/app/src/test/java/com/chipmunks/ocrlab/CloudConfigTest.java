package com.chipmunks.ocrlab;

import org.junit.Test;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class CloudConfigTest {
    @Test public void permitsOnlyOfficialBeijingHttpsBases() {
        for (String base : new String[] {"https://dashscope.aliyuncs.com/compatible-mode/v1",
                "https://ws-example-123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"}) {
            assertTrue(new CloudConfig(base, "qwen3.8-flash", "test-only-not-a-real-key").isConfigured());
        }
    }
    @Test public void rejectsCredentialsPortsRedirectPathsAndLookalikeHosts() {
        for (String base : new String[] {
                "http://dashscope.aliyuncs.com/compatible-mode/v1",
                "https://user@dashscope.aliyuncs.com/compatible-mode/v1",
                "https://dashscope.aliyuncs.com:443/compatible-mode/v1",
                "https://dashscope.aliyuncs.com/compatible-mode/v1?api_key=test",
                "https://dashscope.aliyuncs.com/compatible-mode/v1#fragment",
                "https://dashscope.aliyuncs.com/compatible-mode/v1/",
                "https://dashscope.aliyuncs.com/compatible-mode/%76%31",
                "https://dashscope.aliyuncs.com.evil.example/compatible-mode/v1",
                "https://ws-example.cn-shanghai.maas.aliyuncs.com/compatible-mode/v1",
                "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
                "https://127.0.0.1/compatible-mode/v1",
                " https://dashscope.aliyuncs.com/compatible-mode/v1"}) {
            assertFalse(new CloudConfig(base, "qwen3.8-flash", "test-only").isConfigured());
        }
    }
    @Test public void requiresSafeNonemptyKeyAndModel() {
        String base = "https://dashscope.aliyuncs.com/compatible-mode/v1";
        for (String key : new String[] {"", "test\nkey", "test key", "测试"}) assertFalse(new CloudConfig(base, "qwen3.8-flash", key).isConfigured());
        assertFalse(new CloudConfig(base, "model\r\nheader", "test-only").isConfigured());
        assertFalse(new CloudConfig(base, "", "test-only").isConfigured());
    }
}
