package com.chipmunks.ocrlab;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** The API key is encrypted on-device with a non-exportable AndroidKeyStore key. */
final class CloudConfigStore {
    private static final String ALIAS = "com.chipmunks.ocrlab.cloudkey.v1";
    private static final byte[] AAD = "ocrlab-cloud-config-v1".getBytes(StandardCharsets.UTF_8);
    private final SharedPreferences preferences;
    CloudConfigStore(Context context) {
        preferences = context.getApplicationContext().getSharedPreferences("cloud_settings_v1", Context.MODE_PRIVATE);
    }
    synchronized CloudConfig load() {
        try {
            String ciphertext = preferences.getString("key_ciphertext_v1", "");
            String key = ciphertext.isEmpty() ? "" : decrypt(ciphertext);
            CloudConfig config = new CloudConfig(
                    preferences.getString("base_url", BuildConfig.DEFAULT_CLOUD_BASE_URL),
                    preferences.getString("model", BuildConfig.DEFAULT_CLOUD_MODEL), key);
            CloudConfig.validateSettings(config);
            return config;
        } catch (Exception error) { throw new IllegalStateException("无法读取安全配置，请重新保存 API Key"); }
    }
    synchronized void save(CloudConfig config) {
        CloudConfig.validateSettings(config);
        try {
            SharedPreferences.Editor editor = preferences.edit().putString("base_url", config.baseUrl)
                    .putString("model", config.model);
            if (config.apiKey.isEmpty()) editor.remove("key_ciphertext_v1");
            else editor.putString("key_ciphertext_v1", encrypt(config.apiKey));
            if (!editor.commit()) throw new IllegalStateException();
        } catch (Exception error) { throw new IllegalStateException("无法保存安全配置，请重试"); }
    }
    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true).build());
        return generator.generateKey();
    }
    private String encrypt(String text) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(AAD);
        byte[] plain = text.getBytes(StandardCharsets.UTF_8);
        try {
            byte[] encrypted = cipher.doFinal(plain);
            byte[] iv = cipher.getIV();
            byte[] blob = new byte[1 + iv.length + encrypted.length];
            blob[0] = (byte) iv.length;
            System.arraycopy(iv, 0, blob, 1, iv.length);
            System.arraycopy(encrypted, 0, blob, 1 + iv.length, encrypted.length);
            return Base64.encodeToString(blob, Base64.NO_WRAP);
        } finally { Arrays.fill(plain, (byte) 0); }
    }
    private String decrypt(String text) throws Exception {
        byte[] blob = Base64.decode(text, Base64.NO_WRAP);
        if (blob.length < 30 || blob[0] != 12) throw new IllegalStateException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, blob, 1, 12));
        cipher.updateAAD(AAD);
        byte[] plain = cipher.doFinal(blob, 13, blob.length - 13);
        try { return new String(plain, StandardCharsets.UTF_8); }
        finally { Arrays.fill(plain, (byte) 0); }
    }
}
