package ai.heya.android.contracts

import kotlinx.coroutines.flow.StateFlow

data class CardKey(val target: String, val id: String, val questionIndex: Int? = null)
data class PendingCard(val key: CardKey, val taskId: Long?, val eventId: Long, val expiresAt: Long?, val answered: Boolean, val content: CardContent, val status: String? = null)
sealed interface CardContent {
    data class Approval(val summary: String, val detail: String?) : CardContent
    data class Question(val question: String, val options: List<String>, val multiple: Boolean) : CardContent
    data class Plan(val text: String) : CardContent
    data class Unknown(val text: String) : CardContent
}
sealed interface CardAnswer {
    data object Approve : CardAnswer
    data class Reject(val reason: String?) : CardAnswer
    data class Select(val indices: Set<Int>) : CardAnswer
    data class Text(val text: String, val images: List<StagedImage> = emptyList()) : CardAnswer
    data object AcceptPlan : CardAnswer
    data class ChangePlan(val text: String, val images: List<StagedImage> = emptyList()) : CardAnswer
}
data class CardState(val items: List<PendingCard> = emptyList(), val stale: Boolean = true)
interface Cards {
    val state: StateFlow<CardState>
    suspend fun answer(scope: HostScope, key: CardKey, answer: CardAnswer): Outcome<Unit>
    suspend fun refresh(scope: HostScope): Outcome<Unit>
}
