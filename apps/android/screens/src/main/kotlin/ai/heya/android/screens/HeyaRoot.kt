package ai.heya.android.screens

import android.content.res.Configuration
import android.os.LocaleList
import ai.heya.android.contracts.*
import ai.heya.android.uikit.*
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import java.util.Locale

@Composable
fun HeyaRoot(services: HeyaServices, language: UiLanguage, onLanguage: (UiLanguage) -> Unit,
    version: String, initialPage: String = "home", redirect: String? = null, redirectConsumed: () -> Unit = {}) {
    val base = LocalContext.current
    // Capture the Activity owner before the resource-only context replaces LocalContext.
    val activityResultOwner = checkNotNull(LocalActivityResultRegistryOwner.current) {
        "HeyaRoot requires an ActivityResultRegistryOwner"
    }
    val systemConfig = LocalConfiguration.current
    val config = remember(language, systemConfig) {
        Configuration(systemConfig).apply {
            if (language != UiLanguage.SYSTEM) setLocales(LocaleList(Locale.forLanguageTag(if (language == UiLanguage.EN) "en" else "zh-Hans")))
        }
    }
    val localized = remember(base, config) { base.createConfigurationContext(config) }
    CompositionLocalProvider(LocalContext provides localized, LocalConfiguration provides config,
        LocalActivityResultRegistryOwner provides activityResultOwner) {
        HeyaTheme {
            val model: HeyaModel = viewModel(factory = viewModelFactory { initializer { HeyaModel(services) } })
            val auth: LoginModel = viewModel(factory = viewModelFactory { initializer { LoginModel(services) } })
            val login by services.accounts.login.collectAsStateWithLifecycle()
            val session by services.connection.state.collectAsStateWithLifecycle()
            val route by model.route.collectAsStateWithLifecycle()
            val notice by model.notice.collectAsStateWithLifecycle()
            var lastScope by remember { mutableStateOf<HostScope?>(null) }
            LaunchedEffect(session) { when (val s = session) {
                is SessionState.Ready -> lastScope = s.scope
                is SessionState.Reconnecting -> lastScope = s.scope
                is SessionState.SignedOut -> lastScope = null
                else -> Unit
            } }
            LaunchedEffect(initialPage) { model.navigate(initialPage) }
            LaunchedEffect(redirect) { redirect?.let { auth.redirect(it); redirectConsumed() } }
            LaunchedEffect(login) { if (login !is LoginState.SignedIn) lastScope = null else auth.resetAfterLogin() }
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                if (login !is LoginState.SignedIn) {
                    LoginScreen(auth, notice, (login as? LoginState.Failed)?.failure)
                } else {
                    val scope = (session as? SessionState.Ready)?.scope ?: (session as? SessionState.Reconnecting)?.scope ?: lastScope
                    BackHandler(route != "home") { model.navigate("home") }
                    Scaffold(containerColor = MaterialTheme.colorScheme.background,
                        topBar = {
                            Column(Modifier.statusBarsPadding()) {
                                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                                    if (route != "home") IconButton({ model.navigate("home") }) {
                                        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.back))
                                    }
                                    Text(stringResource(when { route == "settings" -> R.string.settings; route == "new" -> R.string.new_task; route.startsWith("task/") -> R.string.tasks; route == "cards" -> R.string.needs_you; else -> R.string.app_name }),
                                        Modifier.weight(1f).padding(8.dp), style = MaterialTheme.typography.titleLarge)
                                    if (route == "home") {
                                        IconButton({ model.navigate("new") }) { Icon(Icons.Default.Add, stringResource(R.string.new_task)) }
                                        IconButton({ model.navigate("settings") }) { Icon(Icons.Default.Settings, stringResource(R.string.settings)) }
                                    }
                                }
                                ConnectionBanner(session, services.connection::retryNow)
                            }
                        }) { padding ->
                        Column(Modifier.padding(padding).fillMaxSize()) {
                            if (notice != null) Text(stringResource(notice!!), Modifier.padding(16.dp), style = MaterialTheme.typography.bodyMedium)
                            when {
                                route == "settings" -> SettingsScreen(model, language, onLanguage, version)
                                route == "new" -> NewTaskScreen(model, scope)
                                route == "cards" -> CardsScreen(model, scope)
                                route.startsWith("task/") -> route.substringAfter('/').toLongOrNull()?.let { TaskScreen(model, scope, it) }
                                else -> HomeScreen(model)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ConnectionBanner(state: SessionState, retry: () -> Unit) {
    val text = when (state) {
        is SessionState.Ready -> stringResource(R.string.connected, state.host.name)
        is SessionState.MacsOffline -> stringResource(R.string.mac_offline)
        is SessionState.Blocked -> stringResource(when (state.failure.kind) {
            FailureKind.PENDING -> R.string.allow_phone_on_mac
            FailureKind.NETWORK -> R.string.network_offline
            else -> R.string.mac_offline
        })
        else -> stringResource(R.string.connecting)
    }
    Surface(color = MaterialTheme.colorScheme.surfaceVariant) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            when (state) {
                is SessionState.Ready -> Icon(Icons.Default.CheckCircle, null, Modifier.size(18.dp))
                is SessionState.MacsOffline, is SessionState.Blocked -> Icon(Icons.Default.Warning, null, Modifier.size(18.dp))
                else -> CircularProgressIndicator(Modifier.size(18.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, strokeWidth = 2.dp)
            }
            Text(text, Modifier.weight(1f).padding(8.dp), style = MaterialTheme.typography.bodySmall)
            if (state !is SessionState.Ready) IconButton(retry) { Icon(Icons.Default.Refresh, stringResource(R.string.retry)) }
        }
    }
}

@Composable
internal fun FailureLine(failure: Failure?, retry: (() -> Unit)? = null) {
    if (failure != null) Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(failure.note?.takeIf { it.isNotBlank() } ?: stringResource(failureText(failure)), color = MaterialTheme.colorScheme.error)
        if (retry != null) HeyaButton(stringResource(R.string.retry), retry)
    }
}

@Composable
internal fun Loading() { Row(Modifier.padding(16.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
    CircularProgressIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, strokeWidth = 2.dp)
    Text(stringResource(R.string.loading), Modifier.padding(start = 12.dp))
} }
