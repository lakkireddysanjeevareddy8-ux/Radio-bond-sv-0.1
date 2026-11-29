const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Expo Config Plugin for WSG-01 connectedDevice Android Foreground Service
 * - Registers WSGConnectedDeviceService in AndroidManifest with foregroundServiceType="connectedDevice"
 * - Sets stopWithTask="false" so service remains active when app is swiped from recent apps
 * - Sets showWhenLocked="true" and turnScreenOn="true" on MainActivity for lock-screen emergency alarms
 * - Automatically injects native Kotlin source files during prebuild
 */
module.exports = function withWSGForegroundService(config) {
  // 1. AndroidManifest modifications
  config = withAndroidManifest(config, (config) => {
    const mainApplication = config.modResults.manifest.application[0];

    // Ensure permissions
    const permissions = config.modResults.manifest['uses-permission'] || [];
    const requiredPermissions = [
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_CONNECTED_DEVICE',
      'android.permission.WAKE_LOCK',
      'android.permission.USE_FULL_SCREEN_INTENT',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.RECEIVE_BOOT_COMPLETED',
      'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    ];

    requiredPermissions.forEach((permName) => {
      if (!permissions.some((p) => p.$['android:name'] === permName)) {
        permissions.push({
          $: { 'android:name': permName },
        });
      }
    });
    config.modResults.manifest['uses-permission'] = permissions;

    // Service definition: WSGConnectedDeviceService
    if (!mainApplication.service) {
      mainApplication.service = [];
    }

    const serviceName = 'com.sanjuamazing.app.WSGConnectedDeviceService';
    if (!mainApplication.service.some((s) => s.$['android:name'] === serviceName || s.$['android:name'] === '.WSGConnectedDeviceService')) {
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

    // Broadcast receiver for device reboot
    if (!mainApplication.receiver) {
      mainApplication.receiver = [];
    }
    const receiverName = 'com.sanjuamazing.app.WSGBootReceiver';
    if (!mainApplication.receiver.some((r) => r.$['android:name'] === receiverName || r.$['android:name'] === '.WSGBootReceiver')) {
      mainApplication.receiver.push({
        $: {
          'android:name': '.WSGBootReceiver',
          'android:enabled': 'true',
          'android:exported': 'false',
        },
        'intent-filter': [
          {
            action: [
              { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
              { $: { 'android:name': 'android.intent.action.QUICKBOOT_POWERON' } },
            ],
          },
        ],
      });
    }

    // Configure MainActivity for lock-screen alerts
    const activities = mainApplication.activity || [];
    const mainActivity = activities.find(
      (a) => a.$['android:name'] === '.MainActivity' || a.$['android:name'] === 'com.sanjuamazing.app.MainActivity'
    );
    if (mainActivity) {
      mainActivity.$['android:showWhenLocked'] = 'true';
      mainActivity.$['android:turnScreenOn'] = 'true';
      mainActivity.$['android:showForAllUsers'] = 'true';
    }

    return config;
  });

  // 2. Inject Native Kotlin files into android project source directory during prebuild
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

      const nativeSrcDir = path.join(projectRoot, 'src', 'native-android');
      if (fs.existsSync(nativeSrcDir)) {
        const files = fs.readdirSync(nativeSrcDir);
        files.forEach((file) => {
          const srcFile = path.join(nativeSrcDir, file);
          const destFile = path.join(packageDir, file);
          fs.copyFileSync(srcFile, destFile);
        });
      }

      return config;
    },
  ]);

  return config;
};
