package com.sanjuamazing.app

import android.bluetooth.BluetoothAdapter
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * WSGBootReceiver
 *
 * Lawful OS lifecycle recovery receiver handling:
 * - Phone reboot (`BOOT_COMPLETED`, `QUICKBOOT_POWERON`)
 * - Application binary update (`MY_PACKAGE_REPLACED`)
 * - Bluetooth adapter turned ON (`BluetoothAdapter.ACTION_STATE_CHANGED`)
 *
 * Important Android Policy Constraints:
 * - Does NOT start monitoring unless a user session and armed device exist in WSGNativeConfigStore.
 * - Verifies Android 12+/14+ runtime permissions before starting a `connectedDevice` foreground service.
 * - Note: If a user Force Stops the app in Android Settings, Android places the package in the `stopped`
 *   state where no broadcasts (including BOOT_COMPLETED) are delivered until manual app launch.
 */
class WSGBootReceiver : BroadcastReceiver() {
    companion object {
        private const val TAG = "WSGBootReceiver"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        when (action) {
            Intent.ACTION_BOOT_COMPLETED,
            "android.intent.action.QUICKBOOT_POWERON" -> {
                Log.i(TAG, "System boot completed — checking armed monitoring restoration eligibility")
                WSGConnectedDeviceService.recoverMonitoring(context, "boot_completed")
            }
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                Log.i(TAG, "Package updated — restoring armed background monitoring")
                WSGConnectedDeviceService.recoverMonitoring(context, "package_replaced")
            }
            BluetoothAdapter.ACTION_STATE_CHANGED -> {
                val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
                if (state == BluetoothAdapter.STATE_ON) {
                    Log.i(TAG, "Bluetooth adapter turned ON — resuming armed monitoring")
                    WSGConnectedDeviceService.recoverMonitoring(context, "bluetooth_turned_on")
                } else if (state == BluetoothAdapter.STATE_OFF) {
                    WSGNativeConfigStore.updateNativeBleTelemetry(context, "BLUETOOTH_OFF", "Bluetooth turned off")
                }
            }
        }
    }
}
