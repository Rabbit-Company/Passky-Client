package com.rabbitcompany.passky

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.content.Intent
import android.content.pm.PackageManager
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.text.InputType
import android.view.View
import android.view.autofill.AutofillId
import android.widget.RemoteViews
import org.json.JSONObject

class LoginFields(val username: AutofillId?, val password: AutofillId?, val webDomain: String?, val webScheme: String?, val asksEmail: Boolean)

object LoginFieldFinder {
    private val usernameWords = Regex("user|login|email|e-mail|account|identifier", RegexOption.IGNORE_CASE)
    private val emailWords = Regex("e.?mail", RegexOption.IGNORE_CASE)
    private val eitherWords = Regex("user(?!.?e.?mail)", RegexOption.IGNORE_CASE)
    private val passwordWords = Regex("pass|pwd|secret", RegexOption.IGNORE_CASE)
    private data class Field(val id: AutofillId, val domain: String?, val scheme: String?, val focused: Boolean, val email: Boolean = false)

    fun find(structure: AssistStructure): LoginFields {
        val usernames = mutableListOf<Field>()
        val passwords = mutableListOf<Field>()

        fun visit(node: AssistStructure.ViewNode, parentDomain: String? = null, parentScheme: String? = null) {
            val newDomain = node.webDomain?.takeIf { it.isNotBlank() }
            val domain = newDomain ?: parentDomain
            val scheme = node.webScheme?.takeIf { it.isNotBlank() } ?: if (newDomain == null) parentScheme else null
            val id = node.autofillId
            if (id != null && node.autofillType == View.AUTOFILL_TYPE_TEXT && node.visibility == View.VISIBLE) {
                val hints = node.autofillHints.orEmpty().joinToString(" ")
                val words = listOfNotNull(hints, node.idEntry, node.hint, node.htmlInfo?.attributes?.joinToString(" ") { "${it.first}=${it.second}" }).joinToString(" ")
                val variation = node.inputType and InputType.TYPE_MASK_VARIATION
                val passwordType = variation == InputType.TYPE_TEXT_VARIATION_PASSWORD || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                when {
                    passwordType || hints.contains(View.AUTOFILL_HINT_PASSWORD, true) || passwordWords.containsMatchIn(words) -> passwords.add(Field(id, domain, scheme, node.isFocused))
                    hints.contains(View.AUTOFILL_HINT_USERNAME, true) || hints.contains(View.AUTOFILL_HINT_EMAIL_ADDRESS, true) || usernameWords.containsMatchIn(words) -> {
                        // "Username or email" takes either, and gets the username.
                        val emailType = variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS || variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS
                        val email = emailType || hints.contains(View.AUTOFILL_HINT_EMAIL_ADDRESS, true) || (emailWords.containsMatchIn(words) && !eitherWords.containsMatchIn(words))
                        usernames.add(Field(id, domain, scheme, node.isFocused, email))
                    }
                }
            }
            for (index in 0 until node.childCount) visit(node.getChildAt(index), domain, scheme)
        }

        for (index in 0 until structure.windowNodeCount) visit(structure.getWindowNodeAt(index).rootViewNode)
        val selected = (usernames + passwords).firstOrNull { it.focused } ?: passwords.firstOrNull() ?: usernames.firstOrNull()
        val matching = { field: Field -> field.domain == selected?.domain && field.scheme == selected?.scheme }
        val username = usernames.firstOrNull { it.focused && matching(it) } ?: usernames.firstOrNull(matching)
        return LoginFields(username?.id, passwords.firstOrNull(matching)?.id, selected?.domain, selected?.scheme, username?.email == true)
    }
}

class PasskyAutofillService : AutofillService() {
    private val trustedBrowsers: Map<String, List<ByteArray>> by lazy {
        runCatching {
            val json = resources.openRawResource(R.raw.privileged_browsers).bufferedReader().use { JSONObject(it.readText()) }
            val apps = json.getJSONArray("apps")
            val certificates = mutableMapOf<String, MutableList<ByteArray>>()
            for (index in 0 until apps.length()) {
                val info = apps.optJSONObject(index)?.optJSONObject("info") ?: continue
                val app = info.optString("package_name")
                val signatures = info.optJSONArray("signatures") ?: continue
                for (signature in 0 until signatures.length()) {
                    val hex = signatures.optJSONObject(signature)?.optString("cert_fingerprint_sha256")?.replace(":", "") ?: continue
                    if (hex.length != 64 || !hex.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }) continue
                    certificates.getOrPut(app) { mutableListOf() }.add(ByteArray(32) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() })
                }
            }
            certificates.mapValues { it.value.toList() }
        }.getOrDefault(emptyMap())
    }

    private fun trustedBrowser(app: String): Boolean = try {
        trustedBrowsers[app]?.any { packageManager.hasSigningCertificate(app, it, PackageManager.CERT_INPUT_SHA256) } == true
    } catch (error: Exception) {
        false
    }

    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        val structure = request.fillContexts.lastOrNull()?.structure ?: return callback.onSuccess(null)
        val app = structure.activityComponent.packageName
        val label = try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(app, 0)).toString().ifBlank { app }
        } catch (error: Exception) {
            app
        }
        val fields = LoginFieldFinder.find(structure)
        val ids = listOfNotNull(fields.username, fields.password)
        if (ids.isEmpty() || app == packageName) return callback.onSuccess(null)
        val domain = fields.webDomain?.takeIf { fields.webScheme.equals("https", true) && trustedBrowser(app) }

        val intent = Intent(this, ProxyActivity::class.java)
            .putExtra(EXTRA_AUTOFILL, true)
            .putExtra(EXTRA_PACKAGE, app)
            .putExtra(EXTRA_LABEL, label)
            .putExtra(EXTRA_DOMAIN, domain)
            .putExtra(EXTRA_USERNAME_ID, fields.username)
            .putExtra(EXTRA_ASKS_EMAIL, fields.asksEmail)
            .putExtra(EXTRA_PASSWORD_ID, fields.password)
        val sender = PendingIntent.getActivity(this, request.id, intent, PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_MUTABLE).intentSender
        val presentation = RemoteViews(packageName, R.layout.autofill_suggestion).apply {
            setTextViewText(R.id.autofill_subtitle, domain ?: label)
        }

        val dataset = android.service.autofill.Dataset.Builder(presentation).apply {
            for (id in ids) setValue(id, null)
            setAuthentication(sender)
        }.build()
        callback.onSuccess(FillResponse.Builder().addDataset(dataset).build())
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        callback.onSuccess()
    }

    companion object {
        const val EXTRA_AUTOFILL = "passky.autofill"
        const val EXTRA_PACKAGE = "passky.autofill.package"
        const val EXTRA_LABEL = "passky.autofill.label"
        const val EXTRA_DOMAIN = "passky.autofill.domain"
        const val EXTRA_ASKS_EMAIL = "passky.autofill.asks-email"
        const val EXTRA_USERNAME_ID = "passky.autofill.username"
        const val EXTRA_PASSWORD_ID = "passky.autofill.password"
    }
}
