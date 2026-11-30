package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.uikit.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle

@Composable
internal fun SettingsScreen(model: HeyaModel, language: UiLanguage, onLanguage: (UiLanguage) -> Unit, version: String) {
    val devices by model.devices.collectAsStateWithLifecycle()
    val work by model.operations.collectAsStateWithLifecycle()
    var remove by remember { mutableStateOf<AccountDevice?>(null) }
    var logout by remember { mutableStateOf(false) }
    LaunchedEffect(model) { model.devices() }
    LazyColumn(Modifier.fillMaxSize().testTag("settings-list"), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Heading(R.string.account) }
        item { Heading(R.string.devices); FailureLine(work.failures["devices"], model::devices) }
        if ("devices" in work.busy) item { Loading() }
        if (devices?.isEmpty() == true) item { Text(stringResource(R.string.no_items)) }
        items(devices.orEmpty(), key = { it.id }) { device ->
            HeyaCard {
                Text(device.name, style = MaterialTheme.typography.titleMedium)
                Text(stringResource(when (device.platform) { "mac", "macos" -> R.string.platform_mac; "android" -> R.string.platform_android; "ios" -> R.string.platform_ios; "windows" -> R.string.platform_windows; else -> R.string.platform_other }))
                if (device.self) Text(stringResource(R.string.this_device), style = MaterialTheme.typography.bodySmall)
                if (device.online != null) Text(stringResource(if (device.online == true) R.string.online else R.string.offline))
                HeyaButton(stringResource(R.string.remove_device), { if (device.self) logout = true else remove = device }, enabled = "devices" !in work.busy)
            }
        }
        item { HeyaButton(stringResource(R.string.sign_out), { logout = true }, Modifier.fillMaxWidth(), busy = "signout" in work.busy); FailureLine(work.failures["signout"]) }
        item { Heading(R.string.language) }
        item {
            HeyaCard {
                listOf(UiLanguage.SYSTEM to R.string.language_system, UiLanguage.ZH_HANS to R.string.language_zh, UiLanguage.EN to R.string.language_en).forEach { (value, label) ->
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("language-${value.name}").selectable(language == value, role = Role.RadioButton) { onLanguage(value) }, verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                        RadioButton(language == value, null)
                        Text(stringResource(label), Modifier.padding(12.dp))
                    }
                }
            }
        }
        item { Heading(R.string.about); Text(stringResource(R.string.version, version), Modifier.padding(vertical = 8.dp)) }
    }
    if (remove != null || logout) AlertDialog(onDismissRequest = { remove = null; logout = false },
        title = { Text(if (logout) stringResource(R.string.sign_out_confirm) else stringResource(R.string.remove_confirm, remove!!.name)) },
        confirmButton = { HeyaButton(stringResource(R.string.confirm), { if (logout) model.signOut() else remove?.let(model::removeDevice); remove = null; logout = false }, primary = true) },
        dismissButton = { HeyaButton(stringResource(R.string.cancel), { remove = null; logout = false }) })
}
