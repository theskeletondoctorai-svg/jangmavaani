package dev.workers.theskeletondoctorai.jangamavaani

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : ComponentActivity() {
  companion object {
    private const val APP_HOST = "jangamavaani.theskeletondoctorai.workers.dev"
    private const val HOME_URL = "https://$APP_HOST/"
  }

  private lateinit var webView: WebView
  private var pendingWebPermission: PermissionRequest? = null
  private var filePathCallback: ValueCallback<Array<Uri>>? = null

  private val runtimePermissionLauncher =
    registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
      val req = pendingWebPermission
      pendingWebPermission = null
      if (req == null) return@registerForActivityResult

      val grantedResources = mutableListOf<String>()
      for (resource in req.resources) {
        when (resource) {
          PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
            if (results[Manifest.permission.RECORD_AUDIO] == true ||
              ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            ) {
              grantedResources.add(resource)
            }
          }
          PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
            if (results[Manifest.permission.CAMERA] == true ||
              ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
            ) {
              grantedResources.add(resource)
            }
          }
        }
      }
      if (grantedResources.isNotEmpty()) {
        req.grant(grantedResources.toTypedArray())
      } else {
        req.deny()
      }
    }

  private val filePickerLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val cb = filePathCallback
      filePathCallback = null
      if (cb == null) return@registerForActivityResult

      val data = result.data
      if (result.resultCode != RESULT_OK || data == null) {
        cb.onReceiveValue(null)
        return@registerForActivityResult
      }
      val clip = data.clipData
      if (clip != null && clip.itemCount > 0) {
        val uris = Array(clip.itemCount) { idx -> clip.getItemAt(idx).uri }
        cb.onReceiveValue(uris)
      } else if (data.data != null) {
        cb.onReceiveValue(arrayOf(data.data!!))
      } else {
        cb.onReceiveValue(null)
      }
    }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.parseColor("#06080B")),
      navigationBarStyle = SystemBarStyle.dark(Color.parseColor("#06080B")),
    )
    super.onCreate(savedInstanceState)

    val root = FrameLayout(this).apply {
      setBackgroundColor(Color.parseColor("#06080B"))
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    }

    webView = WebView(this).apply {
      setBackgroundColor(Color.parseColor("#06080B"))
      layoutParams = FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT
      )
      settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        allowFileAccess = true
        allowContentAccess = true
        mediaPlaybackRequiresUserGesture = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        useWideViewPort = true
        loadWithOverviewMode = true
        builtInZoomControls = false
        userAgentString = "$userAgentString JangamavaaniAndroid/1.0"
      }
    }

    CookieManager.getInstance().apply {
      setAcceptCookie(true)
      setAcceptThirdPartyCookies(webView, true)
    }

    webView.addJavascriptInterface(DownloadBridge(), "JangamavaaniAndroid")

    webView.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
        val uri = request?.url ?: return false
        val host = uri.host ?: return false
        if (host == APP_HOST && !uri.path.orEmpty().startsWith("/downloads/")) {
          return false
        }
        return try {
          startActivity(Intent(Intent.ACTION_VIEW, uri))
          true
        } catch (_: Exception) {
          false
        }
      }
    }

    webView.webChromeClient = object : WebChromeClient() {
      override fun onPermissionRequest(request: PermissionRequest?) {
        if (request == null) return
        val originHost = request.origin?.host
        if (originHost != APP_HOST) {
          request.deny()
          return
        }

        val needed = mutableListOf<String>()
        val alreadyGranted = mutableListOf<String>()
        for (resource in request.resources) {
          when (resource) {
            PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
              if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                alreadyGranted.add(resource)
              } else {
                needed.add(Manifest.permission.RECORD_AUDIO)
              }
            }
            PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
              if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                alreadyGranted.add(resource)
              } else {
                needed.add(Manifest.permission.CAMERA)
              }
            }
          }
        }

        if (needed.isEmpty()) {
          if (alreadyGranted.isNotEmpty()) {
            request.grant(alreadyGranted.toTypedArray())
          } else {
            request.deny()
          }
        } else {
          pendingWebPermission?.deny()
          pendingWebPermission = request
          runtimePermissionLauncher.launch(needed.distinct().toTypedArray())
        }
      }

      override fun onShowFileChooser(
        webView: WebView?,
        filePathCallback: ValueCallback<Array<Uri>>?,
        fileChooserParams: FileChooserParams?
      ): Boolean {
        this@MainActivity.filePathCallback?.onReceiveValue(null)
        this@MainActivity.filePathCallback = filePathCallback
        val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = "*/*"
        }
        return try {
          filePickerLauncher.launch(intent)
          true
        } catch (_: Exception) {
          this@MainActivity.filePathCallback = null
          false
        }
      }
    }

    webView.setDownloadListener { url, _, contentDisposition, mimeType, _ ->
      if (url.startsWith("data:image/")) {
        saveDataUrlImage(url, "jangamavaani-strip.png")
      } else if (url.startsWith("blob:")) {
        val safeUrl = url.replace("'", "\\'")
        val js = """
          (function() {
            fetch('$safeUrl').then(function(r) { return r.blob(); }).then(function(b) {
              var reader = new FileReader();
              reader.onloadend = function() {
                if (window.JangamavaaniAndroid && reader.result) {
                  window.JangamavaaniAndroid.saveBase64Image(reader.result, 'jangamavaani-strip.png');
                }
              };
              reader.readAsDataURL(b);
            });
          })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
      } else {
        try {
          startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: Exception) {
          Toast.makeText(this, "Cannot open download ($mimeType $contentDisposition)", Toast.LENGTH_SHORT).show()
        }
      }
    }

    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }

    root.addView(webView)
    setContentView(root)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (webView.canGoBack()) {
          webView.goBack()
        } else {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
        }
      }
    })

    if (savedInstanceState != null) {
      webView.restoreState(savedInstanceState)
    } else {
      webView.loadUrl(resolveStartUrl(intent))
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val url = resolveStartUrl(intent)
    if (url != HOME_URL) {
      webView.loadUrl(url)
    }
  }

  private fun resolveStartUrl(intent: Intent?): String {
    val data = intent?.data
    return if (data != null && data.host == APP_HOST) {
      data.toString()
    } else {
      HOME_URL
    }
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    webView.saveState(outState)
  }

  override fun onResume() {
    super.onResume()
    webView.onResume()
  }

  override fun onPause() {
    webView.onPause()
    CookieManager.getInstance().flush()
    super.onPause()
  }

  override fun onDestroy() {
    webView.destroy()
    super.onDestroy()
  }

  private fun saveDataUrlImage(dataUrl: String, fileName: String) {
    val comma = dataUrl.indexOf(',')
    if (comma <= 0) return
    val header = dataUrl.substring(0, comma)
    val mime = header.substringAfter("data:", "image/png").substringBefore(";")
    val raw = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT)

    runOnUiThread {
      try {
        val values = ContentValues().apply {
          put(MediaStore.Images.Media.DISPLAY_NAME, "${System.currentTimeMillis()}-$fileName")
          put(MediaStore.Images.Media.MIME_TYPE, mime)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Jangamavaani")
            put(MediaStore.Images.Media.IS_PENDING, 1)
          }
        }
        val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return@runOnUiThread
        contentResolver.openOutputStream(uri)?.use { it.write(raw) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          values.clear()
          values.put(MediaStore.Images.Media.IS_PENDING, 0)
          contentResolver.update(uri, values, null, null)
        }
        Toast.makeText(this, "Saved to Pictures/Jangamavaani", Toast.LENGTH_SHORT).show()
      } catch (_: Exception) {
        Toast.makeText(this, "Could not save image.", Toast.LENGTH_SHORT).show()
      }
    }
  }

  inner class DownloadBridge {
    @JavascriptInterface
    fun saveBase64Image(dataUrl: String, fileName: String) {
      saveDataUrlImage(dataUrl, fileName)
    }
  }
}
