const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

/**
 * Expo Config Plugin for StitchFlow Extended Native Barcode Decoding (Android)
 *
 * 1. Ensures Android CAMERA permission and optional hardware camera feature are declared.
 * 2. Adds ZXing-C++ Android (`io.github.zxing-cpp:android:2.2.0`, Apache-2.0) for Micro QR & GS1 DataBar.
 * 3. Copies StitchFlowBarcodeModule.kt & StitchFlowBarcodePackage.kt into the Android project.
 * 4. Registers StitchFlowBarcodePackage in MainApplication.kt across Expo SDK templates.
 *
 * Note: MicroPDF417 is NOT supported by ZXing-C++ or Google ML Kit.
 */
module.exports = function withStitchFlowBarcodeDecoder(config) {
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest['uses-permission'] = manifest['uses-permission'] || [];
    const hasCameraPerm = manifest['uses-permission'].some(
      (p) => p.$?.['android:name'] === 'android.permission.CAMERA',
    );
    if (!hasCameraPerm) {
      manifest['uses-permission'].push({ $: { 'android:name': 'android.permission.CAMERA' } });
    }
    manifest['uses-feature'] = manifest['uses-feature'] || [];
    const hasCameraFeature = manifest['uses-feature'].some(
      (f) => f.$?.['android:name'] === 'android.hardware.camera',
    );
    if (!hasCameraFeature) {
      manifest['uses-feature'].push({
        $: { 'android:name': 'android.hardware.camera', 'android:required': 'false' },
      });
    }
    return cfg;
  });

  config = withAppBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes('io.github.zxing-cpp:android')) {
      cfg.modResults.contents = cfg.modResults.contents.replace(
        /dependencies\s*\{/,
        `dependencies {\n    // StitchFlow extended barcode symbology support (Micro QR, GS1 DataBar)\n    implementation("io.github.zxing-cpp:android:2.2.0")`,
      );
    }
    return cfg;
  });

  config = withMainApplication(config, (cfg) => {
    let contents = cfg.modResults.contents;
    if (!contents.includes('StitchFlowBarcodePackage')) {
      if (/packages\.apply\s*\{/.test(contents)) {
        contents = contents.replace(
          /packages\.apply\s*\{/,
          'packages.apply {\n              add(StitchFlowBarcodePackage())',
        );
      } else if (/PackageList\(this\)\.packages/.test(contents)) {
        contents = contents.replace(
          /PackageList\(this\)\.packages/,
          'PackageList(this).packages.apply {\n              add(StitchFlowBarcodePackage())\n            }',
        );
      } else {
        throw new Error(
          '[withStitchFlowBarcodeDecoder] Unable to locate PackageList in MainApplication.kt to register StitchFlowBarcodePackage.',
        );
      }
      cfg.modResults.contents = contents;
    }
    return cfg;
  });

  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const targetDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app/src/main/java/com/stitchflow/app',
      );
      fs.mkdirSync(targetDir, { recursive: true });
      const srcDir = path.join(cfg.modRequest.projectRoot, 'android-native');
      for (const file of ['StitchFlowBarcodeModule.kt', 'StitchFlowBarcodePackage.kt']) {
        fs.copyFileSync(path.join(srcDir, file), path.join(targetDir, file));
      }
      return cfg;
    },
  ]);

  return config;
};
