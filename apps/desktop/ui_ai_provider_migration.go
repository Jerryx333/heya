package main

import (
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// Old backends have prose only; known reasons use the same localized messages.
func aiMigrationReason(failure heyaapi.ProviderMigrationFailure) string {
	code := failure.ReasonCode
	if code == "" {
		switch failure.Reason {
		case "没找到连接工具的数据", "没找到 magpie 的数据": // l10n:content backend reason
			code = "missing-data"
		case "这家没有 API 密钥", "这家没有 key": // l10n:content backend reason
			code = "missing-key"
		case "数据读不懂": // l10n:content backend reason
			code = "invalid-data"
		case "配置里已有同名供应商，未覆盖": // l10n:content backend reason
			code = "config-conflict"
		case "钥匙串已有这家的另一把密钥，未覆盖": // l10n:content backend reason
			code = "key-conflict"
		case "钥匙串写入后读回不一致": // l10n:content backend reason
			code = "key-readback"
		case "迁移超过 10 秒，请重试": // l10n:content backend reason
			code = "timeout"
		case "钥匙串读写失败": // l10n:content backend reason
			code = "keychain"
		case "配置写入失败，请重试": // l10n:content backend reason
			code = "config-write"
		case "迁移记录读不懂，请检查文件后重试": // l10n:content backend reason
			code = "state-unreadable"
		case "另一个供应商迁移正在运行，稍后重试": // l10n:content backend reason
			code = "busy"
		case "迁移前备份失败，请检查磁盘空间和目录权限": // l10n:content backend reason
			code = "backup"
		case "供应商同步记录读不懂，请检查文件后重试": // l10n:content backend reason
			code = "sync-unreadable"
		case "供应商同步记录读写失败，请检查文件后重试": // l10n:content backend reason
			code = "sync-storage"
		case "供应商迁移未完成，请检查文件和目录权限后重试": // l10n:content backend reason
			code = "incomplete"
		case "供应商纳入未完成，请检查文件和钥匙串后重试": // l10n:content backend reason
			code = "legacy-incomplete"
		}
	}
	switch code {
	case "missing-data":
		return locales.AiMigrationMissingData()
	case "missing-key":
		return locales.AiMigrationMissingKey()
	case "invalid-data":
		return locales.AiMigrationInvalidData()
	case "config-conflict":
		return locales.AiMigrationConfigConflict()
	case "key-conflict":
		return locales.AiMigrationKeyConflict()
	case "key-readback":
		return locales.AiMigrationKeyReadback()
	case "timeout":
		return locales.AiMigrationTimeout()
	case "keychain":
		return locales.AiMigrationKeychain()
	case "config-write":
		return locales.AiMigrationConfigWrite()
	case "state-unreadable":
		return locales.AiMigrationStateUnreadable()
	case "busy":
		return locales.AiMigrationBusy()
	case "backup":
		return locales.AiMigrationBackup()
	case "sync-unreadable":
		return locales.AiMigrationSyncUnreadable()
	case "sync-storage":
		return locales.AiMigrationSyncStorage()
	case "incomplete":
		return locales.AiMigrationIncomplete()
	case "legacy-incomplete":
		return locales.AiMigrationLegacyIncomplete()
	}
	return locales.AiMigrationUnknown()
}
