package com.rabbitcompany.passky

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.view.View
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.fragment.app.FragmentActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class BarsArgs {
    var dark: Boolean = false
    var color: String = "#ffffff"
}

@InvokeArg
class SaveFileArgs {
    var name: String = "passky.txt"
    var mimeType: String = "text/plain"
    var content: String = ""
}

@InvokeArg
class SealArgs {
    var text: String = ""
}

@InvokeArg
class OpenArgs {
    var sealed: String = ""
    var title: String = ""
    var cancel: String = ""
}

@InvokeArg
class AutofillArgs {
    var username: String = ""
    var password: String = ""
}

@InvokeArg
class CredentialArgs {
    var json: String = ""
    var name: String = ""
}

@TauriPlugin
class PasskyPlugin(private val activity: Activity) : Plugin(activity) {
    private var pendingFile: ByteArray? = null
    private val vault by lazy { BiometricVault(activity as FragmentActivity) }

    override fun load(webView: WebView) {
        val content = activity.findViewById<View>(android.R.id.content)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(content)
    }

    @Command
    fun setBars(invoke: Invoke) {
        val args = invoke.parseArgs(BarsArgs::class.java)
        activity.runOnUiThread {
            val color = Color.parseColor(args.color)
            activity.findViewById<View>(android.R.id.content).setBackgroundColor(color)
            activity.window.decorView.setBackgroundColor(color)
            WindowCompat.getInsetsController(activity.window, activity.window.decorView).apply {
                isAppearanceLightStatusBars = !args.dark
                isAppearanceLightNavigationBars = !args.dark
            }
            invoke.resolve()
        }
    }

    @Command
    fun moveToBack(invoke: Invoke) {
        activity.runOnUiThread {
            activity.moveTaskToBack(true)
            invoke.resolve()
        }
    }

    @Command
    fun saveFile(invoke: Invoke) {
        val args = invoke.parseArgs(SaveFileArgs::class.java)
        pendingFile = args.content.toByteArray(Charsets.UTF_8)
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(args.mimeType)
            .putExtra(Intent.EXTRA_TITLE, args.name)
        startActivityForResult(invoke, intent, "fileSaved")
    }

    @ActivityCallback
    fun fileSaved(invoke: Invoke, result: ActivityResult) {
        val data = pendingFile
        pendingFile = null
        val target = result.data?.data
        val answer = JSObject()

        if (result.resultCode != Activity.RESULT_OK || target == null || data == null) {
            answer.put("saved", false)
            return invoke.resolve(answer)
        }

        try {
            activity.contentResolver.openOutputStream(target, "wt")?.use { it.write(data) } ?: return invoke.reject("The file could not be opened")
            answer.put("saved", true)
            invoke.resolve(answer)
        } catch (error: Exception) {
            invoke.reject(error.message ?: "The file could not be saved")
        }
    }

    @Command
    fun biometricStatus(invoke: Invoke) {
        val (available, enrolled) = vault.status()
        invoke.resolve(JSObject().apply {
            put("available", available)
            put("enrolled", enrolled)
        })
    }

    @Command
    fun biometricSeal(invoke: Invoke) {
        val args = invoke.parseArgs(SealArgs::class.java)
        try {
            invoke.resolve(JSObject().apply { put("sealed", vault.seal(args.text)) })
        } catch (error: Exception) {
            invoke.reject("failed")
        }
    }

    @Command
    fun biometricOpen(invoke: Invoke) {
        val args = invoke.parseArgs(OpenArgs::class.java)
        vault.open(args.sealed, args.title.ifEmpty { activity.getString(R.string.biometric_title) }, args.cancel.ifEmpty { activity.getString(R.string.biometric_cancel) }) { result ->
            result.fold(
                { text -> invoke.resolve(JSObject().apply { put("text", text) }) },
                { error -> invoke.reject((error as? BiometricFailure)?.code ?: "failed") },
            )
        }
    }

    @Command
    fun biometricCancel(invoke: Invoke) {
        vault.cancel()
        invoke.resolve()
    }

    @Command
    fun biometricForget(invoke: Invoke) {
        vault.forget()
        invoke.resolve()
    }

    @Command
    fun autofillRequest(invoke: Invoke) {
        val intent = activity.intent
        val answer = JSObject()
        if (intent?.getBooleanExtra(PasskyAutofillService.EXTRA_AUTOFILL, false) == true) {
            answer.put("package", intent.getStringExtra(PasskyAutofillService.EXTRA_PACKAGE))
            answer.put("domain", intent.getStringExtra(PasskyAutofillService.EXTRA_DOMAIN))
        }
        invoke.resolve(answer)
    }

    @Command
    fun autofillFill(invoke: Invoke) {
        val args = invoke.parseArgs(AutofillArgs::class.java)
        val intent = activity.intent
        if (intent?.getBooleanExtra(PasskyAutofillService.EXTRA_AUTOFILL, false) != true) return invoke.reject("no-request")
        val username = intent.getParcelableExtra<android.view.autofill.AutofillId>(PasskyAutofillService.EXTRA_USERNAME_ID)
        val password = intent.getParcelableExtra<android.view.autofill.AutofillId>(PasskyAutofillService.EXTRA_PASSWORD_ID)
        if (username == null && password == null) return invoke.reject("no-fields")
        val presentation = android.widget.RemoteViews(activity.packageName, R.layout.autofill_suggestion).apply { setTextViewText(R.id.autofill_subtitle, args.username) }
        val dataset = android.service.autofill.Dataset.Builder(presentation).apply {
            if (username != null) setValue(username, android.view.autofill.AutofillValue.forText(args.username))
            if (password != null) setValue(password, android.view.autofill.AutofillValue.forText(args.password))
        }.build()
        val result = Intent().putExtra(android.view.autofill.AutofillManager.EXTRA_AUTHENTICATION_RESULT, dataset)
        activity.runOnUiThread {
            ProxyActivity.finishWith(activity, Activity.RESULT_OK, result)
            invoke.resolve()
        }
    }

    @Command
    fun credentialRequest(invoke: Invoke) {
        Thread {
            try {
                invoke.resolve(CredentialRequests.read(activity) ?: JSObject())
            } catch (failure: CredentialFailure) {
                invoke.reject(failure.code)
            } catch (error: Exception) {
                invoke.reject("invalid-request")
            }
        }.start()
    }

    @Command
    fun credentialFinish(invoke: Invoke) {
        val args = invoke.parseArgs(CredentialArgs::class.java)
        if (!CredentialRequests.pending(activity)) return invoke.reject("no-request")
        activity.runOnUiThread {
            CredentialRequests.finish(activity, args.json)
            invoke.resolve()
        }
    }

    @Command
    fun credentialCancel(invoke: Invoke) {
        val args = invoke.parseArgs(CredentialArgs::class.java)
        if (!CredentialRequests.pending(activity)) return invoke.reject("no-request")
        activity.runOnUiThread {
            CredentialRequests.cancel(activity, args.name)
            invoke.resolve()
        }
    }

    @Command
    fun autofillStatus(invoke: Invoke) {
        val manager = activity.getSystemService(android.view.autofill.AutofillManager::class.java)
        invoke.resolve(JSObject().apply { put("enabled", manager?.hasEnabledAutofillServices() == true) })
    }

    @Command
    fun autofillSetup(invoke: Invoke) {
        val manager = activity.getSystemService(android.view.autofill.AutofillManager::class.java)
        val enabled = manager?.hasEnabledAutofillServices() == true
        val intent = if (enabled && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            Intent("android.settings.CREDENTIAL_PROVIDER")
        } else {
            Intent(android.provider.Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE).setData(android.net.Uri.parse("package:${activity.packageName}"))
        }
        activity.runOnUiThread {
            try {
                activity.startActivity(intent)
                invoke.resolve()
            } catch (error: Exception) {
                invoke.reject("unavailable")
            }
        }
    }
}
