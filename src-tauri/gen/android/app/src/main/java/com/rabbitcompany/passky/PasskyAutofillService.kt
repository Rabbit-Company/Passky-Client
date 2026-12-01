package com.rabbitcompany.passky

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.content.Intent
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

class LoginFields(val username: AutofillId?, val password: AutofillId?, val webDomain: String?)

object LoginFieldFinder {
    private val usernameWords = Regex("user|login|email|e-mail|account|identifier", RegexOption.IGNORE_CASE)
    private val passwordWords = Regex("pass|pwd|secret", RegexOption.IGNORE_CASE)

    fun find(structure: AssistStructure): LoginFields {
        var username: AutofillId? = null
        var password: AutofillId? = null
        var domain: String? = null

        fun visit(node: AssistStructure.ViewNode) {
            if (domain == null && !node.webDomain.isNullOrBlank()) domain = node.webDomain
            val id = node.autofillId
            if (id != null && node.autofillType == View.AUTOFILL_TYPE_TEXT && node.visibility == View.VISIBLE) {
                val hints = node.autofillHints.orEmpty().joinToString(" ")
                val words = listOfNotNull(hints, node.idEntry, node.hint, node.htmlInfo?.attributes?.joinToString(" ") { "${it.first}=${it.second}" }).joinToString(" ")
                val variation = node.inputType and InputType.TYPE_MASK_VARIATION
                val passwordType = variation == InputType.TYPE_TEXT_VARIATION_PASSWORD || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                when {
                    password == null && (passwordType || hints.contains(View.AUTOFILL_HINT_PASSWORD, true) || passwordWords.containsMatchIn(words)) -> password = id
                    username == null && password == null && (hints.contains(View.AUTOFILL_HINT_USERNAME, true) || hints.contains(View.AUTOFILL_HINT_EMAIL_ADDRESS, true) || usernameWords.containsMatchIn(words)) -> username = id
                }
            }
            for (index in 0 until node.childCount) visit(node.getChildAt(index))
        }

        for (index in 0 until structure.windowNodeCount) visit(structure.getWindowNodeAt(index).rootViewNode)
        return LoginFields(username, password, domain)
    }
}

class PasskyAutofillService : AutofillService() {
    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        val structure = request.fillContexts.lastOrNull()?.structure ?: return callback.onSuccess(null)
        val app = structure.activityComponent.packageName
        val fields = LoginFieldFinder.find(structure)
        val ids = listOfNotNull(fields.username, fields.password)
        if (ids.isEmpty() || app == packageName) return callback.onSuccess(null)

        val intent = Intent(this, ProxyActivity::class.java)
            .putExtra(EXTRA_AUTOFILL, true)
            .putExtra(EXTRA_PACKAGE, app)
            .putExtra(EXTRA_DOMAIN, fields.webDomain)
            .putExtra(EXTRA_USERNAME_ID, fields.username)
            .putExtra(EXTRA_PASSWORD_ID, fields.password)
        val sender = PendingIntent.getActivity(this, request.id, intent, PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_MUTABLE).intentSender
        val presentation = RemoteViews(packageName, R.layout.autofill_suggestion).apply {
            setTextViewText(R.id.autofill_subtitle, fields.webDomain ?: getString(R.string.autofill_unlock))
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
        const val EXTRA_DOMAIN = "passky.autofill.domain"
        const val EXTRA_USERNAME_ID = "passky.autofill.username"
        const val EXTRA_PASSWORD_ID = "passky.autofill.password"
    }
}
