package com.sanjuamazing.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class WSGBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == "android.intent.action.QUICKBOOT_POWERON") {
            // Restore persistent connectedDevice service after device reboot
            WSGConnectedDeviceService.startService(
                context,
                "Washroom Safety Guardian",
                "Restoring connection after reboot..."
            )
        }
    }
}
