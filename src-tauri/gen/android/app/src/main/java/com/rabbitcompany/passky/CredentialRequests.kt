package com.rabbitcompany.passky

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.util.Base64
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.provider.CallingAppInfo
import androidx.credentials.provider.PendingIntentHandler
import app.tauri.plugin.JSObject
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

class CredentialFailure(val code: String) : Exception(code)

object CredentialRequests {
    private val hostname = Regex("^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$")
    private const val MAX_ASSET_LINKS = 512 * 1024

    private fun kind(activity: Activity): String? = activity.intent?.getStringExtra(PasskyCredentialService.EXTRA_CREDENTIAL)

    fun pending(activity: Activity): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE && kind(activity) != null

    fun read(activity: Activity): JSObject? {
        if (!pending(activity)) return null
        val intent = activity.intent

        val (kind, json, hash, info) = when (kind(activity)) {
            PasskyCredentialService.CREATE -> {
                val request = PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent) ?: return null
                val call = request.callingRequest as? CreatePublicKeyCredentialRequest ?: return null
                Quad("create", call.requestJson, call.clientDataHash, request.callingAppInfo)
            }
            PasskyCredentialService.GET -> {
                val request = PendingIntentHandler.retrieveProviderGetCredentialRequest(intent) ?: return null
                val option = request.credentialOptions.filterIsInstance<GetPublicKeyCredentialOption>().firstOrNull() ?: return null
                Quad("get", option.requestJson, option.clientDataHash, request.callingAppInfo)
            }
            else -> return null
        }

        val answer = JSObject()
        answer.put("kind", kind)
        answer.put("requestJson", json)
        answer.put("clientDataHash", hash?.let { encode(it) })
        val browser = browserOrigin(activity, info)
        if (browser != null) {
            answer.put("origin", browser)
            return answer
        }

        val rpId = rpIdOf(kind, json) ?: throw CredentialFailure("invalid-request")
        val certificates = certificates(info)
        if (certificates.isEmpty() || !appBelongsToSite(rpId, info.packageName, certificates.map { fingerprint(it) })) throw CredentialFailure("app-not-verified")
        answer.put("origin", "android:apk-key-hash:" + encode(MessageDigest.getInstance("SHA-256").digest(certificates.first())))
        answer.put("rpId", rpId)
        answer.put("app", info.packageName)
        return answer
    }

    private data class Quad(val kind: String, val json: String, val hash: ByteArray?, val info: CallingAppInfo)

    private fun browserOrigin(activity: Activity, info: CallingAppInfo): String? {
        val allowlist = activity.resources.openRawResource(R.raw.privileged_browsers).bufferedReader().use { it.readText() }
        return try {
            info.getOrigin(allowlist)?.trimEnd('/')
        } catch (error: IllegalStateException) {
            null
        }
    }

    private fun certificates(info: CallingAppInfo): List<ByteArray> {
        val signing = info.signingInfo
        val signatures = if (signing.hasMultipleSigners()) signing.apkContentsSigners else signing.signingCertificateHistory
        return signatures.orEmpty().map { it.toByteArray() }
    }

    private fun fingerprint(certificate: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(certificate).joinToString(":") { "%02X".format(it) }

    private fun rpIdOf(kind: String, json: String): String? {
        val options = JSONObject(json)
        val id = (if (kind == "create") options.optJSONObject("rp")?.optString("id") else options.optString("rpId"))?.lowercase()
        return id?.takeIf { hostname.matches(it) }
    }

    private fun appBelongsToSite(rpId: String, packageName: String, fingerprints: List<String>): Boolean {
        val connection = URL("https://$rpId/.well-known/assetlinks.json").openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 5000
        connection.readTimeout = 5000
        return try {
            if (connection.responseCode != 200) return false
            val bytes = connection.inputStream.use { stream ->
                val buffer = java.io.ByteArrayOutputStream()
                val chunk = ByteArray(8192)
                while (true) {
                    val read = stream.read(chunk)
                    if (read < 0) break
                    buffer.write(chunk, 0, read)
                    if (buffer.size() > MAX_ASSET_LINKS) return false
                }
                buffer.toByteArray()
            }
            val statements = JSONArray(String(bytes, Charsets.UTF_8))
            (0 until statements.length()).any { index ->
                val statement = statements.optJSONObject(index) ?: return@any false
                val relations = statement.optJSONArray("relation") ?: return@any false
                val allowed = (0 until relations.length()).any { relations.optString(it) in setOf("delegate_permission/common.get_login_creds", "delegate_permission/common.handle_all_urls") }
                val target = statement.optJSONObject("target") ?: return@any false
                val prints = target.optJSONArray("sha256_cert_fingerprints") ?: return@any false
                allowed && target.optString("namespace") == "android_app" && target.optString("package_name") == packageName &&
                    (0 until prints.length()).any { prints.optString(it).uppercase() in fingerprints }
            }
        } catch (error: Exception) {
            false
        } finally {
            connection.disconnect()
        }
    }

    fun finish(activity: Activity, json: String) {
        val result = Intent()
        if (kind(activity) == PasskyCredentialService.CREATE) PendingIntentHandler.setCreateCredentialResponse(result, CreatePublicKeyCredentialResponse(json))
        else PendingIntentHandler.setGetCredentialResponse(result, GetCredentialResponse(PublicKeyCredential(json)))
        ProxyActivity.finishWith(activity, Activity.RESULT_OK, result)
    }

    fun cancel(activity: Activity, name: String) {
        val result = Intent()
        if (kind(activity) == PasskyCredentialService.CREATE) {
            PendingIntentHandler.setCreateCredentialException(result, if (name == "InvalidStateError") CreatePublicKeyCredentialDomException(InvalidStateError(), "This passkey already exists") else CreateCredentialCancellationException())
        } else {
            PendingIntentHandler.setGetCredentialException(result, GetCredentialCancellationException())
        }
        ProxyActivity.finishWith(activity, Activity.RESULT_OK, result)
    }

    private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
}
