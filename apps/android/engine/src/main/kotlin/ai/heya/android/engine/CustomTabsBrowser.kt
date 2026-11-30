package ai.heya.android.engine

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import ai.heya.android.contracts.*

internal class CustomTabsBrowser(private val context: Context) : BrowserLauncher {
    override fun open(authorizationUrl: String): Outcome<Unit> = try {
        require(java.net.URI(authorizationUrl).scheme == "https")
        val tab = CustomTabsIntent.Builder().build()
        tab.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        tab.launchUrl(context, Uri.parse(authorizationUrl))
        Outcome.Success(Unit)
    } catch (_: android.content.ActivityNotFoundException) {
        Outcome.Failed(Failure(FailureKind.INVALID, "browser-unavailable", null, Delivery.NOT_SENT))
    } catch (_: IllegalArgumentException) {
        Outcome.Failed(Failure(FailureKind.INVALID, "browser-url", null, Delivery.NOT_SENT))
    }
}
