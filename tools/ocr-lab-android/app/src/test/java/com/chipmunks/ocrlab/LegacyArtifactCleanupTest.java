package com.chipmunks.ocrlab;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import static org.junit.Assert.*;

public final class LegacyArtifactCleanupTest {
    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test public void deletesKnownModelFilesAndOldTemplatesButPreservesCloudData() throws Exception {
        File noBackup = temporary.newFolder("no-backup");
        File files = temporary.newFolder("files");
        File cache = temporary.newFolder("cache");
        File model = new File(noBackup, "qwen3.5-text-594e8d3c");
        assertTrue(model.mkdir());
        Files.write(new File(model, "old.weights").toPath(), new byte[] {1, 2, 3});
        File ocr = new File(noBackup, "ppocrv5-mobile-v1");
        assertTrue(ocr.mkdir());
        Files.write(new File(ocr, "old.model").toPath(), new byte[] {4});
        File oldTemplate = new File(files, "ocr-template.json");
        Files.write(oldTemplate.toPath(), "{}".getBytes(StandardCharsets.UTF_8));
        File cloudTemplate = new File(files, "cloud-templates.json");
        Files.write(cloudTemplate.toPath(), "{}".getBytes(StandardCharsets.UTF_8));
        File currentCapture = new File(cache, "ocr-capture-123.jpg");
        Files.write(currentCapture.toPath(), new byte[] {5});
        File oldInput = new File(cache, "vision-input-123.jpg");
        Files.write(oldInput.toPath(), new byte[] {6});
        assertTrue(LegacyArtifactCleanup.clean(noBackup, files, cache));
        assertFalse(model.exists());
        assertFalse(ocr.exists());
        assertFalse(oldTemplate.exists());
        assertFalse(oldInput.exists());
        assertTrue(cloudTemplate.exists());
        assertTrue(currentCapture.exists());
        assertTrue(LegacyArtifactCleanup.clean(noBackup, files, cache));
    }

    @Test public void leavesUnrelatedFoldersAndRootFilesUntouched() throws Exception {
        File noBackup = temporary.newFolder("no-backup");
        File files = temporary.newFolder("files");
        File cache = temporary.newFolder("cache");
        File unrelated = new File(noBackup, "qwen-not-a-retired-engine");
        assertTrue(unrelated.mkdir());
        File preserve = new File(unrelated, "keep.json");
        Files.write(preserve.toPath(), new byte[] {7});
        assertTrue(LegacyArtifactCleanup.clean(noBackup, files, cache));
        assertTrue(preserve.exists());
        assertTrue(noBackup.isDirectory());
        assertTrue(files.isDirectory());
    }

    @Test public void removesExactDirectoryNamesUsedByPreviouslyDeliveredApks() throws Exception {
        File noBackup = temporary.newFolder("no-backup");
        File files = temporary.newFolder("files");
        File cache = temporary.newFolder("cache");
        for (String name : new String[] {"qwen3.5-text", "qwen3.5-vision", "qwen3.5-0.8b", "ppocrv5-mobile"}) {
            File directory = new File(noBackup, name);
            assertTrue(directory.mkdir());
            Files.write(new File(directory, "model.bin").toPath(), new byte[] {1});
        }
        assertTrue(LegacyArtifactCleanup.clean(noBackup, files, cache));
        assertEquals(0, noBackup.listFiles().length);
    }
}
