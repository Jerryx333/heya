package ai.heya.android.engine

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import ai.heya.android.contracts.*
import ai.heya.android.protocol.SystemX25519Provider
import ai.heya.android.protocol.TweetNaClX25519Provider
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collect
import java.io.Closeable
import java.util.Locale

/** app 手工拥有的对象图；screens 只接收 contracts 接口，不接触网络或钥匙。 */
class HeyaEngine private constructor(
    val accounts: Accounts, val connection: Connection, val tasks: Tasks, val cards: Cards,
    val images: Images, val browser: BrowserLauncher, private val dispose: () -> Unit
) : Closeable {
    private val callbacks = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val redirectState = MutableStateFlow<Outcome<CloudIdentity>?>(null)
    val redirectResult = redirectState.asStateFlow()
    fun acceptRedirect(uri: String) { callbacks.launch { redirectState.value = accounts.acceptRedirect(uri) } }
    override fun close() { callbacks.cancel(); dispose() }
    companion object {
        fun create(context: Context, language: () -> UiLanguage = { UiLanguage.SYSTEM }, cloudOrigins: Map<CloudNodeId, String> = emptyMap()): HeyaEngine {
            val app = context.applicationContext
            val keys = AndroidDeviceKeys()
            val store = AndroidLocalStore(app)
            val nodes = cloudOrigins.mapNotNull { (id, origin) ->
                runCatching { CloudNode(id, origin) }.getOrNull()
            }
            val order = NodeOrder(nodes)
            val signer = RequestSigner(keys)
            val accounts = CloudAccounts(CloudClient(order, UrlConnectionCloudHttp(), signer), keys, store)
            lateinit var session: SessionController
            val api = SignedHeyaApi(accounts::currentIdentity, { session.transport(it) }, signer, {
                when (language()) { UiLanguage.ZH_HANS -> "zh-Hans"; UiLanguage.EN -> "en"; UiLanguage.SYSTEM -> if (Locale.getDefault().language == "zh") "zh-Hans" else "en" }
            }, { scope, failure -> session.macFailure(scope, failure) }, trace = MessageLog::event)
            val sync = EventSynchronizer(api, store)
            val images = ImageRepository(store, api, sync, AttachmentCache(java.io.File(app.cacheDir, "attachments")))
            val tasks = TaskRepository(api, sync, store, images, trace = MessageLog::event)
            val dialer = RelayDialer(order, keys, WssSocket, if (Build.VERSION.SDK_INT >= 33) SystemX25519Provider() else TweetNaClX25519Provider())
            session = SessionController(object : AccountDirectory {
                override fun identity() = accounts.currentIdentity()
                override suspend fun hosts() = accounts.hosts()
                override suspend fun verify() = accounts.verifyAccount()
                override fun revoke() = accounts.revokeLocally()
            }, HostPins(store), dialer::dial, sync::run, { sync.markStale(); tasks.markStale() })
            accounts.onInvalidated = { session.invalidate(); sync.clear(); tasks.clear(); images.clearCache() }
            val loginChanges = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            loginChanges.launch { accounts.login.collect { if (it is LoginState.SignedIn) session.retryNow() } }
            val connection = AndroidConnection(app, session, accounts)
            return HeyaEngine(accounts, connection, tasks, tasks, images, CustomTabsBrowser(app)) { loginChanges.cancel(); connection.close(); tasks.close(); session.close() }
        }
    }
}
internal class AndroidConnection(context: Context, private val session: SessionController, private val accounts: CloudAccounts) : Connection by session, Closeable {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private var registered = false
    private val networkIdentity = DefaultNetworkTracker { session.defaultNetworkChanged() }
    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) { networkIdentity.available(network); update() }
        override fun onLost(network: Network) { update() }
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) { update() }
    }
    private fun update() { session.networkChanged(connectivity.getNetworkCapabilities(connectivity.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true) }
    @Synchronized override fun foreground() {
        accounts.setForeground(true)
        if (!registered) { connectivity.registerDefaultNetworkCallback(callback); registered = true }
        update(); session.foreground()
    }
    @Synchronized override fun background() {
        accounts.setForeground(false); session.background()
        if (registered) { connectivity.unregisterNetworkCallback(callback); registered = false }
    }
    override fun close() { background() }
}

/** 默认网络身份变化（Wi-Fi → 蜂窝）即使 available 仍为 true 也需换连接。 */
internal class DefaultNetworkTracker(private val changed: () -> Unit) {
    private var current: Any? = null
    @Synchronized fun available(network: Any) {
        val previous = current; current = network
        if (previous != null && previous != network) changed()
    }
}
