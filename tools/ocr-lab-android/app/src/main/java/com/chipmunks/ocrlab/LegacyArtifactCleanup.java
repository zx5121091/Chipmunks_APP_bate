package com.chipmunks.ocrlab;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;

/** Removes only known disposable files of this standalone application's retired engine. */
final class LegacyArtifactCleanup {
    private LegacyArtifactCleanup() {}

    static boolean clean(File noBackup, File files, File cache) {
        boolean complete = cleanModelDirectories(noBackup);
        complete &= cleanModelDirectories(files);
        complete &= cleanFiles(files, false);
        complete &= cleanFiles(cache, true);
        return complete;
    }

    private static boolean cleanModelDirectories(File root) {
        File[] children = root.listFiles();
        if (children == null) return !root.exists();
        boolean complete = true;
        for (File child : children) {
            String name = child.getName();
            if (name.matches("qwen3\\.5-(text|vision|0\\.8b)(-[A-Za-z0-9.-]+)?")
                    || name.matches("ppocrv5-mobile(-[A-Za-z0-9.-]+)?")) {
                complete &= removeOwnedTree(root, child);
            }
        }
        return complete;
    }

    private static boolean cleanFiles(File root, boolean cache) {
        File[] children = root.listFiles();
        if (children == null) return !root.exists();
        boolean complete = true;
        for (File child : children) {
            String name = child.getName();
            boolean retired = cache ? name.matches("vision-input-[A-Za-z0-9-]+\\.jpg")
                : name.equals("ocr-template.json") || name.equals("ocr-template.json.bak")
                    || name.equals("ocr-template.json.new");
            if (retired && !child.isDirectory()) complete &= removeOwnedTree(root, child);
        }
        return complete;
    }

    private static boolean removeOwnedTree(File owner, File target) {
        try {
            if (Files.isSymbolicLink(target.toPath())) return false;
            String boundary = owner.getCanonicalPath() + File.separator;
            if (!target.getCanonicalPath().startsWith(boundary)) return false;
            if (target.isDirectory()) {
                File[] children = target.listFiles();
                if (children == null) return false;
                boolean complete = true;
                for (File child : children) complete &= removeOwnedTree(owner, child);
                if (!complete) return false;
            }
            return !target.exists() || target.delete();
        } catch (IOException | SecurityException error) {
            return false;
        }
    }
}
