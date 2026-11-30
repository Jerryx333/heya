package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.uikit.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.*
import androidx.lifecycle.repeatOnLifecycle

@Composable
internal fun LoginScreen(model: LoginModel, notice: Int?, loginFailure: Failure?) {
    val state by model.state.collectAsStateWithLifecycle()
    var email by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(state.device, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.poll() } }
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Spacer(Modifier.height(24.dp))
        Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineLarge)
        Text(stringResource(R.string.login_intro), color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (notice != null) Text(stringResource(notice))
        HeyaCard {
            Text(stringResource(R.string.login), style = MaterialTheme.typography.titleLarge)
            when (state.attempt?.kind) {
                LoginKind.EMAIL -> {
                    Text(stringResource(R.string.email_hint))
                    OutlinedTextField(code, { code = it }, Modifier.fillMaxWidth().testTag("code"), label = { Text(stringResource(R.string.code)) }, enabled = !state.busy, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true)
                    HeyaButton(stringResource(R.string.verify), { model.verify(code) }, Modifier.fillMaxWidth().testTag("verify"), code.isNotBlank(), state.busy, true)
                    HeyaButton(stringResource(R.string.change_email), { model.cancel(); code = "" })
                }
                LoginKind.DEVICE_APPROVAL -> {
                    Text(stringResource(R.string.mac_hint))
                    Text(state.device?.userCode.orEmpty(), style = MaterialTheme.typography.headlineLarge.copy(fontFamily = GeistMono), modifier = Modifier.testTag("device-code"))
                    Text(stringResource(R.string.waiting_approval))
                    if (state.error == null) Loading()
                    HeyaButton(stringResource(R.string.cancel), model::cancel)
                }
                LoginKind.OAUTH -> {
                    Text(stringResource(R.string.waiting_browser))
                    HeyaButton(stringResource(R.string.cancel), model::cancel)
                }
                null -> {
                    OutlinedTextField(email, { email = it }, Modifier.fillMaxWidth().testTag("email"), label = { Text(stringResource(R.string.email)) }, enabled = !state.busy, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                    HeyaButton(stringResource(R.string.send_code), { model.email(email) }, Modifier.fillMaxWidth().testTag("send-code"), email.contains('@') && email.substringAfter('@').contains('.'), state.busy, true)
                    HorizontalDivider()
                    HeyaButton(stringResource(R.string.github), { model.oauth(OAuthProvider.GITHUB) }, Modifier.fillMaxWidth(), !state.busy)
                    HeyaButton(stringResource(R.string.google), { model.oauth(OAuthProvider.GOOGLE) }, Modifier.fillMaxWidth(), !state.busy)
                    HeyaButton(stringResource(R.string.mac_login), model::mac, Modifier.fillMaxWidth(), !state.busy)
                }
            }
            FailureLine(state.error ?: loginFailure)
        }
    }
}
