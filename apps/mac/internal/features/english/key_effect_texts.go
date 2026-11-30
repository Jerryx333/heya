package english

type keyEffectTexts struct {
	CardsKeyEffect string
	KeyEffectNames [5]string
}

var keyEffectZh = keyEffectTexts{
	CardsKeyEffect: "按键特效",                                                 // l10n:content 功能模块词条
	KeyEffectNames: [5]string{"冲击波粒子", "经典 POWER MODE", "小彩纸", "小烟花", "关"}, // l10n:content 功能模块词条
}
var keyEffectEn = keyEffectTexts{
	CardsKeyEffect: "Key effect",                                                                                     // l10n:content 功能模块词条
	KeyEffectNames: [5]string{"Shockwave particles", "Classic POWER MODE", "Mini confetti", "Mini fireworks", "Off"}, // l10n:content 功能模块词条
}
