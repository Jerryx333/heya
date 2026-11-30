package ai.heya.android.engine

import ai.heya.android.contracts.*
import kotlin.test.*

class HomeFixturesTest {
    @Test fun closureTimeDecodesAndOlderTasksRemainNullable() {
        val base = mapOf("id" to 1, "title" to "a", "status" to "closed")
        assertEquals(600L, BusinessCodec.task(base + ("closedAt" to 600)).closedAt)
        assertNull(BusinessCodec.task(base).closedAt)
        assertNull(BusinessCodec.task(base + ("closedAt" to null)).closedAt)
    }

    private fun fixture(name: String, index: Int = 0) = json(javaClass.getResourceAsStream("/home/$name-$index.json")!!.use { it.readBytes() })
    private fun tasks(name: String, index: Int = 0) = fixture(name, index).list("tasks").map(BusinessCodec::task)
    @Test fun iosBackgroundCommandsServicesAndMalformedOptionalFields() {
        val name = "testIdleTaskWithBackgroundCommandsStillRuns"
        val rows = tasks(name)
        assertEquals(1, rows[0].background.size)
        assertTrue(rows[1].background.isEmpty()); assertTrue(rows[2].background.isEmpty())
        assertEquals(listOf(3L), HomeProjection.project(rows, emptyList()).running.map { it.id })
        assertEquals(listOf(4L), HomeProjection.project(tasks(name, 1), emptyList()).running.map { it.id })
    }
    @Test fun iosUnfinishedPlanDoesNotAskOwner() {
        val home = HomeProjection.project(tasks("testAnUnfinishedPlanIsNotNeedsYou"), emptyList())
        assertEquals(listOf(2L, 3L, 4L), home.needs.mapNotNull { it.taskId }.sorted())
    }
    @Test fun iosInterimReportsStayRunning() {
        val home = HomeProjection.project(tasks("testAnInterimReportIsNotANewReport"), emptyList())
        assertEquals(setOf(3L, 4L), home.newReports.map { it.id }.toSet())
        assertEquals(listOf(2L), home.needs.mapNotNull { it.taskId })
        assertTrue(home.running.any { it.id == 1L })
    }
    @Test fun iosServerColumnsAndOldServerFallback() {
        val columns = listOf("you", "you", "running", "waiting", "done", "done", "waiting")
        val rows = columns.mapIndexed { i, column -> BusinessCodec.task(row(i + 1L, column = column) + mapOf("unseen" to (i in setOf(0, 2, 5, 6)), "reportedAt" to i + 1)) }
        val home = HomeProjection.project(rows, emptyList())
        assertEquals(listOf(1L, 2L), home.needs.mapNotNull { it.taskId }.sorted())
        assertEquals(listOf(7L, 6L), home.newReports.map { it.id })
        assertEquals(listOf(3L), home.running.map { it.id }); assertEquals(listOf(4L), home.waiting.map { it.id }); assertEquals(listOf(5L), home.done.map { it.id })
        val old = listOf(TaskSummary(7, "a", "idle", displayState = "done", unseen = true), TaskSummary(8, "b", "idle", displayState = "waiting"))
        assertEquals(listOf(7L), HomeProjection.project(old, emptyList()).newReports.map { it.id })
        assertEquals(listOf(8L), HomeProjection.project(old, emptyList()).needs.mapNotNull { it.taskId })
    }
    @Test fun iosLastMovementAndTimelineOrder() {
        val rows = tasks("testTheListGoesByWhenEachTaskLastMoved")
        assertEquals(1000, rows[1].reportedAt); assertNull(rows[8].reportedAt)
        val home = HomeProjection.project(rows, emptyList())
        assertEquals(listOf(95L, 94L, 93L), home.closed.map { it.id })
        val source = "testDecodingTheNewFieldsLeniently"
        val cards = fixture(source, 2).list("items").map(BusinessCodec::pending)
        assertEquals(listOf(7L, 9L, null), cards.map { it.taskId })
        val detail = BusinessCodec.detail(fixture(source, 3))
        assertEquals(listOf("做吧", "第一版", "第二版"), detail.timeline.map { it.text })
    }
}
