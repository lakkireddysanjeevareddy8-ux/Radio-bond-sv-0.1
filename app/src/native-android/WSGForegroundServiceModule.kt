package com.sanjuamazing.app

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise

/**
 * WSGForegroundServiceModule
 * 
 * Bridges React Native BluetoothService to the native Android connectedDevice
 * foreground service lifecycle.
 */
class WSGForegroundServiceModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "WSGForegroundService"

    @ReactMethod
    fun startService(deviceName: String, statusText: String, promise: Promise) {
        try {
            WSGConnectedDeviceService.startService(reactContext, deviceName, statusText)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("START_SERVICE_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun updateStatus(deviceName: String, statusText: String, isConnected: Boolean, promise: Promise) {
        try {
            WSGConnectedDeviceService.updateService(reactContext, deviceName, statusText, isConnected)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("UPDATE_SERVICE_FAILED", e.message, e)
        }
    }

    @ReactMethod
    fun stopService(promise: Promise) {
        try {
            WSGConnectedDeviceService.stopService(reactContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("STOP_SERVICE_FAILED", e.message, e)
        }
    }
}
