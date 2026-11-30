# 固定向量来源

- `testvectors.json` 原样复制自 heya-relay 仓库 `docs/testvectors.json`。
- 来源提交：`dfaad81b0cb5b84a54beb7f89d97ae86df6b2c83`。
- 文件 SHA-256：`a1d492889e6d61f1116545813068f1eeba26144fff1ba459b27988dc39874374`，测试再次核验。
- X25519 两组及 1 / 1000 次迭代：RFC 7748 §5.2，https://www.rfc-editor.org/rfc/rfc7748.txt 。
- heya 签名原文：`apps/ios/Tests/TestSupport.swift:16`；POST 结构：`SigningTests.swift:65`。
- cloud 样例：`apps/ios/Tests/CloudTests.swift:51`，原测试使用运行时 ts/nonce，本测试固定为 heya 夹具的 ts/nonce；按 `Core/Cloud/CloudClient.swift:139` 生成预期。
- relay 样例：`apps/ios/Tests/RelayTests.swift:101`、`RelayTestSupport.swift:239`；原测试 UUID 为随机值，本测试固定 UUID，按 `Core/Relay/RelayDialer.swift:46` 生成预期。
- 上述 iOS 参考来自本工作树 heya 提交 `69c89c476118ed3023abb5a27992b938b846e90b`；没有改 iOS 文件。

这些私钥和 nonce 都是公开测试向量，不能用于真实连接。
