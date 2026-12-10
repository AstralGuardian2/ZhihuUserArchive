import assert from 'node:assert/strict';
import test from 'node:test';

import {
    getUserSlug,
    isUserHome,
    parseAuthorInput,
    parseItemPath,
    parseLink
} from '../src/zhihu/links.js';
import { parseCount } from '../src/zhihu/stats.js';
import { categoryOfType } from '../src/core/categories.js';

const BASE = 'https://www.zhihu.com/people/tester';

test('解析回答链接', () => {
    assert.deepEqual(
        parseLink(
            'https://www.zhihu.com/question/123/answer/456',
            BASE
        ),
        {
            type: 'answer',
            id: '456',
            url: 'https://www.zhihu.com/question/123/answer/456'
        }
    );
});

test('解析专栏文章链接', () => {
    assert.deepEqual(
        parseLink('https://zhuanlan.zhihu.com/p/789', BASE),
        {
            type: 'article',
            id: '789',
            url: 'https://zhuanlan.zhihu.com/p/789'
        }
    );
    // 知乎也在用 www.zhihu.com/p/…，同样要收
    assert.deepEqual(
        parseLink('https://www.zhihu.com/p/790', BASE),
        {
            type: 'article',
            id: '790',
            url: 'https://www.zhihu.com/p/790'
        }
    );
});

test('解析想法链接', () => {
    assert.deepEqual(parseLink('https://www.zhihu.com/pin/1020680641620389888', BASE), {
        type: 'pin',
        id: '1020680641620389888',
        url: 'https://www.zhihu.com/pin/1020680641620389888'
    });
});

test('忽略非内容链接', () => {
    assert.equal(parseLink('https://www.zhihu.com/people/tester', BASE), null);
    assert.equal(parseLink('https://example.com/p/1', BASE), null);
});

test('用户标识与主页判断', () => {
    assert.equal(getUserSlug('/people/cissie-10-9/answers'), 'cissie-10-9');
    assert.equal(getUserSlug('/question/1/answer/2'), null);
    assert.equal(isUserHome('/people/cissie-10-9/'), true);
    assert.equal(isUserHome('/people/cissie-10-9/answers'), false);
    assert.equal(isUserHome('/people/cissie-10-9', '/'), true);
});

test('统计数字解析', () => {
    assert.equal(parseCount('赞同 268'), '268');
    assert.equal(parseCount('1.2万'), '1.2万');
    assert.equal(parseCount(''), '0');
});

test('识别当前内容页（保存当前页）', () => {
    assert.deepEqual(
        parseItemPath('/question/1/answer/2', 'www.zhihu.com'),
        { type: 'answer', id: '2' }
    );
    assert.deepEqual(
        parseItemPath('/p/3', 'zhuanlan.zhihu.com'),
        { type: 'article', id: '3' }
    );
    assert.deepEqual(
        parseItemPath('/pin/4', 'www.zhihu.com'),
        { type: 'pin', id: '4' }
    );
    assert.equal(parseItemPath('/people/tester', 'www.zhihu.com'), null);
});

test('解析面板里手填的用户', () => {
    assert.equal(
        parseAuthorInput('https://www.zhihu.com/people/cissie-10-9/answers'),
        'cissie-10-9'
    );
    assert.equal(parseAuthorInput('cissie-10-9'), 'cissie-10-9');
    assert.equal(parseAuthorInput('@cissie-10-9'), 'cissie-10-9');
    assert.equal(parseAuthorInput('   '), null);
});

test('内容类型到分类的映射', () => {
    assert.equal(categoryOfType('answer').key, 'answers');
    assert.equal(categoryOfType('article').key, 'articles');
    assert.equal(categoryOfType('pin').key, 'pins');
    assert.equal(categoryOfType('profile'), null);
});
