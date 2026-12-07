package com.stitchflow.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Matrix
import android.graphics.Rect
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
import zxingcpp.BarcodeReader.Result
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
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

  @Volatile
  private var readerInitError: String? = null

  private val reader: BarcodeReader? by lazy {
    try {
      BarcodeReader().apply {
        options.formats = supportedFormats
        options.tryHarder = true
        options.tryRotate = true
        options.tryInvert = true
        options.tryDownscale = true
      }
    } catch (t: Throwable) {
      readerInitError = t.message ?: t.javaClass.simpleName
      null
    }
  }

  private fun openUriBytes(uri: Uri): Pair<ByteArray?, File?> {
    val scheme = uri.scheme?.lowercase()
    if (scheme == null || scheme == "file") {
      val path = uri.path ?: return Pair(null, null)
      val file = File(path)
      val cleanup = if (path.contains(reactContext.cacheDir.absolutePath)) file else null
      if (!file.exists() || !file.canRead()) {
        return Pair(null, cleanup)
      }
      return Pair(file.readBytes(), cleanup)
    }

    val input: InputStream? = reactContext.contentResolver.openInputStream(uri)
    input?.use { stream ->
      val buf = ByteArrayOutputStream()
      stream.copyTo(buf)
      return Pair(buf.toByteArray(), null)
    }
    return Pair(null, null)
  }

  private fun readExifDegrees(bytes: ByteArray): Float {
    return try {
      bytes.inputStream().use { stream ->
        val exif = ExifInterface(stream)
        when (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
          ExifInterface.ORIENTATION_ROTATE_90 -> 90f
          ExifInterface.ORIENTATION_ROTATE_180 -> 180f
          ExifInterface.ORIENTATION_ROTATE_270 -> 270f
          else -> 0f
        }
      }
    } catch (_: Exception) {
      0f
    }
  }

  private fun rotateBitmap(bitmap: Bitmap, degrees: Float): Bitmap {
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

  /**
   * Map a normalized rectangle in post-EXIF-rotation image coordinates back to
   * pre-rotation raw sensor image coordinates for BitmapRegionDecoder.
   */
  private fun unrotateNormalizedRect(
    left: Double,
    top: Double,
    right: Double,
    bottom: Double,
    degrees: Float
  ): DoubleArray {
    return when (degrees.toInt()) {
      90 -> doubleArrayOf(top, 1.0 - right, bottom, 1.0 - left)
      180 -> doubleArrayOf(1.0 - right, 1.0 - bottom, 1.0 - left, 1.0 - top)
      270 -> doubleArrayOf(1.0 - bottom, left, 1.0 - top, right)
      else -> doubleArrayOf(left, top, right, bottom)
    }
  }

  /**
   * Contrast-stretched grayscale enhancement for low-contrast or small MicroQR symbols.
   */
  private fun buildContrastEnhancedBitmap(src: Bitmap): Bitmap {
    val w = src.width
    val h = src.height
    val pixels = IntArray(w * h)
    src.getPixels(pixels, 0, w, 0, 0, w, h)

    var minL = 255
    var maxL = 0
    val lum = IntArray(pixels.size)
    for (i in pixels.indices) {
      val px = pixels[i]
      val r = (px shr 16) and 0xFF
      val g = (px shr 8) and 0xFF
      val b = px and 0xFF
      val y = (299 * r + 587 * g + 114 * b) / 1000
      lum[i] = y
      if (y < minL) minL = y
      if (y > maxL) maxL = y
    }

    val range = max(1, maxL - minL)
    val outPixels = IntArray(pixels.size)
    for (i in lum.indices) {
      val stretched = if (range < 240) ((lum[i] - minL) * 255) / range else lum[i]
      val c = stretched.coerceIn(0, 255)
      outPixels[i] = (0xFF shl 24) or (c shl 16) or (c shl 8) or c
    }
    return Bitmap.createBitmap(outPixels, w, h, Bitmap.Config.ARGB_8888)
  }

  private fun evaluateResultAgainstOriginalRoi(
    result: Result,
    origRect: Rect
  ): String {
    val pos = result.position ?: return "INVALID"
    val pts = listOf(pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft)
    if (pts.all { it.x >= origRect.left && it.x <= origRect.right && it.y >= origRect.top && it.y <= origRect.bottom }) {
      return "INSIDE"
    }
    val minX = pts.minOf { it.x }
    val maxX = pts.maxOf { it.x }
    val minY = pts.minOf { it.y }
    val maxY = pts.maxOf { it.y }
    val intersects = minX < origRect.right && maxX > origRect.left && minY < origRect.bottom && maxY > origRect.top
    return if (intersects) "PARTIAL" else "OUTSIDE"
  }

  @ReactMethod
  fun getCapabilities(promise: Promise) {
    val activeReader = reader
    if (activeReader == null) {
      val map = Arguments.createMap().apply {
        putBoolean("available", false)
        putString("decoder", "zxing-cpp")
        putString("zxingVersion", "2.2.0")
        putString("errorCode", "NATIVE_DECODER_INITIALIZATION_FAILED")
        putString("reason", readerInitError ?: "Failed to initialize ZXing-C++ reader")
        putArray("formats", Arguments.createArray())
      }
      promise.resolve(map)
      return
    }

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
  fun decodeOrExtractRoi(
    uriString: String,
    includeRoi: Boolean,
    roiLeft: Double,
    roiTop: Double,
    roiWidth: Double,
    roiHeight: Double,
    scannerMode: String,
    promise: Promise
  ) {
    val startedNs = System.nanoTime()
    var roiBitmap: Bitmap? = null
    var enhancedBitmap: Bitmap? = null
    var fileToCleanup: File? = null

    try {
      val activeReader = reader
      if (activeReader == null) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "NATIVE_DECODER_INITIALIZATION_FAILED")
          putString("reason", readerInitError ?: "ZXing-C++ native reader failed to initialize")
        })
        return
      }

      if (uriString.isBlank()) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "IMAGE_FILE_UNREADABLE")
          putString("reason", "Empty image URI")
        })
        return
      }

      val uri = Uri.parse(uriString)
      val (bytes, cleanup) = openUriBytes(uri)
      fileToCleanup = cleanup

      if (bytes == null || bytes.isEmpty()) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "IMAGE_FILE_UNREADABLE")
          putString("reason", "Captured image file could not be read")
        })
        return
      }

      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "INVALID_IMAGE_DIMENSIONS")
          putString("reason", "Invalid captured frame dimensions")
        })
        return
      }

      if (roiWidth <= 0.0 || roiHeight <= 0.0) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "ROI_EXTRACTION_FAILED")
          putString("reason", "Invalid ROI bounds")
        })
        return
      }

      val degrees = readExifDegrees(bytes)
      val normL = roiLeft.coerceIn(0.0, 0.99)
      val normT = roiTop.coerceIn(0.0, 0.99)
      val normR = (normL + roiWidth).coerceIn(normL + 0.01, 1.0)
      val normB = (normT + roiHeight).coerceIn(normT + 0.01, 1.0)

      // 6% quiet-zone padding for decoding without expanding the accepted ROI
      val padW = max(0.02, (normR - normL) * 0.06)
      val padH = max(0.02, (normB - normT) * 0.06)
      val decL = (normL - padW).coerceIn(0.0, 1.0)
      val decT = (normT - padH).coerceIn(0.0, 1.0)
      val decR = (normR + padW).coerceIn(decL + 0.01, 1.0)
      val decB = (normB + padH).coerceIn(decT + 0.01, 1.0)

      val rawNorm = unrotateNormalizedRect(decL, decT, decR, decB, degrees)
      val regionRect = Rect(
        (rawNorm[0] * bounds.outWidth).toInt().coerceIn(0, bounds.outWidth - 1),
        (rawNorm[1] * bounds.outHeight).toInt().coerceIn(0, bounds.outHeight - 1),
        (rawNorm[2] * bounds.outWidth).toInt().coerceIn(1, bounds.outWidth),
        (rawNorm[3] * bounds.outHeight).toInt().coerceIn(1, bounds.outHeight)
      )

      if (regionRect.width() < 16 || regionRect.height() < 16) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "ROI_EXTRACTION_FAILED")
          putString("reason", "Extracted ROI region is too small")
        })
        return
      }

      val regionDecoder = BitmapRegionDecoder.newInstance(bytes, 0, bytes.size, false)
      val cropOpts = BitmapFactory.Options().apply {
        inPreferredConfig = Bitmap.Config.ARGB_8888
        // Keep MicroQR modules crisp: only downsample ROI if ROI itself exceeds 1600px
        inSampleSize = computeInSampleSize(regionRect.width(), regionRect.height(), 1600)
      }
      val rawCrop = regionDecoder?.decodeRegion(regionRect, cropOpts)
      regionDecoder?.recycle()

      if (rawCrop == null) {
        promise.resolve(Arguments.createMap().apply {
          putBoolean("decoded", false)
          putString("errorCode", "ROI_EXTRACTION_FAILED")
          putString("reason", "Failed to extract ROI bitmap region")
        })
        return
      }

      roiBitmap = rotateBitmap(rawCrop, degrees)

      // Compute original unpadded ROI inside roiBitmap coordinates
      val decSpanX = max(0.001, decR - decL)
      val decSpanY = max(0.001, decB - decT)
      val origInCrop = Rect(
        (((normL - decL) / decSpanX) * roiBitmap.width).toInt().coerceIn(0, roiBitmap.width - 1),
        (((normT - decT) / decSpanY) * roiBitmap.height).toInt().coerceIn(0, roiBitmap.height - 1),
        (((normR - decL) / decSpanX) * roiBitmap.width).toInt().coerceIn(1, roiBitmap.width),
        (((normB - decT) / decSpanY) * roiBitmap.height).toInt().coerceIn(1, roiBitmap.height)
      )

      var results = activeReader.read(roiBitmap).filter { !it.text.isNullOrEmpty() }
      if (results.isEmpty()) {
        enhancedBitmap = buildContrastEnhancedBitmap(roiBitmap)
        results = activeReader.read(enhancedBitmap).filter { !it.text.isNullOrEmpty() }
      }

      val insideMatches = mutableListOf<Result>()
      var partialCount = 0
      for (res in results) {
        when (evaluateResultAgainstOriginalRoi(res, origInCrop)) {
          "INSIDE" -> insideMatches.add(res)
          "PARTIAL" -> partialCount += 1
        }
      }

      val durationMs = ((System.nanoTime() - startedNs) / 1_000_000L).toInt()
      val map = Arguments.createMap()
      map.putInt("processingDurationMs", durationMs)
      map.putString("decoder", "zxing-cpp")

      if (insideMatches.size >= 2) {
        map.putBoolean("decoded", false)
        map.putString("errorCode", "MULTIPLE_BARCODES_IN_ROI")
        map.putInt("candidateCount", insideMatches.size)
        map.putString("reason", "Position only one barcode inside the frame.")
        promise.resolve(map)
        return
      }

      if (insideMatches.size == 1) {
        val match = insideMatches[0]
        map.putBoolean("decoded", true)
        map.putString("text", match.text)
        map.putString("format", match.format.name)
        val pos = match.position
        if (pos != null) {
          val pts = listOf(pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft)
          val cornersArr = Arguments.createArray()
          pts.forEach { p ->
            cornersArr.pushMap(Arguments.createMap().apply {
              putDouble("x", p.x.toDouble())
              putDouble("y", p.y.toDouble())
            })
          }
          map.putArray("cornerPoints", cornersArr)
        }
        promise.resolve(map)
        return
      }

      if (partialCount > 0) {
        map.putBoolean("decoded", false)
        map.putString("errorCode", "BARCODE_PARTIALLY_INSIDE_ROI")
        map.putString("reason", "Center the entire barcode inside the frame.")
        promise.resolve(map)
        return
      }

      map.putBoolean("decoded", false)
      map.putString(
        "errorCode",
        if (scannerMode == "2d") "MICRO_QR_NOT_DETECTED" else "BARCODE_NOT_DETECTED"
      )

      if (includeRoi) {
        val bw = roiBitmap.width
        val bh = roiBitmap.height
        val targetW = min(720, max(1, bw))
        val targetH = min(240, max(1, bh))
        val scaled = if (bw != targetW || bh != targetH) {
          Bitmap.createScaledBitmap(roiBitmap, targetW, targetH, true)
        } else {
          roiBitmap
        }
        val pixels = IntArray(targetW * targetH)
        scaled.getPixels(pixels, 0, targetW, 0, 0, targetW, targetH)
        if (scaled !== roiBitmap) scaled.recycle()
        val gray = ByteArray(targetW * targetH)
        for (i in pixels.indices) {
          val px = pixels[i]
          val r = (px shr 16) and 0xFF
          val g = (px shr 8) and 0xFF
          val b = px and 0xFF
          gray[i] = ((299 * r + 587 * g + 114 * b) / 1000).toByte()
        }
        map.putString("roiGrayscaleBase64", Base64.encodeToString(gray, Base64.NO_WRAP))
        map.putInt("roiWidth", targetW)
        map.putInt("roiHeight", targetH)
      }

      promise.resolve(map)
    } catch (e: Throwable) {
      val durationMs = ((System.nanoTime() - startedNs) / 1_000_000L).toInt()
      val isInitErr = e is UnsatisfiedLinkError || e is NoClassDefFoundError
      promise.resolve(Arguments.createMap().apply {
        putBoolean("decoded", false)
        putInt("processingDurationMs", durationMs)
        putString("decoder", "zxing-cpp")
        putString(
          "errorCode",
          if (isInitErr) "NATIVE_DECODER_INITIALIZATION_FAILED" else "NATIVE_DECODER_FAILED"
        )
        putString("reason", e.message ?: e.javaClass.simpleName)
      })
    } finally {
      enhancedBitmap?.recycle()
      roiBitmap?.recycle()
      fileToCleanup?.let {
        try {
          if (it.exists()) it.delete()
        } catch (_: Exception) {}
      }
    }
  }

  @ReactMethod
  fun decodeImageFile(uriString: String, promise: Promise) {
    decodeOrExtractRoi(uriString, false, 0.1, 0.25, 0.8, 0.5, "auto", promise)
  }
}
