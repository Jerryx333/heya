package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.uikit.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay

@Composable
internal fun CardsScreen(model: HeyaModel, scope: HostScope?) {
    val cards by model.services.cards.state.collectAsStateWithLifecycle()
    LaunchedEffect(scope) { if (scope != null) model.run("cards", { model.services.cards.refresh(scope) }) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (cards.stale) item { Text(stringResource(R.string.stale_cards)) }
        if (cards.items.isEmpty()) item { Text(stringResource(R.string.no_items)) }
        items(cards.items, key = { it.key.toString() }) { CardView(it, cards.stale, model, scope) }
    }
}

@Composable
internal fun CardView(card: PendingCard, stale: Boolean, model: HeyaModel, scope: HostScope?) {
    val work by model.operations.collectAsStateWithLifecycle()
    val key = "card/${card.key}"
    var text by rememberSaveable(card.key.toString()) { mutableStateOf("") }
    var selections by rememberSaveable(card.key.toString()) { mutableStateOf(emptyList<Int>()) }
    var other by rememberSaveable(card.key.toString()) { mutableStateOf(false) }
    var localAnswered by rememberSaveable(card.key.toString()) { mutableStateOf(false) }
    val expired by produceState(card.expiresAt?.let { it <= System.currentTimeMillis() } == true, card.expiresAt) {
        card.expiresAt?.let { deadline -> delay((deadline - System.currentTimeMillis()).coerceAtLeast(0)); value = true }
    }
    val enabled = !stale && !expired && scope != null && key !in work.busy
    fun answer(value: CardAnswer) {
        if (!enabled) return
        model.run(key, { model.services.cards.answer(scope, card.key, value) }) { localAnswered = true }
    }
    HeyaCard(Modifier.testTag("card-${card.key.id}")) {
        Text(stringResource(when (card.content) {
            is CardContent.Approval -> R.string.approval
            is CardContent.Question -> R.string.question
            is CardContent.Plan -> R.string.plan
            else -> R.string.unknown_card
        }), style = MaterialTheme.typography.titleMedium)
        when (val content = card.content) {
            is CardContent.Approval -> { Markdown(content.summary); content.detail?.let { Markdown(it) } }
            is CardContent.Question -> Markdown(content.question)
            is CardContent.Plan -> Markdown(content.text)
            is CardContent.Unknown -> Text(stringResource(R.string.unknown_card))
        }
        if (card.answered || localAnswered) {
            Text(stringResource(when (card.status) {
                "approved", "accepted" -> R.string.approved
                "rejected", "denied" -> R.string.rejected
                "answered" -> R.string.submitted
                else -> if (localAnswered) R.string.submitted else R.string.answered
            }), Modifier.testTag("result-${card.key.id}"))
        } else if (expired) Text(stringResource(R.string.expired))
        else if (card.content !is CardContent.Unknown) {
            if (stale) Text(stringResource(R.string.stale_cards))
            when (val content = card.content) {
                is CardContent.Approval -> {
                    OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), enabled = enabled, label = { Text(stringResource(R.string.reason)) })
                    HeyaButton(stringResource(R.string.approve), { answer(CardAnswer.Approve) }, Modifier.fillMaxWidth().testTag("approve-${card.key.id}"), enabled, key in work.busy, true)
                    HeyaButton(stringResource(R.string.reject), { answer(CardAnswer.Reject(text.trim().ifBlank { null })) }, Modifier.fillMaxWidth(), enabled)
                }
                is CardContent.Question -> {
                    content.options.forEachIndexed { index, option ->
                        val checked = !other && index in selections
                        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(checked, enabled = enabled, role = if (content.multiple) Role.Checkbox else Role.RadioButton) {
                            other = false
                            selections = if (content.multiple) { if (index in selections) selections - index else selections + index } else listOf(index)
                        }, verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            if (content.multiple) Checkbox(checked, null, enabled = enabled) else RadioButton(checked, null, enabled = enabled)
                            Text(option, Modifier.padding(12.dp))
                        }
                    }
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(other, enabled = enabled, role = Role.RadioButton) { other = it; selections = emptyList() }, verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                        RadioButton(other, null, enabled = enabled)
                        Text(stringResource(R.string.other_answer), Modifier.padding(12.dp))
                    }
                    if (other) OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), enabled = enabled, label = { Text(stringResource(R.string.other_answer)) })
                    HeyaButton(stringResource(R.string.answer), { answer(if (other) CardAnswer.Text(text.trim()) else CardAnswer.Select(selections.toSet())) }, Modifier.fillMaxWidth().testTag("answer-${card.key.id}"), enabled && (if (other) text.isNotBlank() else selections.isNotEmpty()), key in work.busy, true)
                }
                is CardContent.Plan -> {
                    OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), enabled = enabled, label = { Text(stringResource(R.string.feedback)) })
                    HeyaButton(stringResource(R.string.approve), { answer(CardAnswer.AcceptPlan) }, Modifier.fillMaxWidth().testTag("approve-${card.key.id}"), enabled, key in work.busy, true)
                    HeyaButton(stringResource(R.string.continue_planning), { answer(CardAnswer.ChangePlan(text.trim())) }, Modifier.fillMaxWidth(), enabled && text.isNotBlank())
                }
                else -> Unit
            }
            FailureLine(work.failures[key])
        }
    }
}
