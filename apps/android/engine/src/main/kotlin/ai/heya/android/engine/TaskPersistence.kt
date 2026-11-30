package ai.heya.android.engine

import ai.heya.android.contracts.*
import ai.heya.android.protocol.Json
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

internal fun HostScope.storageScope(): String = b64(Json.encode(listOf(accountId, hostId)))
internal data class QueuedMessage(val clientId: String, val task: Long, val body: Map<String, Any?>, val images: List<StagedImage>, val stage: String)
internal class MessageOutbox(private val store: LocalStore) {
    private val views = mutableMapOf<String, MutableStateFlow<List<PendingMessage>>>()
    private val sending = mutableSetOf<String>()
    private fun view(messages: List<QueuedMessage>) = messages.map { PendingMessage(it.clientId, it.task, it.body["text"] as? String ?: "", it.stage) }
    @Synchronized fun observe(s: HostScope): StateFlow<List<PendingMessage>> = views.getOrPut(s.storageScope()) { MutableStateFlow(emptyList()) }
        .also { it.value = view(all(s)) }.asStateFlow()
    @Synchronized fun clearViews() { views.values.forEach { it.value = emptyList() }; views.clear(); sending.clear() }
    @Synchronized fun finished(s: HostScope, id: String) {
        sending.remove(id)
        // Also publish uncertainty when the disk write that records it failed.
        views[s.storageScope()]?.let { state ->
            state.value = state.value.map { if (it.clientId == id && it.stage == "sending") it.copy(stage = "unknown") else it }
        }
    }
    private fun key(s: HostScope) = ObjectKey("outbox", s.storageScope())
    @Synchronized fun all(s: HostScope): List<QueuedMessage> = store.read(key(s))?.let { bytes ->
        (Json.decode(bytes) as List<*>).map { raw -> val m = raw.obj()
            val id = m.str("clientId")
            // A process death leaves no live POST to finish this durable sending record.
            val stage = m.str("stage").let { if (it == "sending" && id !in sending) "unknown" else it }
            QueuedMessage(id, m.long("task"), m["body"].obj(), m.list("images").map { image -> val i = image.obj(); StagedImage(i.str("id"), i.str("mime"), i.long("size")) }, stage) }
    } ?: emptyList()
    private fun save(s: HostScope, messages: List<QueuedMessage>) {
        store.write(key(s), Json.encode(messages.map { m -> mapOf("clientId" to m.clientId, "task" to m.task, "body" to m.body,
            "images" to m.images.map { mapOf("id" to it.localId, "mime" to it.mime, "size" to it.size) }, "stage" to m.stage) }))
        views[s.storageScope()]?.value = view(messages)
    }
    @Synchronized fun enqueue(s: HostScope, task: Long, draft: MessageDraft): QueuedMessage {
        val id = UUID.randomUUID().toString()
        val body = buildMap<String, Any?> { put("clientId", id); put("text", draft.text); draft.replyRef?.let { put("reply", it) } }
        val queued = QueuedMessage(id, task, body, draft.images, "queued")
        save(s, all(s) + queued)
        return queued
    }
    @Synchronized fun update(s: HostScope, value: QueuedMessage) {
        save(s, all(s).map { if (it.clientId == value.clientId) value else it })
        if (value.stage == "sending") sending.add(value.clientId) else sending.remove(value.clientId)
    }
    @Synchronized fun confirm(s: HostScope, id: String) { save(s, all(s).filter { it.clientId != id }); sending.remove(id) }
}
internal class CreationAttempts(private val store: LocalStore) {
    private val views = mutableMapOf<String, MutableStateFlow<List<TaskCreationAttempt>>>()
    private fun key(s: HostScope) = ObjectKey("create-attempts", s.storageScope())
    private fun records(s: HostScope) = store.read(key(s))?.let { (Json.decode(it) as List<*>).map { value -> value.obj() } } ?: emptyList()
    private fun view(records: List<Map<String, Any?>>) = records.map { TaskCreationAttempt(it.str("id"), if (it["stage"] == "sending") "unknown" else it.str("stage"), (it["task"] as? Number)?.toLong()) }
    @Synchronized fun observe(s: HostScope): StateFlow<List<TaskCreationAttempt>> = views.getOrPut(s.storageScope()) { MutableStateFlow(view(records(s))) }.asStateFlow()
    @Synchronized fun clearViews() { views.values.forEach { it.value = emptyList() }; views.clear() }
    @Synchronized fun start(s: HostScope, id: String, body: Map<String, Any?>) {
        save(s, records(s) + mapOf("id" to id, "stage" to "sending", "digest" to b64(java.security.MessageDigest.getInstance("SHA-256").digest(Json.encode(body)))))
    }
    @Synchronized fun finish(s: HostScope, id: String, stage: String, task: Long? = null) {
        save(s, records(s).map { if (it["id"] == id) it + mapOf("stage" to stage, "task" to task) else it })
    }
    private fun save(s: HostScope, records: List<Map<String, Any?>>) {
        store.write(key(s), Json.encode(records)); views[s.storageScope()]?.value = view(records)
    }
}
internal class DetailCache(private val store: LocalStore) {
    private fun index(s: HostScope) = ObjectKey("details-index", s.storageScope())
    private fun key(s: HostScope, id: Long) = ObjectKey("detail", s.storageScope(), id.toString())
    private fun entries(s: HostScope): List<Pair<Long, Long>> = store.read(index(s))?.let { bytes ->
        (Json.decode(bytes) as List<*>).map { raw -> val e = raw as List<*>; (e[0] as Number).toLong() to (e[1] as Number).toLong() }
    } ?: emptyList()
    @Synchronized fun read(s: HostScope, id: Long): TaskDetail? {
        val data = store.read(key(s, id)) ?: return null
        val entries = entries(s)
        store.write(index(s), Json.encode((entries.filter { it.first != id } + (id to data.size.toLong())).map { listOf(it.first, it.second) }))
        return BusinessCodec.detail(json(data))
    }
    @Synchronized fun save(s: HostScope, id: Long, data: Map<String, Any?>) {
        val bytes = Json.encode(data)
        val entries = (entries(s).filter { it.first != id } + (id to bytes.size.toLong())).toMutableList()
        while (entries.size > 40 || entries.sumOf { it.second } > 4 * 1024 * 1024) {
            store.delete(key(s, entries.removeAt(0).first))
        }
        store.write(key(s, id), bytes)
        store.write(index(s), Json.encode(entries.map { listOf(it.first, it.second) }))
    }
    @Synchronized fun delete(s: HostScope, id: Long) {
        store.delete(key(s, id)); store.write(index(s), Json.encode(entries(s).filter { it.first != id }.map { listOf(it.first, it.second) }))
    }
    @Synchronized fun clear(s: HostScope) {
        entries(s).forEach { store.delete(key(s, it.first)) }; store.delete(index(s))
    }
}
