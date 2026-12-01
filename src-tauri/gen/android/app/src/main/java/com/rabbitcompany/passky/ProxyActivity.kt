package com.rabbitcompany.passky

import android.app.Activity
import android.content.Intent
import android.os.Bundle

class ProxyActivity : Activity() {
    private var leftForPassky = false
    private var done = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return finish()

        waiting?.takeIf { it !== this }?.cancel()
        waiting = this
        startActivity(Intent(this, MainActivity::class.java).putExtras(intent.extras ?: Bundle()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    override fun onPause() {
        super.onPause()
        leftForPassky = true
    }

    override fun onResume() {
        super.onResume()
        if (leftForPassky && !done) cancel()
    }

    override fun onDestroy() {
        if (waiting === this) waiting = null
        super.onDestroy()
    }

    private fun complete(code: Int, data: Intent?) {
        if (done) return
        done = true
        if (waiting === this) waiting = null
        setResult(code, data)
        finish()
    }

    fun cancel() = complete(RESULT_CANCELED, null)

    companion object {
        private var waiting: ProxyActivity? = null

        fun finishWith(main: Activity, code: Int, data: Intent?) {
            waiting?.complete(code, data)
            main.intent = Intent(main, MainActivity::class.java)
            main.moveTaskToBack(true)
            (main as? MainActivity)?.reloadWhenShown()
        }
    }
}
