import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Security;
import java.security.cert.Certificate;
import java.util.Arrays;
import java.util.HexFormat;

class VerifyReleaseKey {
    public static void main(String[] arguments) {
        byte[] store = null;
        char[] storePassword = null;
        char[] keyPassword = null;
        int exit = 0;
        try (var input = new DataInputStream(System.in)) {
            if (Runtime.version().feature() != 17) System.exit(2);
            String alias = new String(read(input, 800), StandardCharsets.UTF_8);
            storePassword = readPassword(input);
            keyPassword = readPassword(input);
            store = read(input, 4 * 1024 * 1024);
            boolean jks = arguments.length == 1 && "--allow-jks".equals(arguments[0]) &&
                store.length >= 4 && store[0] == (byte) 0xfe && store[1] == (byte) 0xed &&
                store[2] == (byte) 0xfe && store[3] == (byte) 0xed;
            Security.setProperty("keystore.type.compat", "false");
            KeyStore keys = KeyStore.getInstance(jks ? "JKS" : "PKCS12");
            keys.load(new ByteArrayInputStream(store), storePassword);
            Certificate certificate = keys.getCertificate(alias);
            if (certificate == null || !(keys.getKey(alias, keyPassword) instanceof PrivateKey)) {
                throw new IllegalArgumentException();
            }
            System.out.println(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(certificate.getEncoded())));
        } catch (Exception rejected) {
            exit = 1;
        } finally {
            if (store != null) Arrays.fill(store, (byte) 0);
            if (storePassword != null) Arrays.fill(storePassword, '\0');
            if (keyPassword != null) Arrays.fill(keyPassword, '\0');
        }
        if (exit != 0) System.exit(exit);
    }

    private static byte[] read(DataInputStream input, int max) throws Exception {
        int size = Integer.reverseBytes(input.readInt());
        if (size <= 0 || size > max) throw new IllegalArgumentException();
        byte[] result = new byte[size];
        input.readFully(result);
        return result;
    }

    private static char[] readPassword(DataInputStream input) throws Exception {
        byte[] utf8 = read(input, 4096);
        try {
            var decoded = StandardCharsets.UTF_8.decode(java.nio.ByteBuffer.wrap(utf8));
            char[] password = new char[decoded.remaining()];
            decoded.get(password);
            if (decoded.hasArray()) Arrays.fill(decoded.array(), '\0');
            return password;
        } finally {
            Arrays.fill(utf8, (byte) 0);
        }
    }
}
