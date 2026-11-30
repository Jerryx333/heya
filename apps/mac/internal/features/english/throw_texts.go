package english

import "strconv"

// throwTexts are 扔东西's words, zh and en, as texts.go's.
type throwTexts struct {
	BasketTo, GiftBasketTo                                                 func(name string) string
	OnlinePeer                                                             func(name string) string
	Items                                                                  map[string]string // an item's name with no count
	One                                                                    map[string]string // "一个鸡蛋"
	Many                                                                   func(item string, n int) string
	Hit                                                                    func(name, item string) string
	Away                                                                   func(name, items string) string
	Also                                                                   func(name, items string) string // the next sender in a summary
	Sep                                                                    string
	And                                                                    string
	Back, Button                                                           string
	NoAmmo                                                                 string
	Ammo                                                                   func(n int) string
	Offer                                                                  func(name string) string
	Sent                                                                   func(name string) string
	Failed, Closed                                                         string
	Settings                                                               string
	Open                                                                   string
	Pick                                                                   string
	Give, Basket, GiftBasket, Today, History, Empty, Hold, Flying, Records string
	GiftWait, GiftSeen                                                     func(string) string
	GiftPreviewHit, GiftPreviewAway                                        func(string, string) string
	Wait, Seen                                                             func(string) string
	GiftHit, GiftAway, GiftAlso                                            func(string, string) string
	PreviewHit, PreviewAway                                                func(string, string) string
}

var (
	zhItems = map[string]string{"egg": "鸡蛋", "leaf": "菜叶", "tomato": "番茄", "flower": "花", "coffee": "咖啡"}                            // l10n:content 功能模块的zh词条
	enOne   = map[string]string{"egg": "an egg", "leaf": "a leaf", "tomato": "a tomato", "flower": "a flower", "coffee": "a coffee"} // l10n:content 功能模块的en词条
)

var throwZh = throwTexts{
	BasketTo: func(name string) string { return "扔一筐给 " + name }, GiftBasketTo: func(name string) string { return "送一筐给 " + name }, // l10n:content 功能zh
	OnlinePeer:     func(name string) string { return name + " · 在线" },                                                                                                                                                       // l10n:content 功能zh
	GiftPreviewHit: func(n, i string) string { return n + " 收到了你送的" + i },                                                                                                                                                    // l10n:content 功能zh
	GiftWait:       func(n string) string { return "已经送过去，等 " + n + " 回来" }, GiftSeen: func(n string) string { return "送到了，" + n + " 看到了" }, GiftPreviewAway: func(n, i string) string { return n + " 回到 Heya 时会看到你送的" + i }, // l10n:content 功能zh

	Give: "送", Basket: "扔一筐", GiftBasket: "送一筐", Today: "我今天收到", History: "谁扔过我、送过我", Empty: "还没有", Hold: "按住 0.9 秒，松手扔 3 个", Flying: "正在飞过去", Records: "记录", // l10n:content 功能模块zh词条
	Wait: func(n string) string { return "已经扔过去，等 " + n + " 回来" }, Seen: func(n string) string { return "砸中了，" + n + " 看到了" }, // l10n:content 功能模块zh词条
	GiftHit: func(n, i string) string { return n + " 送了你" + i }, GiftAway: func(n, i string) string { return "你不在时 " + n + " 送了你 " + i }, GiftAlso: func(n, i string) string { return n + " 送了你 " + i }, // l10n:content 功能模块zh词条
	PreviewHit: func(n, i string) string { return n + " 被你的" + i + "砸中了" }, PreviewAway: func(n, i string) string { return n + " 回到 Heya 时会看到你扔的" + i }, // l10n:content 功能模块zh词条

	Items: zhItems,                                                                                               // l10n:content 功能模块的zh词条
	One:   map[string]string{"egg": "一个鸡蛋", "leaf": "一片菜叶", "tomato": "一个番茄", "flower": "一朵花", "coffee": "一杯咖啡"}, // l10n:content 功能模块的zh词条
	Many: func(item string, n int) string {
		unit := map[string]string{"egg": "个", "leaf": "片", "tomato": "个", "flower": "朵", "coffee": "杯"}[item] // l10n:content 功能模块的zh词条
		return strconv.Itoa(n) + " " + unit + zhItems[item]
	},
	Hit:      func(name, item string) string { return name + " 扔了你" + item },              // l10n:content 功能模块的zh词条
	Away:     func(name, items string) string { return "你不在时 " + name + " 扔了你 " + items }, // l10n:content 功能模块的zh词条
	Also:     func(name, items string) string { return name + " 扔了你 " + items },           // l10n:content 功能模块的zh词条
	Sep:      "；",                                                                         // l10n:content 功能模块的zh词条
	And:      "、",                                                                         // l10n:content 功能模块的zh词条
	Back:     "扔回去",                                                                       // l10n:content 功能模块的zh词条
	Button:   "扔",                                                                         // l10n:content 功能模块的zh词条
	NoAmmo:   "每打对一题攒一个",                                                                  // l10n:content 功能模块的zh词条
	Ammo:     func(n int) string { return "还能扔 " + strconv.Itoa(n) + " 个" },               // l10n:content 功能模块的zh词条
	Offer:    func(name string) string { return "扔给 " + name + "？" },                      // l10n:content 功能模块的zh词条
	Sent:     func(name string) string { return "已经扔过去，等 " + name + " 回来" },               // l10n:content 功能模块的zh词条
	Failed:   "没扔出去，再试一次",                                                                 // l10n:content 功能模块的zh词条
	Closed:   "对方现在不收",                                                                    // l10n:content 功能模块的zh词条
	Settings: "别人扔东西给我",                                                                   // l10n:content 功能模块的zh词条
	Open:     "打开 English",                                                                // l10n:content 功能模块的zh词条
	Pick:     "扔什么",                                                                       // l10n:content 功能模块的zh词条
}

var throwEn = throwTexts{
	BasketTo: func(name string) string { return "Throw a basket to " + name }, GiftBasketTo: func(name string) string { return "Give a basket to " + name }, // l10n:content feature en
	OnlinePeer:     func(name string) string { return name + " · Online" },
	GiftPreviewHit: func(n, i string) string { return n + " received your " + i },
	GiftWait:       func(n string) string { return "Gift sent — waiting for " + n + " to return" }, GiftSeen: func(n string) string { return "Delivered — " + n + " saw it" }, GiftPreviewAway: func(n, i string) string { return n + " will see your gift of " + i + " on returning to Heya" },

	Give: "Give", Basket: "Throw a basket", GiftBasket: "Give a basket", Today: "Gifts today", History: "Who threw or sent me something", Empty: "Nothing yet", Hold: "Hold 0.9 seconds, release to throw 3", Flying: "Flying over", Records: "History", // l10n:content feature en
	Wait: func(n string) string { return "Sent — waiting for " + n + " to return" }, Seen: func(n string) string { return "Landed — " + n + " saw it" },
	GiftHit: func(n, i string) string { return n + " sent you " + i }, GiftAway: func(n, i string) string { return "While you were away, " + n + " sent you " + i }, GiftAlso: func(n, i string) string { return n + " sent you " + i },
	PreviewHit: func(n, i string) string { return n + " was hit by your " + i }, PreviewAway: func(n, i string) string { return n + " will see your " + i + " on returning to Heya" },

	Items: map[string]string{"egg": "egg", "leaf": "leaf", "tomato": "tomato", "flower": "flower", "coffee": "coffee"}, // l10n:content 功能模块的en词条
	One:   enOne,                                                                                                       // l10n:content 功能模块的en词条
	Many: func(item string, n int) string {
		if n == 1 {
			return enOne[item]
		}
		plural := map[string]string{"egg": "eggs", "leaf": "leaves", "tomato": "tomatoes", "flower": "flowers", "coffee": "coffees"}[item] // l10n:content 功能模块的en词条
		return strconv.Itoa(n) + " " + plural
	},
	Hit:      func(name, item string) string { return name + " threw " + item + " at you" },                 // l10n:content 功能模块的en词条
	Away:     func(name, items string) string { return "While you were away, " + name + " threw " + items }, // l10n:content 功能模块的en词条
	Also:     func(name, items string) string { return name + " threw " + items },                           // l10n:content 功能模块的en词条
	Sep:      "; ",                                                                                          // l10n:content 功能模块的en词条
	And:      ", ",                                                                                          // l10n:content 功能模块的en词条
	Back:     "Throw back",                                                                                  // l10n:content 功能模块的en词条
	Button:   "Throw",                                                                                       // l10n:content 功能模块的en词条
	NoAmmo:   "Each one typed right earns one",                                                              // l10n:content 功能模块的en词条
	Ammo:     func(n int) string { return strconv.Itoa(n) + " left to throw" },                              // l10n:content 功能模块的en词条
	Offer:    func(name string) string { return "Throw at " + name + "?" },                                  // l10n:content 功能模块的en词条
	Sent:     func(name string) string { return "Sent — waiting for " + name + " to return" },               // l10n:content 功能模块的en词条
	Failed:   "Didn't go through, try again",                                                                // l10n:content 功能模块的en词条
	Closed:   "They aren't taking throws now",                                                               // l10n:content 功能模块的en词条
	Settings: "Let others throw things at me",                                                               // l10n:content 功能模块的en词条
	Open:     "Open English",                                                                                // l10n:content 功能模块的en词条
	Pick:     "What to throw",                                                                               // l10n:content 功能模块的en词条
}

func tw() *throwTexts {
	if t() == &en {
		return &throwEn
	}
	return &throwZh
}

func oneOrMany(item string, n int) string {
	if n == 1 {
		return tw().One[item]
	}
	return tw().Many(item, n)
}

func receiptText(name, item string, seen bool) string {
	if gift(item) {
		if seen {
			return tw().GiftSeen(name)
		}
		return tw().GiftWait(name)
	}
	if seen {
		return tw().Seen(name)
	}
	return tw().Wait(name)
}
