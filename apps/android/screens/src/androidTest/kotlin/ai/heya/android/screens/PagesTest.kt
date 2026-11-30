package ai.heya.android.screens

import ai.heya.android.contracts.*
import ai.heya.android.demo.FakeHeya
import androidx.activity.ComponentActivity
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.Rule
import org.junit.Test
import org.junit.Assert.assertEquals

/** Offline interaction tests use the identical debug graph used by adb demo. */
class PagesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private fun launch(mode: String = "home", page: String = "home"): FakeHeya {
        val config = android.content.res.Configuration(compose.activity.resources.configuration).apply { setLocale(java.util.Locale.ENGLISH) }
        val fake = FakeHeya(compose.activity.createConfigurationContext(config), mode)
        compose.setContent {
            var language by remember { mutableStateOf(UiLanguage.EN) }
            HeyaRoot(fake.services, language, { language = it }, "test", page)
        }
        return fake
    }
    private fun awaitResult(id: String) {
        // Answers run on Dispatchers.IO, outside Compose's idle tracking.
        compose.waitUntil(5000) {
            compose.onAllNodesWithTag("result-$id").fetchSemanticsNodes().isNotEmpty()
        }
    }
    @Test fun failedMessageResendsOriginalClientId() {
        val fake = launch("failed-message", "task/6")
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("resend-demo-failed"))
        compose.onNodeWithText("Not sent. Resend or delete this message.").assertExists()
        compose.onNodeWithTag("resend-demo-failed").performClick()
        compose.waitUntil(5000) { fake.retriedClientIds == listOf("demo-failed") }
        compose.onNodeWithTag("pending-demo-failed").assertDoesNotExist()
        compose.onNodeWithText("Please add the latest photo to this summary.").assertExists()
    }
    @Test fun unknownMessageDeleteRequiresConfirmation() {
        val fake = launch("unknown-message", "task/6")
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("delete-demo-unknown"))
        compose.onNodeWithText("Delivery unknown. Resend safely, or delete the local message.").assertExists()
        compose.onNodeWithTag("delete-demo-unknown").performClick()
        compose.runOnIdle { assertEquals(null, fake.discardedClientId) }
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithTag("pending-demo-unknown").assertExists()
        compose.onNodeWithTag("delete-demo-unknown").performClick()
        compose.onNodeWithTag("confirm-delete-message").performClick()
        compose.waitUntil(5000) { fake.discardedClientId == "demo-unknown" }
        compose.onNodeWithTag("pending-demo-unknown").assertDoesNotExist()
    }
    @Test fun pendingBannerExplainsMacApprovalEvenAfterRetry() {
        launch("pending")
        compose.onNodeWithText("Allow this phone on your Mac.").assertIsDisplayed()
        compose.onNodeWithContentDescription("Try again").performClick()
        compose.onNodeWithText("Allow this phone on your Mac.").assertIsDisplayed()
    }
    @Test fun emailRequiresCodeThenSignsIn() {
        launch("login")
        compose.onNodeWithTag("email").performTextInput("demo@example.invalid")
        compose.onNodeWithTag("send-code").performClick()
        compose.onNodeWithTag("code").assertExists().performTextInput("000000")
        compose.onNodeWithTag("verify").performClick()
        compose.onNodeWithText("Check your input and try again.").assertExists()
        compose.onNodeWithTag("code").performTextReplacement("123456")
        compose.onNodeWithTag("verify").performClick()
        compose.waitUntil(5000) { compose.onAllNodesWithTag("home-list").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("email").assertDoesNotExist()
    }
    @Test fun homeGroupsNeedsReportsAndTasks() {
        launch()
        compose.onAllNodesWithText("Needs you").onFirst().assertExists()
        compose.onNodeWithTag("home-list").performScrollToNode(hasText("New reports"))
        compose.onNodeWithText("New reports").assertExists()
        compose.onNodeWithTag("home-list").performScrollToNode(hasText("Tasks"))
        compose.onNodeWithText("Tasks").assertExists()
        compose.onNodeWithContentDescription("New task").performClick()
        compose.onNodeWithTag("new-prompt").assertIsDisplayed()
        compose.onNodeWithContentDescription("Add photos").assertIsDisplayed()
    }
    @Test fun answeringApprovalRemovesActions() {
        launch(page = "task/1")
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("approve-approval"))
        compose.onNodeWithTag("approve-approval").performClick()
        awaitResult("approval")
        compose.onNodeWithTag("approve-approval").assertDoesNotExist()
        compose.onNodeWithTag("result-approval").assertExists()
    }
    @Test fun decisionFromElsewhereRemovesActions() {
        val fake = launch(page = "task/2")
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("answer-question"))
        compose.runOnIdle { fake.decideElsewhere(CardKey("question", "question", 0)) }
        awaitResult("question")
        compose.onNodeWithTag("answer-question").assertDoesNotExist()
        compose.onNodeWithTag("result-question").assertExists()
    }
    @Test fun questionSelectionSubmitsOnlyOnce() {
        launch(page = "task/2")
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("answer-question"))
        compose.onNodeWithTag("answer-question").assertIsNotEnabled()
        compose.onNodeWithText("Today").performClick()
        compose.onNodeWithTag("answer-question").performClick()
        awaitResult("question")
        compose.onNodeWithTag("answer-question").assertDoesNotExist()
    }
    @Test fun multipleChoiceSendsEverySelectedIndex() {
        val fake = launch(page = "task/3")
        compose.onNodeWithTag("timeline").performScrollToNode(hasTestTag("answer-multiple"))
        compose.onNodeWithText("Summary").performClick()
        compose.onNodeWithText("Examples").performClick()
        compose.onNodeWithTag("answer-multiple").performClick()
        awaitResult("multiple")
        compose.onNodeWithTag("answer-multiple").assertDoesNotExist()
        compose.runOnIdle { assertEquals(CardAnswer.Select(setOf(0, 1)), fake.lastAnswer?.second) }
    }
    @Test fun planFeedbackRequiresTextAndRemovesButtons() {
        val fake = launch(page = "task/4")
        compose.onNodeWithTag("timeline").performScrollToNode(hasText("Continue planning"))
        compose.onNodeWithText("Continue planning").assertIsNotEnabled()
        compose.onNode(hasSetTextAction() and hasText("What should change?")).performTextInput("Keep the original files")
        // Opening the IME shrinks the timeline; bring the submit button back into view.
        compose.onNodeWithText("Continue planning").performScrollTo().performClick()
        awaitResult("plan")
        compose.onNodeWithTag("approve-plan").assertDoesNotExist()
        compose.runOnIdle { assertEquals(CardAnswer.ChangePlan("Keep the original files"), fake.lastAnswer?.second) }
    }
    @Test fun languageChangesImmediatelyAndCanFollowSystem() {
        launch(page = "settings")
        compose.onNodeWithTag("settings-list").performScrollToNode(hasTestTag("language-ZH_HANS"))
        compose.onNodeWithTag("language-ZH_HANS").performClick()
        compose.onNodeWithText("设置").assertExists()
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithContentDescription("新任务").performClick()
        compose.onNodeWithTag("new-prompt").assertIsDisplayed()
        compose.onNodeWithContentDescription("返回").performClick()
        compose.onNodeWithContentDescription("设置").performClick()
        compose.onNodeWithTag("settings-list").performScrollToNode(hasTestTag("language-EN"))
        compose.onNodeWithTag("language-EN").performClick()
        compose.onNodeWithText("Settings").assertExists()
        compose.onNodeWithTag("language-SYSTEM").performClick()
        compose.onNodeWithTag("language-SYSTEM").assertIsSelected()
    }
}
