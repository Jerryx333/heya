package ai.heya.android.engine

import ai.heya.android.contracts.CloudNodeId

internal fun testNodeOrder(region: CloudNodeId = NodeOrder.region()) = NodeOrder(
    listOf(CloudNode(CloudNodeId.CN, "https://cloud.example.com"), CloudNode(CloudNodeId.INTL, "https://relay.example.com")),
    region
)
