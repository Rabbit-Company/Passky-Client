package com.rabbitcompany.passky

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import androidx.annotation.RequiresApi
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialUnsupportedException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.provider.BeginCreateCredentialRequest
import androidx.credentials.provider.BeginCreateCredentialResponse
import androidx.credentials.provider.BeginCreatePublicKeyCredentialRequest
import androidx.credentials.provider.BeginGetCredentialRequest
import androidx.credentials.provider.BeginGetCredentialResponse
import androidx.credentials.provider.BeginGetPublicKeyCredentialOption
import androidx.credentials.provider.CreateEntry
import androidx.credentials.provider.CredentialProviderService
import androidx.credentials.provider.ProviderClearCredentialStateRequest
import androidx.credentials.provider.PublicKeyCredentialEntry

@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class PasskyCredentialService : CredentialProviderService() {
    private var next = 0

    private fun pending(kind: String): PendingIntent {
        next += 1
        val intent = Intent(this, ProxyActivity::class.java).putExtra(EXTRA_CREDENTIAL, kind)
        return PendingIntent.getActivity(this, next, intent, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    override fun onBeginCreateCredentialRequest(request: BeginCreateCredentialRequest, cancellationSignal: CancellationSignal, callback: OutcomeReceiver<BeginCreateCredentialResponse, CreateCredentialException>) {
        if (request !is BeginCreatePublicKeyCredentialRequest) return callback.onError(CreateCredentialUnsupportedException("Passky only saves passkeys"))
        val entry = CreateEntry.Builder("Passky", pending(CREATE)).setDescription("Save the passkey in your Passky vault").build()
        callback.onResult(BeginCreateCredentialResponse.Builder().addCreateEntry(entry).build())
    }

    override fun onBeginGetCredentialRequest(request: BeginGetCredentialRequest, cancellationSignal: CancellationSignal, callback: OutcomeReceiver<BeginGetCredentialResponse, GetCredentialException>) {
        val response = BeginGetCredentialResponse.Builder()
        for (option in request.beginGetCredentialOptions.filterIsInstance<BeginGetPublicKeyCredentialOption>()) {
            response.addCredentialEntry(PublicKeyCredentialEntry.Builder(this, "Passky", pending(GET), option).setDisplayName("Use a passkey saved in Passky").build())
        }
        callback.onResult(response.build())
    }

    override fun onClearCredentialStateRequest(request: ProviderClearCredentialStateRequest, cancellationSignal: CancellationSignal, callback: OutcomeReceiver<Void?, ClearCredentialException>) {
        callback.onResult(null)
    }

    companion object {
        const val EXTRA_CREDENTIAL = "passky.credential"
        const val CREATE = "create"
        const val GET = "get"
    }
}
