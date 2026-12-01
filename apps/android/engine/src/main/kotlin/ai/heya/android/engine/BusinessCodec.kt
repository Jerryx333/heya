package ai.heya.android.engine

import ai.heya.android.contracts.*

internal object BusinessCodec {
    private fun Map<String, Any?>.number(key: String) = (this[key] as? Number)?.toLong()
    fun task(raw: Any?): TaskSummary {
        val t = raw.obj()
        val id = try {
            when (val value = t["id"]) {
                is Long -> value
                is Int -> value.toLong()
                is java.math.BigDecimal -> value.longValueExact()
                else -> throw TaskFieldException("id")
            }
        } catch (_: ArithmeticException) { throw TaskFieldException("id") }
        if (id <= 0) throw TaskFieldException("id")
        val title = when (val value = t["title"]) {
            null -> ""
            is String -> value
            else -> throw TaskFieldException("title")
        }
        val status = (t["status"] as? String)?.takeIf { it.isNotBlank() } ?: throw TaskFieldException("status")
        val column = (t["column"] as? String)?.takeIf { it.isNotEmpty() }?.let { c -> TaskColumn.entries.firstOrNull { it.name.equals(c, true) } ?: TaskColumn.UNKNOWN }
        val step = (t["step"] as? Map<*, *>)?.let { s -> if (s["summary"] is String && s["at"] is Number) TaskStep(s["summary"] as String, (s["at"] as Number).toLong()) else null }
        val background = (t["background"] as? List<*>)?.mapNotNull {
            val b = it as? Map<*, *> ?: return@mapNotNull null
            val label = b["label"] as? String ?: return@mapNotNull null
            val at = b["startedAt"] as? Number ?: return@mapNotNull null
            BackgroundItem(b["kind"] as? String ?: "command", label, at.toLong(), b["service"] == true)
        } ?: emptyList()
        return TaskSummary(id, title, status, column, t["columnReason"] as? String,
            t["displayState"] as? String, t.number("createdAt"), t.number("reportedAt"), t["latestReport"] as? String,
            t["unseen"] == true, t["pinned"] == true, t["later"] == true, t["incomplete"] == true, t["decide"] == true, t["asks"] == true,
            step, background, t["dirWait"] is Map<*, *>, t["column"] as? String, closedAt = t.number("closedAt"),
            icon = t["icon"] as? String, waitingTitle = (t["waitingFor"] as? Map<*, *>)?.get("title") as? String)
    }
    fun pending(raw: Any?): PendingCard {
        val p = raw.obj(); val target = p.str("target")
        val content = when (target) {
            "approval" -> {
                val a = p["approval"].obj()
                CardContent.Approval(a["summary"] as? String ?: a["tool"] as? String ?: "", a["preview"] as? String ?: a["detail"] as? String)
            }
            "question" -> {
                val q = p["question"].obj()
                val item = q["item"].obj()
                when (q["kind"] as? String ?: "ask") {
                    "plan" -> CardContent.Plan(item["question"] as? String ?: "")
                    "ask" -> CardContent.Question(item["question"] as? String ?: "",
                        (item["options"] as? List<*>)?.mapNotNull { if (it is String) it else (it as? Map<*, *>)?.get("label") as? String } ?: emptyList(), item["multiSelect"] == true)
                    else -> CardContent.Unknown(item["question"] as? String ?: "")
                }
            }
            else -> CardContent.Unknown(p["text"] as? String ?: "")
        }
        val task = p.number("task") ?: ((p["approval"] as? Map<*, *>)?.get("task") as? Number)?.toLong()
        return PendingCard(CardKey(target, p.str("id"), p.number("index")?.toInt()), task, p.number("eventId") ?: 0, p.number("expiresAt"),
            p["answered"] == true || content is CardContent.Unknown || p["status"] != null, content, p["status"] as? String)
    }
    fun detail(data: Map<String, Any?>): TaskDetail = TaskDetail(task(data["task"]), data.list("timeline").mapIndexed { index, raw ->
        val e = raw.obj(); val ref = e["ref"] as? String
        TimelineEntry(ref ?: "row:$index", e.str("kind"), e.number("at"), e["text"] as? String ?: "", ref,
            (e["attachments"] as? List<*>)?.map { a -> val value = a.obj(); Attachment(value.str("id"), value.str("mime"), value.long("size")) } ?: emptyList())
    }, data["hasEarlier"] == true)
}
