# 网页演示版加载页

index.html 只是 Heya 网页版的加载壳：下载中、手机上请用电脑、没能打开三种样子，由脚本切换；之后整页是 mygo 画的 App 画布。

```gate
ignore: B13   # textarea 是 mygo 画布的隐形输入框（收键盘和输入法），焦点由 App 自己画
ignore: C09   # 同一个隐形输入框，没有可见标签；读屏用的是 App 自己的无障碍树
ignore: S01   # 三种样子（#loading #small #failed）由脚本按下载结果切换，不读 ?state=
```
