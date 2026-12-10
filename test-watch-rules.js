// 共享特关规则模块：匹配精度与添加规则的合并语义。
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseWatchSource,
  compileWatchRules,
  getActiveWatchRuleIdSet,
  matchWatchRules,
  mergeWatchRuleInput,
  getWatchAuthorLabel,
  removeWatchRuleKeyword,
  hasActiveWatchMatch
} = require('./watch-rules.js');

test('hasActiveWatchMatch: tagged items need an enabled rule id, legacy tags stay compatible', () => {
  const rules = [{ id: 'on', enabled: true }, { id: 'off', enabled: false }];
  assert.equal(hasActiveWatchMatch({ watchMatched: true, watchRuleIds: ['on'] }, rules), true);
  assert.equal(hasActiveWatchMatch({ watchMatched: true, watchRuleIds: ['off'] }, rules), false);
  assert.equal(hasActiveWatchMatch({ watchMatched: true, watchRuleIds: ['gone'] }, rules), false);
  assert.equal(hasActiveWatchMatch({ watchMatched: true }, rules), true);
  assert.equal(hasActiveWatchMatch({ id: 'plain' }, rules), false);
  assert.equal(hasActiveWatchMatch(null, rules), false);
});

const matches = (source, rule, title = 't') =>
  matchWatchRules({ source, title, summary: '' }, [{ id: 'r', ...rule }]).length > 0;

test('source type: short english terms need a word-bounded prefix, others match substrings', () => {
  assert.equal(matches('X：Waymo (@Waymo)', { source: 'X' }), true);
  assert.equal(matches('x：Waymo (@Waymo)', { source: 'X' }), true);
  assert.equal(matches('Xiaomi：Blog', { source: 'X' }), false);
  assert.equal(matches('Tripo（官方 X）', { source: 'X' }), false);
  assert.equal(matches('IT之家·人工智能', { source: 'IT之家' }), true);
  assert.equal(matches('IT之家·人工智能', { source: '人工智能' }), true);
  assert.equal(matches('Hugging Face 社区博客（混合发现）', { source: 'Hugging Face' }), true);
  assert.equal(matches('公众号：腾讯混元', { source: '公众号' }), true);
});

test('author matches name, handle or alias but not an affiliation or channel note', () => {
  assert.equal(matches('X：Vaibhav Srivastav（OpenAI）(@reach_vb)', { author: 'OpenAI' }), false);
  assert.equal(matches('X：Vaibhav Srivastav（OpenAI）(@reach_vb)', { author: 'Vaibhav' }), true);
  assert.equal(matches('X：可灵 Kling AI (@Kling_ai)', { author: '@kling_ai' }), true);
  assert.equal(matches('X：可灵 Kling AI (@Kling_ai)', { author: '可灵' }), true);
  assert.equal(matches('公众号：昆仑万维（天工）', { author: '天工' }), true);
  assert.equal(matches('Waymo：Blog（网页）', { author: '网页' }), false);
  assert.equal(matches('NVIDIA：Newsroom（RSS）', { author: 'RSS' }), false);
  assert.equal(matches('IT之家·人工智能', { author: 'IT之家' }), true);
});

test('short english keywords match whole words; longer and chinese keywords match substrings', () => {
  assert.equal(matches('S', { keywords: ['AI'] }, 'He said it rains'), false);
  assert.equal(matches('S', { keywords: ['AI'] }, 'OpenAI ships'), false);
  assert.equal(matches('S', { keywords: ['AI'] }, '用AI做视频'), true);
  assert.equal(matches('S', { keywords: ['AI'] }, 'AIs everywhere'), true);
  assert.equal(matches('S', { keywords: ['GPT'] }, 'ChatGPT 上线'), true);
  assert.equal(matches('S', { keywords: ['LLM'] }, 'New LLMs released'), true);
  assert.equal(matches('S', { keywords: ['gpt'] }, 'GPT-5.6 Sol'), true);
  assert.equal(matches('S', { keywords: ['模型'] }, '大模型发布'), true);
  assert.equal(matches('S', { keywords: ['Claude Code'] }, 'Claude Code 6个实用Hook玩法'), true);
});

test('disabled and empty rules never match', () => {
  assert.equal(matches('X：A', { source: 'X', enabled: false }), false);
  assert.equal(matches('X：A', {}), false);
});

test('adding a rule never narrows an existing rule', () => {
  const broad = [{ id: 'a', source: '', author: 'OpenAI', keywords: [], enabled: true }];
  const covered = mergeWatchRuleInput(broad, { author: 'openai', keywords: ['GPT'] });
  assert.equal(covered.outcome, 'covered');
  assert.deepEqual(covered.rules[0].keywords, []);

  const narrow = [{ id: 'a', source: '', author: 'OpenAI', keywords: ['GPT'], enabled: true }];
  const broadened = mergeWatchRuleInput(narrow, { author: 'OpenAI' });
  assert.equal(broadened.outcome, 'broadened');
  assert.deepEqual(broadened.rules[0].keywords, []);

  const merged = mergeWatchRuleInput(narrow, { author: 'OpenAI', keywords: ['Sora, gpt'] });
  assert.equal(merged.outcome, 'merged');
  assert.deepEqual(merged.rules[0].keywords, ['GPT', 'Sora']);
  assert.equal(mergeWatchRuleInput(narrow, { author: 'OpenAI', keywords: ['gpt'] }).outcome, 'duplicate');
});

test('adding next to a disabled rule re-enables it instead of creating an overlapping rule', () => {
  const disabled = [{ id: 'a', source: '', author: 'OpenAI', keywords: ['GPT'], enabled: false }];
  const result = mergeWatchRuleInput(disabled, { author: 'openai', keywords: ['Sora'] }, { id: 'b' });
  assert.equal(result.outcome, 'reenabled');
  assert.deepEqual(result.rules.map(rule => [rule.id, rule.enabled, rule.keywords]), [['a', true, ['GPT', 'Sora']]]);
  const broadened = mergeWatchRuleInput(disabled, { author: 'OpenAI' });
  assert.deepEqual(broadened.rules.map(rule => [rule.enabled, rule.keywords]), [[true, []]]);
});

test('an enabled duplicate wins over a disabled one', () => {
  const rules = [
    { id: 'off', source: '', author: 'OpenAI', keywords: ['GPT'], enabled: false },
    { id: 'on', source: '', author: 'OpenAI', keywords: ['Sora'], enabled: true }
  ];
  const result = mergeWatchRuleInput(rules, { author: 'OpenAI', keywords: ['o3'] });
  assert.equal(result.ruleId, 'on');
  assert.equal(result.rules.find(rule => rule.id === 'off').enabled, false);
});

test('removing the last keyword of a keyword-only rule removes the rule', () => {
  const rules = [{ id: 'a', source: '', author: '', keywords: ['GPT'], enabled: true }];
  assert.deepEqual(removeWatchRuleKeyword(rules, 'a', 0), []);
});

test('notification label uses the author name without notes or handle', () => {
  assert.equal(getWatchAuthorLabel('X：Arthur Mensch（Mistral CEO） (@arthurmensch)'), 'Arthur Mensch');
  assert.equal(getWatchAuthorLabel('IT之家·人工智能'), 'IT之家·人工智能');
});

test('parseWatchSource returns frozen immutable result and handles cache eviction safely', () => {
  const parsed = parseWatchSource('X：可灵 Kling AI (@Kling_ai)');
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(Object.isFrozen(parsed.handles), true);
  assert.equal(Object.isFrozen(parsed.aliases), true);
  assert.deepEqual(Object.keys(parsed), ['sourceType', 'authorText', 'authorName', 'handles', 'aliases']);
  assert.throws(() => { 'use strict'; parsed.sourceType = 'hacked'; }, TypeError);
  parsed.sourceType = 'hacked';
  assert.equal(parsed.sourceType, 'X');
  assert.throws(() => { parsed.handles.push('hacked'); }, TypeError);

  // Exceed 512-entry cache limit and ensure subsequent parses remain accurate
  for (let i = 0; i < 600; i++) {
    const p = parseWatchSource(`公众号：测试账号_${i}（别名_${i}）`);
    assert.equal(p.sourceType, '公众号');
    assert.equal(p.authorName, `测试账号_${i}`);
    assert.deepEqual(p.aliases, [`别名_${i}`]);
  }
  const reparsed = parseWatchSource('X：可灵 Kling AI (@Kling_ai)');
  assert.equal(reparsed.sourceType, 'X');
  assert.deepEqual(reparsed.handles, ['Kling_ai']);
});

test('getActiveWatchRuleIdSet and hasActiveWatchMatch with Set, compiled, and array are 100% equivalent', () => {
  const rules = [
    { id: 'on-1', source: 'X', author: '', keywords: [], enabled: true },
    { id: 'off-1', source: 'X', author: '', keywords: [], enabled: false },
    { id: 'on-2', source: '公众号', author: '天工', keywords: ['AI'], enabled: true },
    { id: 'empty-enabled', enabled: true },
    null
  ];
  const activeSet = getActiveWatchRuleIdSet(rules);
  assert.equal(activeSet instanceof Set, true);
  assert.deepEqual(Array.from(activeSet).sort(), ['empty-enabled', 'on-1', 'on-2']);
  assert.equal(getActiveWatchRuleIdSet(activeSet), activeSet);
  assert.equal(getActiveWatchRuleIdSet(null).size, 0);

  const items = [
    { watchMatched: true, watchRuleIds: ['on-1'] },
    { watchMatched: true, watchRuleIds: ['off-1', 'on-2'] },
    { watchMatched: true, watchRuleIds: ['off-1'] },
    { watchMatched: true, watchRuleIds: ['missing'] },
    { watchMatched: true, watchRuleIds: ['empty-enabled'] },
    { watchMatched: true, watchRuleIds: [] },
    { watchMatched: true },
    { watchMatched: false },
    { id: 'plain' },
    null,
    undefined,
    'corrupted'
  ];

  for (const item of items) {
    assert.equal(hasActiveWatchMatch(item, activeSet), hasActiveWatchMatch(item, rules));
  }

  const compiled = compileWatchRules(rules);
  assert.equal(hasActiveWatchMatch({ watchMatched: true, watchRuleIds: ['on-1'] }, compiled), true);
  assert.equal(hasActiveWatchMatch({ watchMatched: true, watchRuleIds: ['off-1'] }, compiled), false);
});

test('compileWatchRules and matchWatchRules are 100% equivalent across sources, authors, keywords, order, and dirty items', () => {
  const rules = [
    { id: 'r1-any-kw', source: '', author: '', keywords: ['AI', 'Claude Code'], enabled: true },
    { id: 'r2-x-only', source: 'X', author: '', keywords: [], enabled: true },
    { id: 'r3-disabled', source: 'X', author: '', keywords: [], enabled: false },
    { id: 'r4-gzh-alias', source: '公众号', author: '天工', keywords: [], enabled: true },
    { id: 'r5-x-handle', source: 'x', author: '@Kling_ai', keywords: ['模型'], enabled: true },
    { id: 'r6-substring-src', source: '人工智能', author: 'IT之家', keywords: ['GPT'], enabled: true },
    { id: 'r7-any-author', source: '', author: 'Vaibhav', keywords: [], enabled: true },
    { id: 'r8-empty', source: '', author: '', keywords: [], enabled: true },
    { id: 'r9-short-src-2', source: 'AI', author: '', keywords: ['o3'], enabled: true },
    { id: 'r10-hf', source: 'Hugging Face', author: '', keywords: ['LLM'], enabled: true },
    { id: 'r11-at-only', source: 'X', author: '@', keywords: ['视频'], enabled: true }
  ];

  const items = [
    { source: 'X：可灵 Kling AI (@Kling_ai)', title: '新大模型用AI做视频', summary: 'Claude Code 联动' },
    { source: 'X：Vaibhav Srivastav（OpenAI）(@reach_vb)', title: 'He said it rains', summary: 'aisle and OpenAI' },
    { source: 'X：Vaibhav Srivastav（OpenAI）(@reach_vb)', title: 'AIs everywhere', summary: 'OpenAI ships' },
    { source: 'Xiaomi：Blog', title: 'AI update', summary: '' },
    { source: 'Tripo（官方 X）', title: '3D update', summary: '' },
    { source: '公众号：昆仑万维（天工）', title: '天工升级', summary: '发布新功能' },
    { source: 'Waymo：Blog（网页）', title: '网页测试', summary: '' },
    { source: 'NVIDIA：Newsroom（RSS）', title: 'RSS update', summary: '' },
    { source: 'IT之家·人工智能', title: 'ChatGPT 新版本', summary: 'GPT-5 细节' },
    { source: 'Hugging Face 社区博客（混合发现）', title: 'New LLMs released', summary: 'open weights' },
    { source: 'AI：Weekly', title: 'o3 benchmark', summary: 'o3s and o3-mini' },
    { source: 'AIX：Weekly', title: 'o3 benchmark', summary: '' },
    { source: '', title: 'Claude Code', summary: '' },
    { source: null, title: 123, summary: undefined },
    {},
    null,
    undefined,
    'not-an-object'
  ];

  const compiled = compileWatchRules(rules);
  assert.equal(compiled.enabledRules.length, 9);
  assert.equal(compiled.activeRuleIds.size, 9);

  for (const item of items) {
    const legacyRes = matchWatchRules(item, rules);
    const compiledRes = compiled.match(item);
    const delegatedRes = matchWatchRules(item, compiled);
    assert.deepEqual(compiledRes.map(r => r.id), legacyRes.map(r => r.id));
    assert.deepEqual(delegatedRes.map(r => r.id), legacyRes.map(r => r.id));
    assert.deepEqual(compiledRes, legacyRes);
  }

  // Verify exact priority ordering when all three source buckets match the same item
  const multiHit = compiled.match(items[0]).map(r => r.id);
  assert.deepEqual(multiHit, ['r1-any-kw', 'r2-x-only', 'r5-x-handle', 'r11-at-only']);
});

test('performance regression: 2500 heavy items x 50 rules with compileWatchRules', () => {
  const rules = [];
  for (let i = 0; i < 50; i++) {
    if (i % 5 === 0) {
      rules.push({ id: `wr_${i}`, source: 'X', author: `@author_${i}`, keywords: ['AI', `kw_${i}`], enabled: true });
    } else if (i % 5 === 1) {
      rules.push({ id: `wr_${i}`, source: '公众号', author: `公众号作者_${i}`, keywords: [`中文词_${i}`, 'GPT'], enabled: true });
    } else if (i % 5 === 2) {
      rules.push({ id: `wr_${i}`, source: 'Hugging Face', author: '', keywords: [`model_${i}`, 'LLM'], enabled: true });
    } else if (i % 5 === 3) {
      rules.push({ id: `wr_${i}`, source: '', author: `SpecialAuthor_${i}`, keywords: [], enabled: true });
    } else {
      rules.push({ id: `wr_${i}`, source: '', author: '', keywords: [`rare_topic_${i}`, `rare_cn_${i}`], enabled: true });
    }
  }

  const baseSummary = '这是一段用于性能回归验证的长摘要内容，包含常见技术描述、模型评测与行业分析，确保长文本小写化不会在内层循环重复执行。'.repeat(25);
  const sources = [];
  for (let s = 0; s < 100; s++) {
    if (s % 3 === 0) sources.push(`X：Author ${s}（Org ${s}）(@author_${s})`);
    else if (s % 3 === 1) sources.push(`公众号：公众号作者_${s}（产品_${s}）`);
    else sources.push(`IT之家·人工智能`);
  }

  const items = [];
  for (let i = 0; i < 2500; i++) {
    items.push({
      id: `item_${i}`,
      source: sources[i % sources.length],
      title: i % 25 === 0 ? `Major AI and rare_topic_${i % 50} launch` : `Regular tech news update #${i}`,
      summary: baseSummary
    });
  }

  const compiled = compileWatchRules(rules);
  // Warm up JIT slightly
  for (let i = 0; i < 100; i++) compiled.match(items[i]);

  const start = performance.now();
  let totalMatches = 0;
  for (let i = 0; i < items.length; i++) {
    totalMatches += compiled.match(items[i]).length;
  }
  const elapsedMs = performance.now() - start;

  assert.equal(totalMatches > 0, true);
  // Baseline was ~235ms; compiled should comfortably finish under 120ms even on slow CI machines
  assert.equal(elapsedMs < 120, true, `expected 2500x50 compiled match < 120ms, got ${elapsedMs.toFixed(2)}ms`);

  // Spot-check equivalence against uncompiled matchWatchRules on sample slice
  for (let i = 0; i < 60; i++) {
    const idx = (i * 41) % items.length;
    assert.deepEqual(
      compiled.match(items[idx]).map(r => r.id),
      matchWatchRules(items[idx], rules).map(r => r.id)
    );
  }
});
