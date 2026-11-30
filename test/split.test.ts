import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split } from '../src/outbox/split.ts';

function balanced(parts: string[]) {
  for (const part of parts) {
    assert.ok(part.length <= 2000);
    let marker: string | undefined;
    for (const line of part.split('\n')) {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r$/, ''));
      if (!match) continue;
      if (!marker) marker = match[1];
      else if (match[1][0] === marker[0] && match[1].length >= marker.length && !match[2].trim()) marker = undefined;
    }
    assert.equal(marker, undefined);
  }
}

test('split: empty, exact limit and long single line preserve every character', () => {
  assert.deepEqual(split(''), ['']);
  assert.deepEqual(split('x'.repeat(2000)), ['x'.repeat(2000)]);
  const text = 'x'.repeat(6001);
  const parts = split(text);
  assert.deepEqual(parts.map(part => part.length), [2000, 2000, 2000, 1]);
  assert.equal(parts.join(''), text);
});

test('split: prefers paragraphs, then newlines without discarding whitespace', () => {
  const text = 'a'.repeat(1000) + '\n\n' + 'b'.repeat(500) + '\n' + 'c'.repeat(1000);
  const parts = split(text);
  assert.equal(parts[0], 'a'.repeat(1000) + '\n\n');
  assert.equal(parts.join(''), text);
  const lines = 'a'.repeat(1200) + '\n' + 'b'.repeat(1200);
  assert.equal(split(lines)[0], 'a'.repeat(1200) + '\n');
  assert.equal(split(lines).join(''), lines);
});

test('split: Chinese, surrogate pairs, combining marks and emoji stay in grapheme units', () => {
  const text = '中'.repeat(1999) + '😀e\u0301👩🏽‍💻🇨🇳'.repeat(800);
  const parts = split(text);
  const ends = new Set(Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), s => s.index + s.segment.length));
  let end = 0;
  for (const part of parts) { assert.ok(part.length <= 2000); end += part.length; assert.ok(ends.has(end)); }
  assert.equal(parts.join(''), text);
});

test('split: code spanning many chunks reopens its language and preserves exact source', () => {
  for (const marker of ['```', '~~~~']) {
    for (const code of ['x'.repeat(9500), Array.from({ length: 100 }, (_, i) => `const n${i} = "${'x'.repeat(80)}";`).join('\n')]) {
      const opening = marker + 'js';
      const text = opening + '\n' + code + '\n' + marker;
      const parts = split(text);
      assert.ok(parts.length >= 5);
      balanced(parts);
      const original = parts.map((part, i) => {
        if (i > 0) { assert.ok(part.startsWith(opening + '\n')); part = part.slice(opening.length + 1); }
        if (i < parts.length - 1) { assert.ok(part.endsWith('\n' + marker)); part = part.slice(0, -(marker.length + 1)); }
        return part;
      }).join('');
      assert.equal(original, text);
    }
  }
});

test('split: multiple blocks, fence-like code, CRLF and unterminated code are balanced', () => {
  const text = 'intro\r\n\r\n```js\r\n' + 'x\n'.repeat(1500) + '```not-a-close\n' + '```\r\n\r\n~~~python\n' + 'y\n'.repeat(1500) + '~~~\nend';
  const parts = split(text);
  balanced(parts);
  const strip = (value: string) => value.split('\n').filter(line => !/^\s*(`{3,}|~{3,})/.test(line) && line.trim()).join('\n');
  assert.equal(strip(parts.join('\n')), strip(text));
  assert.deepEqual(split('```js\nhello'), ['```js\nhello']);
});

test('split: oversized graphemes and fence lines hard split without throwing', () => {
  const cluster = 'e' + '\u0301'.repeat(2100);
  assert.equal(split(cluster).join(''), cluster);
  assert.deepEqual(split(cluster).map(p => p.length), [2000, 101]);
  for (const text of ['```' + 'j'.repeat(2100) + '\ncode\n```', '`'.repeat(2100) + '\ncode\n' + '`'.repeat(2100), '```\n' + cluster + '😀'.repeat(2100) + '\n```']) {
    const parts = split(text);
    balanced(parts);
    for (const part of parts) {
      assert.ok(!/[\uD800-\uDBFF]$/.test(part));
      assert.ok(!/^[\uDC00-\uDFFF]/.test(part));
    }
    assert.ok(parts.join('').includes('code') || parts.join('').includes('e'));
  }
});


test('split: review short fence-like body is byte-for-byte unchanged', () => {
  const text = '```js\n```' + 'q'.repeat(1000) + '\nend\n```';
  assert.deepEqual(split(text), [text]);
  assert.deepEqual(split('```' + 'q'.repeat(1997)), ['```' + 'q'.repeat(1997)]);
});

test('split: long fence-like code body is preserved without normalization', () => {
  const body = '```' + 'q'.repeat(1000) + '\nend\n' + 'x'.repeat(3000);
  const text = '```js\n' + body + '\n```';
  const parts = split(text);
  balanced(parts);
  const restored = parts.map((part, i) => {
    if (i > 0) part = part.slice('```js\n'.length);
    if (i < parts.length - 1) part = part.slice(0, -4);
    return part;
  }).join('');
  assert.equal(restored, text);
});

test('split: review inline backticks never become a continuation fence', () => {
  for (const padding of [1988, 1989, 1990, 1991, 1992]) {
    const text = '```js\n' + 'a'.repeat(padding) + '```\n' + 'b'.repeat(3000) + '\n```';
    const parts = split(text);
    balanced(parts);
    const norm = (s: string) => s.split('\n').filter(line => !/^```[\w-]*$/.test(line)).join('');
    assert.equal(norm(parts.join('\n')), norm(text));
  }
});

for (const marker of ['```', '~~~']) {
  for (const inCode of [false, true]) {
    test(`G9 3000 ${marker[0]} markers in ${inCode ? 'code' : 'plain text'} hard split safely`, () => {
      const opening = marker + 'js\n';
      const body = 'x' + marker[0].repeat(3000) + 'x';
      const text = inCode ? opening + body + '\n' + marker : body;
      let parts: string[] = [];
      assert.doesNotThrow(() => { parts = split(text); });
      assert.ok(parts.length > 1);
      balanced(parts);
      assert.ok(parts.slice(1).some(part => part.startsWith((inCode ? opening : '') + '\u200B')));
      const restored = parts.map((part, i) => {
        if (inCode && i > 0) {
          assert.ok(part.startsWith(opening));
          part = part.slice(opening.length);
        }
        if (inCode && i < parts.length - 1) {
          assert.ok(part.endsWith('\n' + marker));
          part = part.slice(0, -(marker.length + 1));
        }
        return part.replaceAll('\u200B', '');
      }).join('');
      assert.equal(restored, text);
    });
  }
}

test('G9 fallback counts continuation protection and never splits surrogate pairs', () => {
  for (const marker of ['`', '~']) {
    const text = 'x' + marker.repeat(3997) + '😀' + marker.repeat(1000) + 'x';
    const parts = split(text);
    balanced(parts);
    for (const part of parts) {
      assert.ok(!/[\uD800-\uDBFF]$/.test(part));
      assert.ok(!/^[\uDC00-\uDFFF]/.test(part.replaceAll('\u200B', '')));
    }
    assert.equal(parts.map(part => part.replaceAll('\u200B', '')).join(''), text);
  }
  for (const text of ['x'.repeat(3000), 'x'.repeat(2000) + '```x']) {
    assert.ok(split(text).every(part => !part.includes('\u200B')));
    assert.equal(split(text).join(''), text);
  }
});

test('split: the limit is a parameter; 2000 by default, Infinity keeps the text whole', () => {
  const texts = ['x'.repeat(6001), '```js\n' + 'const a = 1;\n'.repeat(700) + '```\n' + 'tail\n\n'.repeat(400), '中'.repeat(1999) + '😀'.repeat(900)];
  for (const text of texts) {
    assert.ok(text.length > 2000);
    assert.deepEqual(split(text, 2000), split(text));
    assert.ok(split(text).length > 1);
    assert.deepEqual(split(text, Infinity), [text]);
  }
  assert.deepEqual(split('', Infinity), ['']);
});
