package com.stitchflow.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import zxingcpp.BarcodeReader
import zxingcpp.BarcodeReader.Format
import java.io.File
import kotlin.math.max
import kotlin.math.min

class StitchFlowBarcodeModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "StitchFlowBarcode"

  private val supportedFormats = setOf(
    Format.MICRO_QR_CODE,
    Format.DATA_BAR,
    Format.DATA_BAR_EXPANDED,
    Format.QR_CODE,
    Format.DATA_MATRIX,
    Format.AZTEC,
    Format.PDF_417,
    Format.CODE_128,
    Format.CODE_39,
    Format.CODE_93,
    Format.ITF,
    Format.EAN_13,
    Format.EAN_8,
    Format.UPC_A,
    Format.UPC_E,
    Format.CODABAR
  )

  private val reader: BarcodeReader by lazy {
    BarcodeReader().apply {
      options.formats = supportedFormats
      options.tryHarder = true
      options.tryRotate = true
      options.tryInvert = true
    }
  }

  private fun rotateIfNeeded(bitmap: Bitmap, filePath: String): Bitmap {
    val exif = ExifInterface(filePath)
    val orientation = exif.getAttributeInt(
      ExifInterface.TAG_ORIENTATION,
      ExifInterface.ORIENTATION_NORMAL
    )
    val degrees = when (orientation) {
      ExifInterface.ORIENTATION_ROTATE_90 -> 90f
      ExifInterface.ORIENTATION_ROTATE_180 -> 180f
      ExifInterface.ORIENTATION_ROTATE_270 -> 270f
      else -> 0f
    }
    if (degrees == 0f) return bitmap
    val matrix = Matrix().apply { postRotate(degrees) }
    val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
    if (rotated !== bitmap) bitmap.recycle()
    return rotated
  }

  private fun computeInSampleSize(width: Int, height: Int, maxDim: Int): Int {
    if (width <= 0 || height <= 0) return 1
    var sample = 1
    var w = width
    var h = height
    while (w / 2 >= maxDim || h / 2 >= maxDim) {
      w /= 2
      h /= 2
      sample *= 2
    }
    return sample
  }

  @ReactMethod
  fun getCapabilities(promise: Promise) {
    val map = Arguments.createMap().apply {
      putBoolean("available", true)
      putString("decoder", "zxing-cpp")
      putString("zxingVersion", "2.2.0")
      val list = Arguments.createArray()
      supportedFormats.forEach { list.pushString(it.name) }
      putArray("formats", list)
    }
    promise.resolve(map)
  }

  @ReactMethod
  fun decodeOrExtractRoi(uriString: String, includeRoi: Boolean, promise: Promise) {
    val startedNs = System.nanoTime()
    var bitmap: Bitmap? = null
    var cropBitmap: Bitmap? = null
    var fileToCleanup: File? = null
    try {
      val uri = Uri.parse(uriString)
      val path = uri.path ?: throw IllegalArgumentException("Invalid image URI")
      val file = File(path)
      if (path.contains(reactContext.cacheDir.absolutePath)) {
        fileToCleanup = file
      }
      if (!file.exists()) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "CAMERA_CAPTURE_FAILED")
          putString("reason", "Image file not found")
        })
        return
      }

      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(file.absolutePath, bounds)
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "CAMERA_CAPTURE_FAILED")
          putString("reason", "Invalid captured frame dimensions")
        })
        return
      }

      // Bounded 1280px max dimension keeps small/dense labels sharp while staying well below 4GB RAM heap limits
      val opts = BitmapFactory.Options().apply {
        inPreferredConfig = Bitmap.Config.ARGB_8888
        inSampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight, 1280)
      }
      val rawBitmap = BitmapFactory.decodeFile(file.absolutePath, opts)
      if (rawBitmap == null) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "CAMERA_CAPTURE_FAILED")
          putString("reason", "Failed to decode bitmap")
        })
        return
      }
      bitmap = rotateIfNeeded(rawBitmap, file.absolutePath)

      val results = reader.read(bitmap)
      var match = results.firstOrNull { !it.text.isNullOrEmpty() }

      // Retry central ROI crop for small dense labels missed in full-frame pass
      if (match == null && bitmap.width >= 64 && bitmap.height >= 64) {
        val cw = max(32, (bitmap.width * 0.60).toInt())
        val ch = max(32, (bitmap.height * 0.40).toInt())
        val cx = max(0, (bitmap.width - cw) / 2)
        val cy = max(0, (bitmap.height - ch) / 2)
        cropBitmap = Bitmap.createBitmap(bitmap, cx, cy, cw, ch)
        match = reader.read(cropBitmap).firstOrNull { !it.text.isNullOrEmpty() }
      }

      val durationMs = ((System.nanoTime() - startedNs) / 1_000_000L).toInt()
      val map = Arguments.createMap()
      map.putInt("processingDurationMs", durationMs)

      if (match != null && !match.text.isNullOrEmpty()) {
        map.putBoolean("decoded", true)
        map.putString("text", match.text)
        map.putString("format", match.format.name)
        map.putString("decoder", "zxing-cpp")
        promise.resolve(map)
        return
      }

      map.putBoolean("decoded", false)
      map.putString("decoder", "zxing-cpp")

      if (includeRoi) {
        val bw = bitmap.width
        val bh = bitmap.height
        val roiX = (bw * 0.075).toInt()
        val roiY = (bh * 0.275).toInt()
        val roiW = min(720, max(1, (bw * 0.85).toInt()))
        val roiH = min(240, max(1, (bh * 0.45).toInt()))
        val clampedW = min(roiW, bw - roiX)
        val clampedH = min(roiH, bh - roiY)
        if (clampedW > 8 && clampedH > 8) {
          val pixels = IntArray(clampedW * clampedH)
          bitmap.getPixels(pixels, 0, clampedW, roiX, roiY, clampedW, clampedH)
          val gray = ByteArray(clampedW * clampedH)
          for (i in pixels.indices) {
            val px = pixels[i]
            val r = (px shr 16) and 0xFF
            val g = (px shr 8) and 0xFF
            val b = px and 0xFF
            gray[i] = ((299 * r + 587 * g + 114 * b) / 1000).toByte()
          }
          map.putString("roiGrayscaleBase64", Base64.encodeToString(gray, Base64.NO_WRAP))
          map.putInt("roiWidth", clampedW)
          map.putInt("roiHeight", clampedH)
        }
      }

      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("E_BARCODE_DECODE", e.message, e)
    } finally {
      cropBitmap?.recycle()
      bitmap?.recycle()
      fileToCleanup?.let {
        try {
          if (it.exists()) it.delete()
        } catch (_: Exception) {}
      }
    }
  }

  @ReactMethod
  fun decodeImageFile(uriString: String, promise: Promise) {
    decodeOrExtractRoi(uriString, false, promise)
  }
}
