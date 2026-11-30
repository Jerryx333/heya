#!/usr/bin/env python3
# 用途：检查 Android 页面资源、模块边界与 Warm 正文对比度。
# 运行：python3 scripts/check-ui.py（在 apps/android）。依赖：Python 3 标准库。
from pathlib import Path
import re
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[1]
count = 0
for english in root.glob('*/src/*/res/values/strings.xml'):
    chinese = english.parent.parent / 'values-b+zh+Hans/strings.xml'
    assert chinese.is_file(), f'缺少简体中文资源：{english}'
    def keys(path):
        elements = ET.parse(path).getroot()
        result = {e.attrib['name'] for e in elements}
        assert len(result) == len(elements), f'重复键：{path}'
        return result
    assert keys(english) == keys(chinese), f'中英文键不一致：{english}'
    count += len(keys(english))
for source in (root / 'screens/src/main/kotlin').rglob('*.kt'):
    text = source.read_text()
    assert 'ai.heya.android.engine' not in text, f'页面越界：{source}'
    assert not re.search(r'\bText\(\s*"', text), f'界面硬编码文字：{source}'
    assert not re.search(r'\b(?:label|contentDescription)\s*=\s*"', text), f'界面硬编码标签：{source}'
    assert len(text.splitlines()) <= 800, f'文件超行数：{source}'

def luminance(value):
    rgb = [(value >> shift & 255) / 255 for shift in (16, 8, 0)]
    return sum((x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4) * w for x, w in zip(rgb, (.2126, .7152, .0722)))
def contrast(a, b):
    x, y = sorted((luminance(a), luminance(b)))
    return (y + .05) / (x + .05)
for inks, grounds in [([0x2B2420, 0x6B5E53, 0xA33F2B], [0xFAF6F0, 0xFFFDF9, 0xF3ECE3]), ([0xECE3D9, 0xB3A497, 0xD9826E], [0x1A1512, 0x231D19, 0x2C2520])]:
    for ink in inks:
        for ground in grounds:
            assert contrast(ink, ground) >= 4.5, f'对比度不足：{ink:x}/{ground:x}'
for ink, ground in [(0xFFFAF4, 0xBA4A2A), (0x1A1512, 0xDF7A55)]:
    assert contrast(ink, ground) >= 4.5
assert 'FakeHeya' not in (root / 'app/src/release/kotlin/ai/heya/android/DemoGraph.kt').read_text()
print(f'通过：{count} 个双语词条、screens 模块边界、界面文字和 Warm 正文对比度。')
