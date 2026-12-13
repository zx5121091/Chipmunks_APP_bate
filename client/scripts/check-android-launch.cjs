/* global require, __dirname, process */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getConfig } = require('expo/config');
const { writeSplashWindow } = require('../plugins/withWarehouseAndroid');
const prebuild = require.resolve('@expo/prebuild-config/package.json', {
  paths: [require.resolve('expo-splash-screen/package.json')],
});
const imageUtils = require.resolve('@expo/image-utils', { paths: [prebuild] });
const Jimp = require(require.resolve('jimp-compact', { paths: [imageUtils] }));
const { dpiValues, getIcon, getAdaptiveIcon, setIconAsync } = require(path.join(
  path.dirname(prebuild), 'build/plugins/icons/withAndroidIcons.js'
));
const { setSplashImageDrawablesAsync } = require(path.join(
  path.dirname(require.resolve('expo-splash-screen/package.json')),
  'plugin/build/withAndroidSplashImages.js'
));
const { getAndroidSplashConfig } = require(path.join(
  path.dirname(require.resolve('expo-splash-screen/package.json')),
  'plugin/build/getAndroidSplashConfig.js'
));

// Unblend the white matte without changing the source artwork.
function removeWhiteMatte(logo) {
  const pixels = logo.bitmap.data;
  for (let i = 0; i < pixels.length; i += 4) {
    const white = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    const alpha = 255 - white;
    for (let c = 0; c < 3; c++) pixels[i + c] = alpha ? Math.round((pixels[i + c] - white) * 255 / alpha) : 0;
    pixels[i + 3] = alpha;
  }
}

async function generateLauncherSources(root, exp) {
  const mark = await Jimp.read(path.join(root, exp.icon));
  removeWhiteMatte(mark);
  // icon.png already has 10% padding per side. 60 dp gives a 48 dp mark.
  // Raise the mark by 2 dp so both ends of CHIPMUNKS fit the 66 dp safe circle.
  const scale = mark.bitmap.width / 60;
  for (const [dp, background, output] of [
    [72, 0xffffffff, exp.android.icon],
    [108, 0x00000000, exp.android.adaptiveIcon.foregroundImage],
  ]) {
    const size = Math.round(dp * scale);
    const inset = Math.round((size - mark.bitmap.width) / 2);
    const layer = new Jimp(size, size, background);
    layer.composite(mark, inset, inset - Math.round(2 * scale));
    await layer.writeAsync(path.join(root, output));
  }
}

async function checkLauncher(root, native, temporary, exp) {
  const { icon, adaptiveIcon } = exp.android;
  assert.equal(icon, './assets/images/android-icon.png');
  assert.equal(adaptiveIcon.foregroundImage, './assets/images/android-icon-foreground.png');
  assert.equal(adaptiveIcon.backgroundColor.toLowerCase(), '#ffffff');
  const manifest = fs.readFileSync(path.join(native, '../AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /<application\s[^>]*android:icon="@mipmap\/ic_launcher"/);
  assert.match(manifest, /<application\s[^>]*android:roundIcon="@mipmap\/ic_launcher_round"/);
  const colors = fs.readFileSync(path.join(native, 'values/colors.xml'), 'utf8');
  assert.match(colors, /<color name="iconBackground">#ffffff<\/color>/i);

  const generate = process.argv.includes('--generate-launcher');
  if (generate) await generateLauncherSources(root, exp);
  for (const image of [icon, adaptiveIcon.foregroundImage]) {
    const destination = path.join(temporary, image);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(root, image), destination);
  }
  await setIconAsync(temporary, { icon: getIcon(exp), ...getAdaptiveIcon(exp), isAdaptive: true });

  const compare = relative => {
    const generated = path.join(temporary, 'android/app/src/main/res', relative);
    const checkedIn = path.join(native, relative);
    if (generate) {
      fs.mkdirSync(path.dirname(checkedIn), { recursive: true });
      fs.copyFileSync(generated, checkedIn);
    }
    if (relative.endsWith('.xml')) {
      const xml = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      assert.equal(xml(checkedIn), xml(generated), relative);
    } else {
      assert.ok(fs.readFileSync(checkedIn).equals(fs.readFileSync(generated)), relative);
    }
  };
  for (const name of ['ic_launcher', 'ic_launcher_round']) compare(`mipmap-anydpi-v26/${name}.xml`);
  for (const { folderName, scale } of Object.values(dpiValues)) {
    for (const name of ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground']) {
      compare(`${folderName}/${name}.webp`);
    }
    const { bitmap } = await Jimp.read(path.join(native, folderName, 'ic_launcher_foreground.webp'));
    const size = 108 * scale;
    assert.equal(bitmap.width, size);
    assert.equal(bitmap.height, size);
    let top = size;
    let firstLetter = size;
    let lastLetter = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        if (!bitmap.data[i + 3]) continue;
        const radius = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2);
        assert.ok(radius <= 33 * scale, `${folderName}: launcher crosses safe circle at ${x},${y}`);
        if (bitmap.data[i + 3] < 64 || bitmap.data[i + 2] <= bitmap.data[i]) continue;
        top = Math.min(y, top);
        // The wordmark spans x = 30..78 dp below the squirrel.
        if (y >= 70 * scale) {
          firstLetter = Math.min(x, firstLetter);
          lastLetter = Math.max(x, lastLetter);
        }
      }
    }
    assert.ok(Math.abs(top / scale - 28) <= 1, `${folderName}: missing or misplaced squirrel`);
    assert.ok(Math.abs(firstLetter / scale - 30) <= 1 && Math.abs((lastLetter + 1) / scale - 78) <= 1,
      `${folderName}: missing or clipped CHIPMUNKS`);
  }
}

// Android masks the centre drawable to a 192 dp circle. Keep the company
// artwork and the approved Chinese lettering together through the exit fade.
async function composeSplashLogo(root) {
  const brand = await Jimp.read(path.join(root, 'assets/images/splash-universal.png'));
  const name = await Jimp.read(path.join(root, 'assets/images/splash-name.png'));
  assert.deepEqual([brand.bitmap.width, brand.bitmap.height], [2048, 2048]);
  assert.deepEqual([name.bitmap.width, name.bitmap.height], [2098, 749]);
  removeWhiteMatte(brand);
  const unit = 12; // pixels per dp in the 176 dp Expo source
  const logo = new Jimp(176 * unit, 176 * unit, 0x00000000);
  // Trim source padding only. The blue scan corners are part of the title.
  brand.crop(256, 256, 1536, 1536);
  name.crop(48, 125, 2000, 500).resize(100 * unit, 25 * unit);
  logo.composite(brand, 24 * unit, 2 * unit);
  logo.composite(name, 38 * unit, 138 * unit);
  return logo;
}

async function main() {
  const root = path.resolve(__dirname, '..');
  process.chdir(root);
  const { exp } = getConfig(root);
  const splash = exp.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-splash-screen')[1];
  const native = path.join(root, 'android/app/src/main/res');
  assert.equal(exp.userInterfaceStyle, 'automatic');
  assert.equal(splash.imageWidth, 176);
  for (const config of [splash]) {
    assert.equal(config.image, './assets/images/splash-logo.png');
    assert.equal(config.resizeMode, 'contain');
    assert.equal(config.backgroundColor, '#FFFFFF');
  }
  for (const config of [splash]) {
    assert.equal(config.dark.image, './assets/images/splash-logo-dark.png');
    assert.equal(config.dark.backgroundColor, '#121212');
  }
  assert.equal(exp.android.package, 'com.chipmunks.traceability');
  assert.equal(exp.name, '掌上仓库');
  assert.equal(exp.extra.selfUpdateEnabled, true);
  const build = exp.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties')[1];
  assert.deepEqual(build.android.buildArchs, ['arm64-v8a']);
  const gradle = fs.readFileSync(path.join(root, 'android/gradle.properties'), 'utf8');
  assert.match(gradle, /^reactNativeArchitectures=arm64-v8a\r?$/m);
  if (process.env.EXPO_NO_METRO_WORKSPACE_ROOT === '1') {
    const metro = require('../metro.config');
    assert.equal(metro.server.unstable_serverRoot, root);
    assert.ok(metro.watchFolders.includes(path.resolve(root, '../node_modules')));
  }

  if (process.argv.includes('--generate')) {
    const logo = await composeSplashLogo(root);
    await logo.writeAsync(path.join(root, splash.image));
    const darkLogo = logo.clone();
    const darkPixels = darkLogo.bitmap.data;
    for (let i = 0; i < darkPixels.length; i += 4) {
      for (let c = 0; c < 3; c++) darkPixels[i + c] = Math.round(darkPixels[i + c] * 0.72 + 255 * 0.28);
    }
    await darkLogo.writeAsync(path.join(root, splash.dark.image));
    await setSplashImageDrawablesAsync(getAndroidSplashConfig(splash), root);
  }
  assert.notDeepEqual(fs.readFileSync(path.join(root, splash.image)), fs.readFileSync(path.join(root, splash.dark.image)), 'Dark logo must be brighter, not an identical copy');

  for (const [mode, config, background] of [
    ['light', splash, 0xffffffff], ['dark', splash.dark, 0x121212ff],
  ]) {
    const logo = await Jimp.read(path.join(root, config.image));
    assert.equal(logo.bitmap.width, logo.bitmap.height);
    let visible = 0;
    for (let y = 0; y < logo.bitmap.height; y++) {
      for (let x = 0; x < logo.bitmap.width; x++) {
        const alpha = logo.bitmap.data[(y * logo.bitmap.width + x) * 4 + 3];
        if (alpha) visible++;
        if (x === 0 || y === 0 || x === logo.bitmap.width - 1 || y === logo.bitmap.height - 1) assert.equal(alpha, 0);
      }
    }
    assert.ok(visible > logo.bitmap.width ** 2 * 0.1 && visible < logo.bitmap.width ** 2 * 0.6, `${mode}: real transparent logo required`);
    const qualifier = mode === 'dark' ? '-night' : '';
    const colors = fs.readFileSync(path.join(native, `values${qualifier}/colors.xml`), 'utf8');
    assert.ok(colors.toLowerCase().includes(config.backgroundColor.toLowerCase()));
    const bars = fs.readFileSync(path.join(native, `values${qualifier}/bools.xml`), 'utf8');
    assert.ok(bars.includes(`>${mode === 'light'}</bool>`));
    assert.equal(fs.existsSync(path.join(native, `drawable${qualifier}/splashscreen_logo.xml`)), false);
    for (const [density, scale] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]]) {
      const bitmap = await Jimp.read(path.join(native, `drawable${qualifier}-${density}/splashscreen_logo.png`));
      const size = 288 * scale;
      assert.equal(bitmap.bitmap.width, size);
      assert.equal(bitmap.bitmap.height, size);
      let colored = 0;
      const titleInk = [0, 0, 0, 0];
      let gapInk = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const pixel = bitmap.getPixelColor(x, y);
          const alpha = (pixel & 255) / 255;
          if (x === 0 || y === 0 || x === size - 1 || y === size - 1) assert.equal(alpha, 0);
          // SDK 57 leaves the canvas transparent; compare its composited appearance.
          const difference = Math.max(...[24, 16, 8].map(shift =>
            alpha * Math.abs(((pixel >>> shift) & 255) - ((background >>> shift) & 255))));
          if (difference > 2) {
            colored++;
            if (y >= 186 * scale && y < 192 * scale) gapInk++;
            if (y >= 194 * scale && difference > 24) {
              const column = Math.floor((x / scale - 94) / 25);
              if (column >= 0 && column < 4) titleInk[column]++;
            }
            // Android 12 can mask the icon to a 192dp circle inside its 288dp canvas.
            assert.ok(Math.hypot(x - size / 2, y - size / 2) < 96 * scale, `${mode}/${density}: logo would be clipped`);
          }
        }
      }
      assert.ok(colored > size * size * 0.02, `${mode}/${density}: blank launch image`);
      assert.equal(gapInk, 0, `${mode}/${density}: title overlaps CHIPMUNKS`);
      assert.ok(titleInk.every(area => area > 75 * scale * scale), `${mode}/${density}: incomplete 掌上仓库`);
    }
  }
  const styles = fs.readFileSync(path.join(native, 'values/styles.xml'), 'utf8');
  assert.match(styles, /name="android:windowLightStatusBar">@bool\/splashscreen_light_bars/);
  assert.match(styles, /name="android:windowLightNavigationBar">@bool\/splashscreen_light_bars/);
  assert.match(styles, /name="windowSplashScreenAnimatedIcon">@drawable\/splashscreen_logo/);
  const launchTheme = styles.slice(styles.indexOf('<style name="Theme.App.SplashScreen"'));
  assert.match(launchTheme, /name="android:windowBackground">@drawable\/warehouse_splash_window/);
  assert.match(launchTheme, /name="android:windowSplashScreenBrandingImage">@drawable\/warehouse_splash_version/);
  const appGradle = fs.readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
  assert.match(appGradle, /apply from: new File\(projectRoot, "plugins\/warehouse-splash\.gradle"\)/);
  assert.match(appGradle, /versionName warehouseVersion\.version\.toString\(\)/);
  const versionTask = fs.readFileSync(path.join(root, 'plugins/warehouse-splash.gradle'), 'utf8');
  assert.match(versionTask, /variant\.outputs\.first\(\)\.versionName/);

  // Verify Expo prebuild generates the same density/theme images as the checked-in native project.
  const prefix = path.join(os.tmpdir(), 'chipmunks-launch-');
  const temporary = fs.mkdtempSync(prefix);
  try {
    writeSplashWindow(path.join(temporary, 'android'));
    const windowXml = 'drawable/warehouse_splash_window.xml';
    const readWindow = res => fs.readFileSync(path.join(res, windowXml), 'utf8').trim().replace(/\r\n/g, '\n');
    assert.equal(readWindow(native), readWindow(path.join(temporary, 'android/app/src/main/res')));
    assert.match(readWindow(native), /@drawable\/splashscreen_logo" android:gravity="center"/);
    assert.match(readWindow(native), /@drawable\/warehouse_splash_version" android:gravity="center_horizontal\|bottom"/);
    for (const config of [splash, splash.dark]) {
      const destination = path.join(temporary, config.image);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(root, config.image), destination);
    }
    process.chdir(temporary);
    await checkLauncher(root, native, temporary, exp);
    await setSplashImageDrawablesAsync(getAndroidSplashConfig(splash), temporary);
    for (const mode of ['', '-night']) {
      for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
        const relative = `drawable${mode}-${density}/splashscreen_logo.png`;
        assert.deepEqual(fs.readFileSync(path.join(temporary, 'android/app/src/main/res', relative)), fs.readFileSync(path.join(native, relative)));
      }
    }
  } finally {
    process.chdir(root);
    assert.ok(path.resolve(temporary).startsWith(prefix));
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log('PASS: adaptive launcher; 10 light/dark splash resources with Chinese wordmark; Android 11 and 12+ version wiring; safe areas; Expo/native parity; ARM64 only');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
