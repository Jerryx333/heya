package ai.heya.android.contracts

import kotlin.test.*

class HomeProjectionTest {
    @Test fun closedUsesClosureWithOldTaskFallbackAndIdTieBreak() {
        val rows = listOf(
            TaskSummary(1, "a", "closed", createdAt = 100, reportedAt = 500, closedAt = 600),
            TaskSummary(2, "b", "stopped", createdAt = 200, reportedAt = 300, closedAt = 600),
            TaskSummary(3, "c", "closed", createdAt = 400, reportedAt = 700),
            TaskSummary(4, "d", "closed", createdAt = 550, reportedAt = 400),
            TaskSummary(5, "e", "idle", createdAt = 800, reportedAt = 900, closedAt = 600))
        val home = HomeProjection.project(rows, emptyList())
        assertEquals(listOf(3L, 2L, 1L, 4L), home.closed.map { it.id })
        assertEquals(listOf(5L), home.done.map { it.id })
        val later = HomeProjection.project(rows.take(2).map { it.copy(later = true) }, emptyList())
        assertEquals(listOf(1L, 2L), later.later.map { it.id })
    }

    @Test fun pendingDeduplicatesTasksAndKeepsPendingOrderOverPins() {
        val rows = listOf(TaskSummary(1, "a", "idle", TaskColumn.YOU, pinned = true), TaskSummary(2, "b", "idle", TaskColumn.YOU))
        fun card(id: String, task: Long?, answered: Boolean = false) = PendingCard(CardKey("approval", id), task, 1, null, answered, CardContent.Approval("", null))
        val home = HomeProjection.project(rows, listOf(card("a", 2), card("b", 2), card("c", null), card("d", null), card("e", 3, true)))
        assertEquals(listOf(2L, null, 1L), home.needs.map { it.taskId })
        assertEquals(2, home.needs.first().cards.size)
        assertEquals("b", home.needs.first().task?.title)
        assertNull(home.needs[1].task)
        assertEquals("a", home.needs.last().task?.title)
    }
    @Test fun needsWithoutCardsRetainsTitleAndServerColumn() {
        val task = TaskSummary(13, "hi", "idle", TaskColumn.YOU, columnReason = "halfway")
        val home = HomeProjection.project(listOf(task), emptyList())
        assertEquals(task, home.needs.single().task)
        assertTrue(home.needs.single().cards.isEmpty())
        assertTrue(home.done.isEmpty())
    }
    @Test fun laterAndPinnedTasksAndUnknownStatus() {
        val rows = listOf(TaskSummary(1, "later", "idle", TaskColumn.DONE, later = true),
            TaskSummary(2, "running", "running", TaskColumn.RUNNING, later = true),
            TaskSummary(3, "closed", "closed", TaskColumn.CLOSED, pinned = true),
            TaskSummary(4, "new", "future", TaskColumn.UNKNOWN),
            TaskSummary(5, "pinned", "idle", TaskColumn.DONE, pinned = true),
            TaskSummary(6, "recent", "idle", TaskColumn.DONE, reportedAt = 1000))
        val home = HomeProjection.project(rows, emptyList())
        assertEquals(listOf(1L), home.later.map { it.id })
        assertEquals(listOf(2L), home.running.map { it.id })
        assertEquals(listOf(5L, 6L), home.done.map { it.id })
        assertEquals(listOf(4L, 3L), home.closed.map { it.id })
    }
}
