package main

import (
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// 「…· 上次使用时发现」 (需求屏 3、6; 老板经  定): the last fault heya met using a 号, said on its row in
// the 供应商 list until the 号 answers again or 24 hours pass (heya drops it then: GET /app/ais accounts[].fault). What
// the row knows now (signed out, quota used up, a seat failing) is said instead; this only fills an empty line.

// aiFaultFor is the fault of the 号 one of whose catalog entries (agent/account) is given; nil when none says one.
func aiFaultFor(ais *heyaapi.AIs, entries ...string) *heyaapi.AIAccountFault {
	if ais == nil {
		return nil
	}
	for _, account := range ais.Accounts {
		for _, have := range account.Entries {
			for _, want := range entries {
				if have == want && account.Fault != nil {
					return account.Fault
				}
			}
		}
	}
	return nil
}

// aiFaultText says a fault the way its 号 is paid: a sign-in's lost login is 登录过期, a key's 密钥不对; a subscription
// that ran out is 额度用完, a key billed by use 余额不够; anything else 出错了.
func aiFaultText(fault *heyaapi.AIAccountFault, billing string) string {
	key := billing == "metered" || billing == ""
	what := locales.AiProvidersSeatErrorPlain()
	switch {
	case fault.Kind == "auth" && key:
		what = locales.AiProvidersFaultKey()
	case fault.Kind == "auth":
		what = locales.AiProvidersFaultSignIn()
	case fault.Kind == "quota" && key:
		what = locales.AiProvidersFaultBalance()
	case fault.Kind == "quota":
		what = locales.AiProvidersQuotaDone()
	}
	return locales.AiProvidersFaultFound(what)
}

// aiRowFault puts a 号's last fault on its row when nothing else is said there.
func aiRowFault(row *aiProviderRow, fault *heyaapi.AIAccountFault, billing string) {
	if fault != nil && row.problem == "" {
		row.problem = aiFaultText(fault, billing)
	}
}
