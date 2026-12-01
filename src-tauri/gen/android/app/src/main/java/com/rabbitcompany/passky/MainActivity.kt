package com.rabbitcompany.passky

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private var reloadWhenShown = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    this.webView = webView
  }

  private fun asksPassky(intent: Intent?): Boolean =
    intent?.getBooleanExtra(PasskyAutofillService.EXTRA_AUTOFILL, false) == true || intent?.getStringExtra(PasskyCredentialService.EXTRA_CREDENTIAL) != null

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val wasAsking = asksPassky(this.intent)
    if (!asksPassky(intent) && !wasAsking) return
    setIntent(intent)
    reloadWhenShown = false
    reloadWebView()
  }

  fun reloadWebView() {
    runOnUiThread { webView?.reload() }
  }

  fun reloadWhenShown() {
    reloadWhenShown = true
  }

  override fun onResume() {
    super.onResume()
    if (!reloadWhenShown) return
    reloadWhenShown = false
    reloadWebView()
  }
}
