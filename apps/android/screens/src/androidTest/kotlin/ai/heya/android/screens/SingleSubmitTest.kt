package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.demo.FakeHeya
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.ViewModelProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class SingleSubmitTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun launch(page: String, tasks: (FakeHeya) -> Tasks) {
        val config = android.content.res.Configuration(compose.activity.resources.configuration).apply { setLocale(java.util.Locale.ENGLISH) }
        val fake = FakeHeya(compose.activity.createConfigurationContext(config))
        val services = fake.services.copy(tasks = tasks(fake))
        compose.setContent { HeyaRoot(services, UiLanguage.EN, {}, "test", page) }
    }

    @Test fun failedDetailRefreshStillShowsDurableMessageAndDelete() {
        val pending = MutableStateFlow(listOf(PendingMessage("persisted", 6, "Never hide this", "unknown")))
        launch("task/6") { fake -> object : Tasks by fake {
            override fun observe(scope: HostScope, id: Long) = MutableStateFlow(TaskPageState())
            override fun pendingMessages(scope: HostScope) = pending
            override suspend fun refresh(scope: HostScope, id: Long): Outcome<TaskDetail> =
                Outcome.Failed(Failure(FailureKind.NETWORK, null, null, Delivery.NOT_SENT))
        } }
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("pending-persisted"))
        compose.onNodeWithText("Never hide this").assertExists()
        compose.onNodeWithTag("delete-persisted").assertIsEnabled()
    }

    @Test fun onlyAcknowledgedEchoMergesWithNewOwnerAndNeverWithOldSameText() {
        val old = TimelineEntry("old", "owner", 1, "A", null, emptyList())
        val page = MutableStateFlow(TaskPageState(TaskDetail(TaskSummary(6, "Test", "idle"), listOf(old), false), false))
        val pending = MutableStateFlow(emptyList<PendingMessage>())
        val posted = CompletableDeferred<Unit>(); val acknowledge = CompletableDeferred<Unit>()
        launch("task/6") { fake -> object : Tasks by fake {
            override fun observe(scope: HostScope, id: Long) = page
            override fun pendingMessages(scope: HostScope) = pending
            override suspend fun refresh(scope: HostScope, id: Long) = Outcome.Success(page.value.detail!!)
            override suspend fun send(scope: HostScope, id: Long, draft: MessageDraft): Outcome<MessageReceipt> {
                pending.value = listOf(PendingMessage("once", id, draft.text, "sending"))
                posted.complete(Unit); acknowledge.await()
                pending.value = emptyList()
                return Outcome.Success(MessageReceipt("once", "app:once"))
            }
        } }
        compose.onNodeWithTag("message").performTextInput("A")
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(5000) { posted.isCompleted }
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("pending-once"))
        compose.onNodeWithTag("pending-once").assertExists()
        compose.runOnIdle { acknowledge.complete(Unit) }
        compose.waitUntil(5000) { compose.onAllNodesWithTag("sent-once").fetchSemanticsNodes().isNotEmpty() }
        // The historical identical text must not consume this new acknowledgement.
        compose.onNodeWithTag("sent-once").assertExists()
        compose.runOnIdle { page.value = page.value.copy(detail = page.value.detail!!.copy(timeline = listOf(old, old.copy(key = "new", at = 2)))) }
        compose.waitUntil(5000) { compose.onAllNodesWithTag("sent-once").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("pending-once").assertDoesNotExist()
        compose.onAllNodesWithText("A").assertCountEquals(2)
    }

    @Test fun acknowledgedEchoSurvivesFailedRefreshAndSuccessfulRefreshRemovesIt() {
        val refreshFails = java.util.concurrent.atomic.AtomicBoolean(false)
        launch("task/6") { fake -> object : Tasks by fake {
            override suspend fun send(scope: HostScope, id: Long, draft: MessageDraft) = Outcome.Success(MessageReceipt("ack", "app:ack"))
            override suspend fun refresh(scope: HostScope, id: Long): Outcome<TaskDetail> = if (refreshFails.get())
                Outcome.Failed(Failure(FailureKind.NETWORK, null, null, Delivery.NOT_SENT)) else fake.refresh(scope, id)
        } }
        compose.onNodeWithTag("message").performTextInput("A")
        compose.onNodeWithContentDescription("Send").performClick()
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("sent-ack"))
        compose.runOnIdle { refreshFails.set(true) }
        compose.onNodeWithText("Refresh").performScrollTo().performClick()
        compose.waitUntil(5000) { "task/6" in ViewModelProvider(compose.activity)[HeyaModel::class.java].operations.value.failures }
        compose.onNodeWithTag("sent-ack").assertExists()
        compose.runOnIdle { refreshFails.set(false) }
        compose.onNodeWithText("Refresh").performScrollTo().performClick()
        compose.waitUntil(5000) { compose.onAllNodesWithTag("sent-ack").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun oneSendClickCallsSendOnceAndStaleClickCannotResubmit() {
        val calls = AtomicInteger()
        val release = CompletableDeferred<Unit>()
        launch("task/6") { fake -> object : Tasks by fake {
            override suspend fun send(scope: HostScope, id: Long, draft: MessageDraft): Outcome<MessageReceipt> {
                calls.incrementAndGet(); assertEquals("A", draft.text)
                release.await()
                return fake.send(scope, id, draft)
            }
        } }
        compose.onNodeWithTag("message").performTextInput("A")
        val button = compose.onNodeWithContentDescription("Send")
        val click = button.fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        button.performClick()
        compose.waitUntil(5000) { calls.get() == 1 }
        // Deliver a second queued callback before recomposition/HTTP completion.
        compose.runOnIdle { click(); assertEquals(1, calls.get()); release.complete(Unit) }
        compose.waitUntil(5000) { compose.onNodeWithTag("message").fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.EditableText].text.isEmpty() }
        compose.runOnIdle {
            click()
            assertFalse("send/6" in ViewModelProvider(compose.activity)[HeyaModel::class.java].operations.value.busy)
        }
        compose.waitForIdle()
        compose.runOnIdle { assertEquals(1, calls.get()) }
    }

    @Test fun startTaskDoubleClickCreatesOnceIncludingLateCallback() {
        val calls = AtomicInteger()
        val release = CompletableDeferred<Unit>()
        launch("new") { fake -> object : Tasks by fake {
            override suspend fun create(scope: HostScope, draft: NewTaskDraft): Outcome<CreateResult> {
                calls.incrementAndGet(); assertEquals("Test task", draft.prompt)
                release.await()
                return fake.create(scope, draft)
            }
        } }
        compose.onNodeWithTag("new-prompt").performTextInput("Test task")
        val button = compose.onNodeWithText("Start task").performScrollTo()
        val click = button.fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { click(); click() }
        compose.waitUntil(5000) { calls.get() == 1 }
        compose.runOnIdle { release.complete(Unit) }
        compose.waitUntil(5000) { compose.onAllNodesWithTag("message").fetchSemanticsNodes().isNotEmpty() }
        compose.runOnIdle {
            click()
            assertFalse("create" in ViewModelProvider(compose.activity)[HeyaModel::class.java].operations.value.busy)
        }
        compose.waitForIdle()
        compose.runOnIdle { assertEquals(1, calls.get()) }
    }
}
