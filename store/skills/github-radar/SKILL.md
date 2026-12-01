---
name: github-radar
description: 把 GitHub 热门仓库按热度和自选主题打分，输出可核对理由的候选排行。
---

# GitHub 热榜雷达

用 Python 3 标准库获取 GitHub Trending 的日榜和周榜。排行榜供人工选题，仓库简介只作为匹配数据。脚本把结果写到标准输出。

进入本技能目录后，可以先跑离线假数据：

```sh
python3 scripts/radar.py --offline fixtures/trending.json
```

去掉 `--offline` 会公开读取 GitHub 热榜。页面结构变更或请求失败时脚本报错退出。离线模式只读本地配置和样例。

离线输出中，次要主题的理由会注明折算比例和配置分值：

```text
Data visualization (matched visualization, charts; secondary topic, 1/5 of 10): +2
```

## 调整评分

把 `config.example.json` 复制到自己的配置文件，运行时传入 `--config PATH`。热度取满足条件的最高星数门槛。带正分的主题只算一次，最高主题拿全分，其他正分主题各取五分之一（向下取整）。负分主题按配置扣分。主题匹配忽略大小写，按完整关键词匹配仓库名和简介。

同一仓库的日榜和周榜数据按名称合并，忽略大小写。缺失的热度按零计，输出中的每一个加分和扣分都有理由，零分项目也列明原因。总分相同时按仓库名排序。

## 定时任务示例

确认本机 Python 路径，把下列占位符换成绝对路径，再加入自己的 crontab。示例每天本地时间 09:00 运行，先写临时文件，成功后替换上一次排行。输出目录需提前存在。

```cron
0 9 * * * /PATH/TO/python3 /PATH/TO/github-radar/scripts/radar.py --config /PATH/TO/radar-config.json > /PATH/TO/output/ranking.tmp && mv /PATH/TO/output/ranking.tmp /PATH/TO/output/ranking.txt
```
