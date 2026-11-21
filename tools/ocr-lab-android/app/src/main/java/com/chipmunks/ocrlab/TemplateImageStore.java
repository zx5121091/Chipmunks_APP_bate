package com.chipmunks.ocrlab;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.util.AtomicFile;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;

/** App-private reference images survive process restarts, but are excluded from device backup. */
final class TemplateImageStore {
    private static final int MAX_EDGE = 1280;
    private static final int MAX_BYTES = 4 * 1024 * 1024;
    private final File directory;

    TemplateImageStore(Context context) {
        directory = new File(context.getApplicationContext().getNoBackupFilesDir(), "template-examples");
    }

    synchronized String save(Bitmap image) throws IOException {
        if (image == null || image.isRecycled() || image.getWidth() < 1 || image.getHeight() < 1) {
            throw new IOException("请先选择有效的模板样图");
        }
        float scale = Math.min(1f, (float) MAX_EDGE / Math.max(image.getWidth(), image.getHeight()));
        int width = Math.max(1, Math.round(image.getWidth() * scale));
        int height = Math.max(1, Math.round(image.getHeight() * scale));
        Bitmap prepared = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        byte[] bytes;
        try {
            Canvas canvas = new Canvas(prepared);
            canvas.drawColor(Color.WHITE);
            canvas.drawBitmap(image, null, new Rect(0, 0, width, height), new Paint(Paint.FILTER_BITMAP_FLAG));
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            if (!prepared.compress(Bitmap.CompressFormat.JPEG, 85, output)) throw new IOException("模板样图保存失败");
            bytes = output.toByteArray();
        } finally { prepared.recycle(); }
        if (bytes.length < 1 || bytes.length > MAX_BYTES) throw new IOException("模板样图过大");
        String name = "template-sample-" + hash(bytes) + ".jpg";
        File target = target(name);
        AtomicFile atomic = new AtomicFile(target);
        FileOutputStream stream = null;
        try {
            stream = atomic.startWrite();
            stream.write(bytes);
            atomic.finishWrite(stream);
        } catch (IOException error) {
            if (stream != null) atomic.failWrite(stream);
            throw new IOException("模板样图保存失败", error);
        }
        return name;
    }

    synchronized Bitmap load(String name) throws IOException {
        byte[] bytes = read(name);
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (bitmap == null) throw new IOException("模板样图无法读取，请重新标注");
        return bitmap;
    }

    synchronized boolean exists(String name) {
        try { read(name); return true; }
        catch (IOException error) { return false; }
    }

    synchronized Bitmap loadThumbnail(String name, int maxEdge) throws IOException {
        if (maxEdge < 128 || maxEdge > MAX_EDGE) throw new IOException("模板预览尺寸无效");
        Bitmap source = load(name);
        if (Math.max(source.getWidth(), source.getHeight()) <= maxEdge) return source;
        try {
            float ratio = (float) maxEdge / Math.max(source.getWidth(), source.getHeight());
            return Bitmap.createScaledBitmap(source, Math.max(1, Math.round(source.getWidth() * ratio)),
                    Math.max(1, Math.round(source.getHeight() * ratio)), true);
        } finally { source.recycle(); }
    }

    private byte[] read(String name) throws IOException {
        File image = target(name);
        AtomicFile atomic = new AtomicFile(image);
        byte[] bytes;
        try (FileInputStream stream = atomic.openRead(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = stream.read(buffer)) != -1) {
                if (output.size() + count > MAX_BYTES) throw new IOException("模板样图过大");
                output.write(buffer, 0, count);
            }
            bytes = output.toByteArray();
        }
        if (!name.equals("template-sample-" + hash(bytes) + ".jpg")) throw new IOException("模板样图已损坏，请重新标注");
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        if (bounds.outWidth < 1 || bounds.outHeight < 1 || Math.max(bounds.outWidth, bounds.outHeight) > MAX_EDGE) {
            throw new IOException("模板样图尺寸无效，请重新标注");
        }
        return bytes;
    }

    private File target(String name) throws IOException {
        if (!LabelTemplate.validSampleImageName(name)) throw new IOException("模板样图标识无效");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("模板样图目录无法创建");
        // Android may expose /data/user/0 through a system symlink; anchor validation
        // to its trusted canonical parent rather than rejecting that normal alias.
        File expected = new File(directory.getParentFile().getCanonicalFile(), directory.getName());
        if (!expected.equals(directory.getCanonicalFile())) throw new IOException("模板样图目录无效");
        File image = new File(expected, name);
        if (!image.getAbsoluteFile().equals(image.getCanonicalFile())) throw new IOException("模板样图路径无效");
        return image;
    }

    private static String hash(byte[] bytes) throws IOException {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder text = new StringBuilder(64);
            for (byte value : digest) text.append(String.format(Locale.ROOT, "%02x", value & 0xff));
            return text.toString();
        } catch (NoSuchAlgorithmException error) { throw new IOException("模板样图校验不可用", error); }
    }
}
