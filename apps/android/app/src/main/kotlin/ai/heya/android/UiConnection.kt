package ai.heya.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import ai.heya.android.contracts.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

/** Platform display bridge: an offline phone must not keep showing a cached Ready state.
 * It observes connectivity only; all dialing and retry policy remain with Connection. */
internal class UiConnection(context: Context, private val delegate: Connection) : Connection {
    private val manager = context.getSystemService(ConnectivityManager::class.java)
    private val online = MutableStateFlow(available())
    private val visible = MutableStateFlow(delegate.state.value)
    override val state = visible.asStateFlow()
    private var owner: CoroutineScope? = null
    private var registered = false
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { online.value = available() }
        override fun onLost(network: Network) { online.value = available() }
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) { online.value = available() }
    }
    private fun available() = manager.getNetworkCapabilities(manager.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    override fun foreground() {
        if (owner == null) {
            online.value = available()
            owner = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).also { scope ->
                scope.launch {
                    combine(delegate.state, online) { session, hasNetwork ->
                        if (!hasNetwork && session !is SessionState.SignedOut) SessionState.Blocked(Failure(FailureKind.NETWORK, null, null, Delivery.NOT_SENT)) else session
                    }.collect { visible.value = it }
                }
            }
            manager.registerDefaultNetworkCallback(callback); registered = true
        }
        delegate.foreground()
    }
    override fun background() {
        if (registered) { manager.unregisterNetworkCallback(callback); registered = false }
        owner?.cancel(); owner = null; delegate.background()
    }
    override fun networkChanged(available: Boolean) { online.value = available; delegate.networkChanged(available) }
    override fun retryNow() = delegate.retryNow()
    override fun selectHost(id: String) = delegate.selectHost(id)
}
