const { withAndroidManifest, withDangerousMod, withMainApplication, withAppBuildGradle } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Idempotently configures React Native Android debug APK to bundle JS assets offline
 * (debuggableVariants = []) so standalone demo APKs run without Metro or a laptop.
 */
function enableStandaloneDemoBundle(contents) {
  if (!contents || typeof contents !== 'string') return contents;
  if (/^\s*debuggableVariants\s*=\s*\[\s*\]/m.test(contents)) {
    return contents;
  }
  if (/bundleCommand\s*=\s*"export:embed"/.test(contents)) {
    return contents.replace(
      /(bundleCommand\s*=\s*"export:embed"[^\r\n]*\r?\n)/,
      '$1    debuggableVariants = []\n'
    );
  }
  return contents;
}

/**
 * Idempotently registers WSGForegroundPackage inside Android MainApplication (.kt or .java)
 * so Expo prebuild and EAS native Android builds always wire NativeModules.WSGForegroundService.
 */
function registerWSGForegroundPackage(contents, language = 'kt') {
  if (!contents || typeof contents !== 'string') {
    return contents;
  }

  let updated = contents;

  // Ensure package import exists if MainApplication uses a different package name
  if (
    !updated.includes('com.sanjuamazing.app.WSGForegroundPackage') &&
    !/package\s+com\.sanjuamazing\.app\b/.test(updated)
  ) {
    const pkgMatch = updated.match(/^(package\s+[^\r\n;]+;?\r?\n)/m);
    if (pkgMatch) {
      const importLine =
        language === 'java'
          ? 'import com.sanjuamazing.app.WSGForegroundPackage;\n'
          : 'import com.sanjuamazing.app.WSGForegroundPackage\n';
      updated = updated.replace(pkgMatch[1], `${pkgMatch[1]}\n${importLine}`);
    }
  }

  // Already registered -> preserve idempotency across repeated prebuild runs
  if (/\bWSGForegroundPackage\s*\(/.test(updated)) {
    return updated;
  }

  // Modern Expo SDK 50+ Kotlin MainApplication: PackageList(this).packages.apply { ... }
  if (/PackageList\(this\)\.packages\.apply\s*\{/.test(updated)) {
    return updated.replace(
      /(PackageList\(this\)\.packages\.apply\s*\{[^\r\n]*\r?\n)/,
      '$1          add(WSGForegroundPackage())\n'
    );
  }

  // Older Kotlin MainApplication: override fun getPackages(): List<ReactPackage> { val packages = ... return packages }
  if (/override\s+fun\s+getPackages\s*\(/.test(updated) && /return\s+packages\b/.test(updated)) {
    return updated.replace(
      /(\s*return\s+packages\b)/,
      '\n          packages.add(WSGForegroundPackage())$1'
    );
  }

  // Legacy Java MainApplication
  if (/return\s+packages\s*;/.test(updated)) {
    return updated.replace(
      /(\s*return\s+packages\s*;)/,
      '\n          packages.add(new WSGForegroundPackage());$1'
    );
  }

  return updated;
}

function applyWSGManifestMods(manifest) {
  if (!manifest || !manifest.application || !manifest.application[0]) {
    return manifest;
  }

  const mainApplication = manifest.application[0];

  // Ensure required permissions
  const permissions = manifest['uses-permission'] || [];
  const requiredPermissions = [
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE',
    'android.permission.WAKE_LOCK',
    'android.permission.USE_FULL_SCREEN_INTENT',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.VIBRATE',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  ];

  requiredPermissions.forEach((permName) => {
    if (!permissions.some((p) => p.$ && p.$['android:name'] === permName)) {
      permissions.push({
        $: { 'android:name': permName },
      });
    }
  });
  manifest['uses-permission'] = permissions;

  // Service definition: WSGConnectedDeviceService
  if (!mainApplication.service) {
    mainApplication.service = [];
  }

  const serviceName = 'com.sanjuamazing.app.WSGConnectedDeviceService';
  if (!mainApplication.service.some((s) => s.$ && (s.$['android:name'] === serviceName || s.$['android:name'] === '.WSGConnectedDeviceService'))) {
    mainApplication.service.push({
      $: {
        'android:name': '.WSGConnectedDeviceService',
        'android:enabled': 'true',
        'android:exported': 'false',
        'android:foregroundServiceType': 'connectedDevice',
        'android:stopWithTask': 'false',
      },
    });
  }

  // Broadcast receiver for reboot, app upgrade & Bluetooth restore
  if (!mainApplication.receiver) {
    mainApplication.receiver = [];
  }
  const receiverName = 'com.sanjuamazing.app.WSGBootReceiver';
  const existingBoot = mainApplication.receiver.find(
    (r) => r.$ && (r.$['android:name'] === receiverName || r.$['android:name'] === '.WSGBootReceiver')
  );
  const bootActions = [
    { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
    { $: { 'android:name': 'android.intent.action.QUICKBOOT_POWERON' } },
    { $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' } },
    { $: { 'android:name': 'android.bluetooth.adapter.action.STATE_CHANGED' } },
  ];
  if (!existingBoot) {
    mainApplication.receiver.push({
      $: {
        'android:name': '.WSGBootReceiver',
        'android:enabled': 'true',
        'android:exported': 'false',
      },
      'intent-filter': [{ action: bootActions }],
    });
  } else {
    existingBoot['intent-filter'] = [{ action: bootActions }];
  }

  // Broadcast receiver for native lock-screen & heads-up notification action buttons
  const notifActionReceiverName = 'com.sanjuamazing.app.WSGNotificationActionReceiver';
  if (
    !mainApplication.receiver.some(
      (r) => r.$ && (r.$['android:name'] === notifActionReceiverName || r.$['android:name'] === '.WSGNotificationActionReceiver')
    )
  ) {
    mainApplication.receiver.push({
      $: {
        'android:name': '.WSGNotificationActionReceiver',
        'android:enabled': 'true',
        'android:exported': 'false',
      },
    });
  }

  // Register EmergencyAlertActivity
  if (!mainApplication.activity) {
    mainApplication.activity = [];
  }
  const emergencyActivityName = 'com.sanjuamazing.app.EmergencyAlertActivity';
  if (!mainApplication.activity.some((a) => a.$ && (a.$['android:name'] === emergencyActivityName || a.$['android:name'] === '.EmergencyAlertActivity'))) {
    mainApplication.activity.push({
      $: {
        'android:name': '.EmergencyAlertActivity',
        'android:exported': 'false',
        'android:launchMode': 'singleTask',
        'android:excludeFromRecents': 'true',
        'android:showWhenLocked': 'true',
        'android:turnScreenOn': 'true',
        'android:showForAllUsers': 'true',
        'android:theme': '@android:style/Theme.Material.NoActionBar.Fullscreen',
      },
    });
  }

  // Configure MainActivity for lock-screen alerts
  const activities = mainApplication.activity || [];
  const mainActivity = activities.find(
    (a) => a.$ && (a.$['android:name'] === '.MainActivity' || a.$['android:name'] === 'com.sanjuamazing.app.MainActivity')
  );
  if (mainActivity) {
    mainActivity.$['android:showWhenLocked'] = 'true';
    mainActivity.$['android:turnScreenOn'] = 'true';
    mainActivity.$['android:showForAllUsers'] = 'true';
  }

  return manifest;
}

/**
 * Expo Config Plugin for WSG-01 connectedDevice Android Foreground Service & Full-Screen Emergency Alert
 * - Registers WSGConnectedDeviceService in AndroidManifest with foregroundServiceType="connectedDevice"
 * - Registers WSGBootReceiver (boot, package replace, Bluetooth state change) & WSGNotificationActionReceiver
 * - Registers EmergencyAlertActivity in AndroidManifest with showWhenLocked="true", turnScreenOn="true", excludeFromRecents="true"
 * - Injects USE_FULL_SCREEN_INTENT, POST_NOTIFICATIONS, VIBRATE, WAKE_LOCK permissions
 * - Automatically injects native Kotlin source files and raw siren audio resources during prebuild
 */
module.exports = function withWSGForegroundService(config) {
  // 1. AndroidManifest modifications
  config = withAndroidManifest(config, (config) => {
    applyWSGManifestMods(config.modResults.manifest);
    return config;
  });

  // 2. Register WSGForegroundPackage idempotently in MainApplication.kt / MainApplication.java
  config = withMainApplication(config, (config) => {
    const lang = config.modResults.language === 'java' ? 'java' : 'kt';
    config.modResults.contents = registerWSGForegroundPackage(config.modResults.contents, lang);
    return config;
  });

  // 3. Inject Native Kotlin files and raw audio resources into android project during prebuild
  config = withDangerousMod(config, [
    'android',
    async (config) => {
      const projectRoot = config.modRequest.projectRoot;
      const packageDir = path.join(
        config.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        'com',
        'sanjuamazing',
        'app'
      );

      if (!fs.existsSync(packageDir)) {
        fs.mkdirSync(packageDir, { recursive: true });
      }

      // Copy native Kotlin sources
      const nativeSrcDir = path.join(projectRoot, 'src', 'native-android');
      if (fs.existsSync(nativeSrcDir)) {
        const files = fs.readdirSync(nativeSrcDir);
        files.forEach((file) => {
          if (file.endsWith('.kt') || file.endsWith('.java')) {
            const srcFile = path.join(nativeSrcDir, file);
            const destFile = path.join(packageDir, file);
            fs.copyFileSync(srcFile, destFile);
          }
        });
      }

      // Copy bundled siren audio to res/raw
      const resRawDir = path.join(
        config.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'raw'
      );
      if (!fs.existsSync(resRawDir)) {
        fs.mkdirSync(resRawDir, { recursive: true });
      }

      const sirenAsset = path.join(projectRoot, 'assets', 'emergency_siren.wav');
      if (fs.existsSync(sirenAsset)) {
        fs.copyFileSync(sirenAsset, path.join(resRawDir, 'emergency_siren.wav'));
        fs.copyFileSync(sirenAsset, path.join(resRawDir, 'wsg_siren.wav'));
      }

      return config;
    },
  ]);

  // 4. Bundle JS & assets directly into Debug APK when WSG_SELF_CONTAINED_APK=1
  if (process.env.WSG_SELF_CONTAINED_APK === '1') {
    config = withAppBuildGradle(config, (config) => {
      config.modResults.contents = enableStandaloneDemoBundle(config.modResults.contents);
      return config;
    });
  }

  return config;
};

module.exports.registerWSGForegroundPackage = registerWSGForegroundPackage;
module.exports.applyWSGManifestMods = applyWSGManifestMods;
module.exports.enableStandaloneDemoBundle = enableStandaloneDemoBundle;
