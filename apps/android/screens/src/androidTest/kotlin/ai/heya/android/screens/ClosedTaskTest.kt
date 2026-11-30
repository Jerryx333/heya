package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.demo.FakeHeya
import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

class ClosedTaskTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val page = MutableStateFlow(TaskPageState(TaskDetail(TaskSummary(8, "Test", "closed"), emptyList(), false), false))
    private val actions = AtomicInteger()
    private val sends = AtomicInteger()

    private fun launch(language: UiLanguage = UiLanguage.EN, failReopen: Boolean = false, note: String? = null) {
        val fake = FakeHeya(compose.activity)
        val tasks = object : Tasks by fake {
            override fun observe(scope: HostScope, id: Long) = page
            override suspend fun refresh(scope: HostScope, id: Long) = Outcome.Success(page.value.detail!!)
            override suspend fun act(scope: HostScope, id: Long, action: TaskAction): Outcome<TaskActionResult> {
                assertEquals(TaskAction.REOPEN, action)
                actions.incrementAndGet()
                if (failReopen) return Outcome.Failed(Failure(FailureKind.NETWORK, null, null, Delivery.NOT_SENT))
                status("idle")
                return Outcome.Success(TaskActionResult(note))
            }
            override suspend fun send(scope: HostScope, id: Long, draft: MessageDraft): Outcome<MessageReceipt> {
                sends.incrementAndGet()
                return Outcome.Success(MessageReceipt("test", "app:test"))
            }
        }
        compose.setContent { HeyaRoot(fake.services.copy(tasks = tasks), language, {}, "test", "task/8") }
    }

    private fun status(value: String) {
        page.value = page.value.copy(detail = page.value.detail!!.let { it.copy(task = it.task.copy(status = value)) })
    }

    @Test fun reopenSuccessShowsTheModelChangeNote() {
        launch(note = "Switched to the default model.")
        compose.onNodeWithTag("reopen-task").performClick()
        compose.onNodeWithTag("task-action-note").assertTextEquals("Switched to the default model.")
    }

    @Test fun closedAndStoppedReplaceComposerAndReopenWithoutConfirmation() {
        launch()
        compose.onNodeWithText("This task is closed. Reopen it to continue.").assertIsDisplayed()
        compose.onNodeWithTag("message").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertDoesNotExist()
        compose.onNodeWithContentDescription("Add photos").assertDoesNotExist()
        compose.onNodeWithTag("reopen-task").assertIsEnabled()
        compose.runOnIdle { status("stopped") }
        compose.onNodeWithTag("reopen-task").assertIsEnabled().performClick()
        compose.waitUntil(5000) { page.value.detail!!.task.status == "idle" }
        compose.onNodeWithTag("message").assertIsEnabled().performTextInput("Continue")
        compose.onNodeWithContentDescription("Send").assertIsEnabled()
        compose.runOnIdle { assertEquals(1, actions.get()) }
    }

    @Test fun transitionalAndUnknownStatesCannotSendOrReopen() {
        launch()
        for (state in listOf("closing", "stopping", "future-state")) {
            compose.runOnIdle { status(state) }
            compose.onNodeWithTag("message").assertDoesNotExist()
            compose.onNodeWithContentDescription("Send").assertDoesNotExist()
            compose.onNodeWithTag("reopen-task").assertIsNotEnabled()
        }
    }

    @Test fun failedReopenKeepsNoticeAndShowsError() {
        launch(failReopen = true)
        compose.onNodeWithTag("reopen-task").performClick()
        compose.waitUntil(5000) { actions.get() == 1 }
        compose.onNodeWithText("This task is closed. Reopen it to continue.").assertExists()
        compose.onNodeWithTag("message").assertDoesNotExist()
        compose.onAllNodesWithText("The network is unavailable. Check your connection and try again.").onLast().assertExists()
    }

    @Test fun chineseClosedNoticeAndReopenAreLocalized() {
        launch(UiLanguage.ZH_HANS)
        compose.onNodeWithText("这单已关闭，重新打开后再说").assertIsDisplayed()
        compose.onNodeWithText("重新打开").assertIsDisplayed()
    }

    @Test fun runningAndIdleCanSendButLateClickAfterCloseCannot() {
        status("running")
        launch()
        compose.onNodeWithTag("message").performTextInput("Continue")
        val send = compose.onNodeWithContentDescription("Send").assertIsEnabled()
        val click = send.fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { status("idle") }
        compose.onNodeWithContentDescription("Send").assertIsEnabled()
        compose.runOnIdle { status("closed"); click() }
        compose.onNodeWithContentDescription("Send").assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, sends.get()) }
    }
}
