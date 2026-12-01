#!/usr/bin/env python3
"""Tests for check_readme.py: python3 scripts/test_check_readme.py"""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name('check_readme.py')

ZH = """# demo

[English](README.md) | [中文](README.zh-CN.md)

## 解决什么问题

见[使用指南](docs/guide.zh-CN.md#自定义)。

```bash
## 代码块里的不算标题
[坏链接](nope.md)
```

## 快速上手
"""

EN = """# demo

[English](README.md) | [中文](README.zh-CN.md)

## What it solves

See the [guide](docs/guide.md#customize).

## Quick start
"""

GUIDE_ZH = "# 使用指南\n\n[返回](../README.zh-CN.md)\n\n## 自定义\n"
GUIDE_EN = "# Guide\n\n[Back](../README.md)\n\n## Customize\n"


def run(files, *extra):
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        for name, text in files.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text, encoding='utf-8')
        r = subprocess.run([sys.executable, str(SCRIPT), d, *extra], capture_output=True, text=True)
        return r.returncode, r.stdout


APACHE = '\n                                 Apache License\n                           Version 2.0, January 2004\n'
SHIELD = 'Required Notice: Copyright (c) 2026 Example Author\n\n# PolyForm Shield License 1.0.0\n'
BASE = {'README.zh-CN.md': ZH + '\n许可证：[Apache-2.0](LICENSE)。\n', 'README.md': EN + '\nLicense: [Apache-2.0](LICENSE).\n',
        'LICENSE': APACHE, 'docs/guide.zh-CN.md': GUIDE_ZH, 'docs/guide.md': GUIDE_EN}


class CheckReadme(unittest.TestCase):
    def test_clean_pair_passes(self):
        rc, out = run(BASE)
        self.assertEqual(rc, 0, out)

    def test_heading_count_mismatch(self):
        rc, out = run({**BASE, 'README.md': BASE['README.md'] + '\n## Extra\n'})
        self.assertEqual(rc, 1)
        self.assertIn('二级标题数量', out)

    def test_missing_language_switch(self):
        rc, out = run({**BASE, 'README.md': BASE['README.md'].replace(' | [中文](README.zh-CN.md)', '')})
        self.assertEqual(rc, 1)
        self.assertIn('语言切换', out)

    def test_broken_link_and_anchor(self):
        rc, out = run({**BASE, 'README.zh-CN.md': BASE['README.zh-CN.md'].replace('#自定义', '#不存在') + '\n[x](docs/missing.md)\n'})
        self.assertEqual(rc, 1)
        self.assertIn('锚点不存在', out)
        self.assertIn('链接目标不存在', out)

    def test_forbidden_term_in_linked_doc(self):
        rc, out = run({**BASE, 'docs/guide.md': GUIDE_EN + 'uses HiddenRelay\n'}, '--forbid', 'hiddenrelay')
        self.assertEqual(rc, 1)
        self.assertIn('docs/guide.md:6', out)

    def test_single_readme_mode(self):
        rc, out = run({'README.md': '# x\n\n## A\n'}, '--zh', '', '--no-license')
        self.assertEqual(rc, 0, out)
        rc, out = run({'README.zh-CN.md': '# x\n\n## 甲\n'}, '--en', '', '--no-license')
        self.assertEqual(rc, 0, out)
        rc, out = run({'README.md': '# x\n'}, '--zh', '', '--en', '')
        self.assertEqual(rc, 2)

    def test_readme_names_wrong_license(self):
        rc, out = run({**BASE, 'README.md': BASE['README.md'].replace('Apache-2.0', 'MIT')})
        self.assertEqual(rc, 1)
        self.assertIn('README.md 没有提到 LICENSE 里的许可证 Apache-2.0', out)

    def test_missing_license_file(self):
        files = dict(BASE)
        del files['LICENSE']
        rc, out = run(files)
        self.assertEqual(rc, 1)
        self.assertIn('缺少 LICENSE', out)

    def test_shield_needs_required_notice(self):
        readme = {'README.zh-CN.md': ZH + '\n采用 [PolyForm Shield 1.0.0](LICENSE)。\n',
                  'README.md': EN + '\n[PolyForm Shield 1.0.0](LICENSE).\n'}
        rc, out = run({**BASE, **readme, 'LICENSE': SHIELD})
        self.assertEqual(rc, 0, out)
        rc, out = run({**BASE, **readme, 'LICENSE': SHIELD.split('\n', 2)[2]})
        self.assertEqual(rc, 1)
        self.assertIn('Required Notice', out)


if __name__ == '__main__':
    unittest.main()
