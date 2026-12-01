package com.rabbitcompany.passky

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import org.json.JSONObject
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

class BiometricFailure(val code: String) : Exception(code)

class BiometricVault(private val activity: FragmentActivity) {
    private val alias = "passky-biometric-unlock"
    private val oaep = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT)
    private var prompt: BiometricPrompt? = null

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    fun status(): Pair<Boolean, Boolean> = when (BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG)) {
        BiometricManager.BIOMETRIC_SUCCESS -> true to true
        BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> true to false
        else -> false to false
    }

    private fun publicKey(): PublicKey {
        val store = keyStore()
        val existing = store.getCertificate(alias)?.publicKey
        val key = existing ?: create()
        return KeyFactory.getInstance(key.algorithm).generatePublic(X509EncodedKeySpec(key.encoded))
    }

    private fun create(): PublicKey {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(3072)
            .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA1)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
            .apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
            }
            .build()
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore")
        generator.initialize(spec)
        return generator.generateKeyPair().public
    }

    fun seal(text: String): String {
        val secret = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val nonce = ByteArray(12).also { SecureRandom().nextBytes(it) }
        val wrap = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding").apply { init(Cipher.ENCRYPT_MODE, publicKey(), oaep) }
        val data = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, SecretKeySpec(secret, "AES"), GCMParameterSpec(128, nonce)) }
        val sealed = JSONObject()
            .put("key", encode(wrap.doFinal(secret)))
            .put("nonce", encode(nonce))
            .put("data", encode(data.doFinal(text.toByteArray(Charsets.UTF_8))))
        secret.fill(0)
        return sealed.toString()
    }

    fun open(sealed: String, title: String, cancel: String, done: (Result<String>) -> Unit) {
        val parts = try {
            JSONObject(sealed)
        } catch (error: Exception) {
            return done(Result.failure(BiometricFailure("failed")))
        }

        val unwrap = try {
            val key = keyStore().getKey(alias, null) as? PrivateKey ?: return done(Result.failure(BiometricFailure("invalidated")))
            Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding").apply { init(Cipher.DECRYPT_MODE, key, oaep) }
        } catch (error: KeyPermanentlyInvalidatedException) {
            forget()
            return done(Result.failure(BiometricFailure("invalidated")))
        } catch (error: Exception) {
            return done(Result.failure(BiometricFailure("failed")))
        }

        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prompt = null
                done(runCatching {
                    val cipher = result.cryptoObject?.cipher ?: throw BiometricFailure("failed")
                    val secret = cipher.doFinal(decode(parts.getString("key")))
                    val data = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, SecretKeySpec(secret, "AES"), GCMParameterSpec(128, decode(parts.getString("nonce")))) }
                    val text = String(data.doFinal(decode(parts.getString("data"))), Charsets.UTF_8)
                    secret.fill(0)
                    text
                }.recoverCatching { throw if (it is BiometricFailure) it else BiometricFailure("failed") })
            }

            override fun onAuthenticationError(code: Int, message: CharSequence) {
                prompt = null
                val reason = when (code) {
                    BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_NEGATIVE_BUTTON, BiometricPrompt.ERROR_CANCELED -> "cancelled"
                    BiometricPrompt.ERROR_LOCKOUT, BiometricPrompt.ERROR_LOCKOUT_PERMANENT -> "no-match"
                    BiometricPrompt.ERROR_TIMEOUT -> "timed-out"
                    BiometricPrompt.ERROR_NO_BIOMETRICS -> "no-fingerprints"
                    BiometricPrompt.ERROR_HW_UNAVAILABLE, BiometricPrompt.ERROR_HW_NOT_PRESENT -> "unavailable"
                    else -> "failed"
                }
                done(Result.failure(BiometricFailure(reason)))
            }
        }

        activity.runOnUiThread {
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setNegativeButtonText(cancel)
                .setAllowedAuthenticators(BIOMETRIC_STRONG)
                .setConfirmationRequired(false)
                .build()
            prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback).also {
                it.authenticate(info, BiometricPrompt.CryptoObject(unwrap))
            }
        }
    }

    fun cancel() {
        activity.runOnUiThread {
            prompt?.cancelAuthentication()
            prompt = null
        }
    }

    fun forget() {
        runCatching { keyStore().deleteEntry(alias) }
    }

    private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun decode(text: String): ByteArray = Base64.decode(text, Base64.NO_WRAP)
}
