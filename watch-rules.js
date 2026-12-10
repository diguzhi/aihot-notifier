// 特关规则：规则归一化、匹配与输入合并。后台与弹窗共享，避免两份实现漂移。
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.WatchRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const SHORT_ASCII_TERM = /^[a-z0-9_]{1,2}$/;
  // 来源括号里的发布渠道标注，不是账号或产品别名。
  const CHANNEL_NOTE = /^(网页|网页版|官网|博客|rss|官方.*|混合发现)$/i;
  const PARSE_WATCH_SOURCE_CACHE_LIMIT = 512;
  const parseWatchSourceCache = new Map();

  function splitWatchKeywords(value) {
    if (Array.isArray(value)) return value.flatMap(v => splitWatchKeywords(v)).filter(Boolean);
    return String(value || '').split(/[,，]/).map(v => v.trim()).filter(Boolean);
  }

  function normalizeText(value) {
    return String(value || '').trim().toLowerCase();
  }

  function isSetLike(value) {
    return value instanceof Set || (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof value.has === 'function' &&
      typeof value.size === 'number'
    );
  }

  // 保留停用规则和用户顺序（顺序即优先级）；丢弃没有任何条件的空规则。
  function normalizeWatchRuleList(rules) {
    if (!Array.isArray(rules)) return [];
    return rules.map((rule, index) => ({
      id: String(rule?.id || `wr_${index}`),
      source: String(rule?.source || '').trim(),
      author: String(rule?.author || '').trim(),
      keywords: splitWatchKeywords(rule?.keywords),
      enabled: rule?.enabled !== false,
      createdAt: rule?.createdAt || ''
    })).filter(rule => rule.source || rule.author || rule.keywords.length > 0);
  }

  function getEnabledWatchRules(rules) {
    return normalizeWatchRuleList(rules).filter(rule => rule.enabled);
  }

  function getActiveWatchRuleIdSet(rules) {
    if (isSetLike(rules)) return rules;
    const activeRuleIds = new Set();
    if (!Array.isArray(rules)) return activeRuleIds;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if (rule && rule.enabled !== false) {
        activeRuleIds.add(String(rule.id || ''));
      }
    }
    return activeRuleIds;
  }

  // 来源格式示例：「X：Philipp Schmid（Google DeepMind 开发者体验） (@_philschmid)」、
  // 「公众号：昆仑万维（天工）」、「IT之家·人工智能」（无冒号时整串既是来源也是作者）。
  function parseWatchSourceInternal(source) {
    const raw = typeof source === 'string' ? source : String(source || '');
    const cached = parseWatchSourceCache.get(raw);
    if (cached) return cached;

    const text = raw.trim();
    const separator = text.search(/[:：]/);
    const sourceType = separator < 0 ? text : text.slice(0, separator).trim();
    const authorText = separator < 0 ? text : text.slice(separator + 1).trim();
    const handles = Array.from(authorText.matchAll(/@([A-Za-z0-9_]+)/g), match => match[1]);
    const parentheticals = Array.from(authorText.matchAll(/[（(]([^（）()]*)[）)]/g), match => match[1].trim())
      .filter(value => value && !value.startsWith('@') && !CHANNEL_NOTE.test(value));
    const authorName = authorText.replace(/\s*[（(][^（）()]*[）)]/g, '').trim() || authorText;
    // 带 @handle 的个人账号里，括号是任职说明（如「（OpenAI）」），不作为作者别名；
    // 其它来源里的括号通常是产品或账号别名（如「（天工）」），仍可匹配。
    const aliases = handles.length > 0 ? [] : parentheticals;

    const publicResult = Object.freeze({
      sourceType,
      authorText,
      authorName,
      handles: Object.freeze(handles),
      aliases: Object.freeze(aliases)
    });

    const sourceTypeLower = sourceType.toLowerCase();
    const handlesLowerSet = handles.length > 0 ? new Set(handles.map(normalizeText)) : null;
    const authorCandidatesLower = [authorName.toLowerCase()];
    for (let i = 0; i < aliases.length; i++) {
      authorCandidatesLower.push(aliases[i].toLowerCase());
    }

    const entry = {
      publicResult,
      sourceTypeLower,
      handlesLowerSet,
      authorCandidatesLower
    };

    if (parseWatchSourceCache.size >= PARSE_WATCH_SOURCE_CACHE_LIMIT) {
      parseWatchSourceCache.delete(parseWatchSourceCache.keys().next().value);
    }
    parseWatchSourceCache.set(raw, entry);
    return entry;
  }

  function parseWatchSource(source) {
    return parseWatchSourceInternal(source).publicResult;
  }

  function isAsciiWordCode(code) {
    return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95;
  }

  function includesNormalizedTerm(textLower, termLower, isShortAscii) {
    if (!termLower) return true;
    if (!isShortAscii) return textLower.includes(termLower);
    const termLen = termLower.length;
    const textLen = textLower.length;
    for (let index = textLower.indexOf(termLower); index >= 0; index = textLower.indexOf(termLower, index + 1)) {
      if (index > 0 && isAsciiWordCode(textLower.charCodeAt(index - 1))) continue;
      const end = index + termLen;
      if (end < textLen) {
        const nextCode = textLower.charCodeAt(end);
        if (isAsciiWordCode(nextCode)) {
          if (nextCode !== 115 || (end + 1 < textLen && isAsciiWordCode(textLower.charCodeAt(end + 1)))) {
            continue;
          }
        }
      }
      return true;
    }
    return false;
  }

  // 1–2 个字符的英文/数字短词（如 AI、X）按整词匹配（允许复数 s），避免 AI 命中 said；
  // 更长的词和中文按子串匹配，保证 GPT 命中 ChatGPT。
  function includesTerm(haystack, needle) {
    const text = normalizeText(haystack);
    const term = normalizeText(needle);
    return includesNormalizedTerm(text, term, SHORT_ASCII_TERM.test(term));
  }

  function matchesNormalizedSourceType(sourceTypeLower, termLower, isShortAscii) {
    if (!termLower) return true;
    if (!isShortAscii) return sourceTypeLower.includes(termLower);
    if (!sourceTypeLower.startsWith(termLower)) return false;
    return termLower.length >= sourceTypeLower.length || !isAsciiWordCode(sourceTypeLower.charCodeAt(termLower.length));
  }

  // 来源类型：英文短词（如 X）只按前缀 + 词边界匹配，不命中「Xiaomi」或「Tripo（官方 X）」；
  // 其它来源按子串匹配，「人工智能」可命中「IT之家·人工智能」。
  function matchesSourceType(sourceType, needle) {
    const text = normalizeText(sourceType);
    const term = normalizeText(needle);
    return matchesNormalizedSourceType(text, term, SHORT_ASCII_TERM.test(term));
  }

  function matchesAuthorParts(parts, needle) {
    const handleTerm = normalizeText(needle).replace(/^@/, '');
    if (!handleTerm) return true;
    if (parts.handlesLowerSet && parts.handlesLowerSet.has(handleTerm)) return true;
    const nameTerm = normalizeText(handleTerm);
    const isShortAscii = SHORT_ASCII_TERM.test(nameTerm);
    const candidates = parts.authorCandidatesLower;
    for (let i = 0; i < candidates.length; i++) {
      if (includesNormalizedTerm(candidates[i], nameTerm, isShortAscii)) return true;
    }
    return false;
  }

  function matchesCompiledAuthor(parts, compiledRule) {
    if (!compiledRule.hasAuthor) return true;
    if (parts.handlesLowerSet && parts.handlesLowerSet.has(compiledRule.authorHandleTerm)) {
      return true;
    }
    const candidates = parts.authorCandidatesLower;
    for (let i = 0; i < candidates.length; i++) {
      if (includesNormalizedTerm(candidates[i], compiledRule.authorNameTerm, compiledRule.authorNameIsShortAscii)) {
        return true;
      }
    }
    return false;
  }

  function extractLeadingShortAsciiToken(sourceTypeLower) {
    const len = sourceTypeLower.length;
    if (len === 0 || !isAsciiWordCode(sourceTypeLower.charCodeAt(0))) return '';
    if (len === 1 || !isAsciiWordCode(sourceTypeLower.charCodeAt(1))) return sourceTypeLower[0];
    if (len === 2 || !isAsciiWordCode(sourceTypeLower.charCodeAt(2))) return sourceTypeLower.slice(0, 2);
    return '';
  }

  function compileSingleRule(rule, order) {
    const sourceLower = normalizeText(rule.source);
    const sourceIsShortAscii = Boolean(sourceLower) && SHORT_ASCII_TERM.test(sourceLower);
    const authorHandleTerm = normalizeText(rule.author).replace(/^@/, '');
    const authorNameTerm = normalizeText(authorHandleTerm);
    const authorNameIsShortAscii = Boolean(authorNameTerm) && SHORT_ASCII_TERM.test(authorNameTerm);
    const keywords = [];
    for (let i = 0; i < rule.keywords.length; i++) {
      const termLower = normalizeText(rule.keywords[i]);
      if (!termLower) continue;
      keywords.push({
        termLower,
        isShortAscii: SHORT_ASCII_TERM.test(termLower)
      });
    }
    return {
      order,
      rule,
      hasSource: Boolean(sourceLower),
      sourceLower,
      sourceIsShortAscii,
      hasAuthor: Boolean(authorHandleTerm),
      authorHandleTerm,
      authorNameTerm,
      authorNameIsShortAscii,
      keywords
    };
  }

  function compileWatchRules(rules) {
    const enabledRules = getEnabledWatchRules(rules);
    const activeRuleIds = getActiveWatchRuleIdSet(enabledRules);
    const anySourceRules = [];
    const shortSourceBuckets = new Map();
    const substringSourceRules = [];

    for (let i = 0; i < enabledRules.length; i++) {
      const compiled = compileSingleRule(enabledRules[i], i);
      if (!compiled.hasSource) {
        anySourceRules.push(compiled);
      } else if (compiled.sourceIsShortAscii) {
        let bucket = shortSourceBuckets.get(compiled.sourceLower);
        if (!bucket) {
          bucket = [];
          shortSourceBuckets.set(compiled.sourceLower, bucket);
        }
        bucket.push(compiled);
      } else {
        substringSourceRules.push(compiled);
      }
    }

    const candidatesBySourceType = new Map();
    const planByRawSource = new Map();

    function getSourceTypeCandidates(sourceTypeLower) {
      let candidates = candidatesBySourceType.get(sourceTypeLower);
      if (candidates) return candidates;

      const shortToken = shortSourceBuckets.size > 0
        ? extractLeadingShortAsciiToken(sourceTypeLower)
        : '';
      const shortBucket = shortToken ? shortSourceBuckets.get(shortToken) : null;

      if (!shortBucket && substringSourceRules.length === 0) {
        candidates = anySourceRules;
      } else {
        candidates = anySourceRules.slice();
        if (shortBucket) {
          for (let i = 0; i < shortBucket.length; i++) {
            candidates.push(shortBucket[i]);
          }
        }
        for (let i = 0; i < substringSourceRules.length; i++) {
          const rule = substringSourceRules[i];
          if (sourceTypeLower.includes(rule.sourceLower)) {
            candidates.push(rule);
          }
        }
        if (candidates.length > 1) {
          candidates.sort((a, b) => a.order - b.order);
        }
      }

      if (candidatesBySourceType.size >= PARSE_WATCH_SOURCE_CACHE_LIMIT) {
        candidatesBySourceType.delete(candidatesBySourceType.keys().next().value);
      }
      candidatesBySourceType.set(sourceTypeLower, candidates);
      return candidates;
    }

    function getSourcePlan(rawSource) {
      let plan = planByRawSource.get(rawSource);
      if (plan) return plan;

      const parts = parseWatchSourceInternal(rawSource);
      const sourceCandidates = getSourceTypeCandidates(parts.sourceTypeLower);
      const passed = [];
      let hasKeywordRules = false;
      for (let i = 0; i < sourceCandidates.length; i++) {
        const compiled = sourceCandidates[i];
        if (!matchesCompiledAuthor(parts, compiled)) continue;
        passed.push(compiled);
        if (compiled.keywords.length > 0) hasKeywordRules = true;
      }

      plan = hasKeywordRules
        ? { hasKeywordRules: true, candidates: passed, unconditionalRules: null }
        : { hasKeywordRules: false, candidates: null, unconditionalRules: passed.map(entry => entry.rule) };

      if (planByRawSource.size >= PARSE_WATCH_SOURCE_CACHE_LIMIT) {
        planByRawSource.delete(planByRawSource.keys().next().value);
      }
      planByRawSource.set(rawSource, plan);
      return plan;
    }

    function match(item) {
      if (enabledRules.length === 0 || !item || typeof item !== 'object') return [];
      const rawSource = typeof item.source === 'string' ? item.source : String(item.source || '');
      const plan = getSourcePlan(rawSource);
      if (!plan.hasKeywordRules) {
        return plan.unconditionalRules.length === 0 ? [] : plan.unconditionalRules.slice();
      }

      const candidates = plan.candidates;
      const matched = [];
      let keywordTextLower = null;

      for (let i = 0; i < candidates.length; i++) {
        const compiled = candidates[i];
        if (compiled.keywords.length === 0) {
          matched.push(compiled.rule);
          continue;
        }
        if (keywordTextLower === null) {
          keywordTextLower = `${item.title || ''}\n${item.summary || ''}`.trim().toLowerCase();
        }
        const keywords = compiled.keywords;
        let hit = false;
        for (let k = 0; k < keywords.length; k++) {
          const kw = keywords[k];
          if (includesNormalizedTerm(keywordTextLower, kw.termLower, kw.isShortAscii)) {
            hit = true;
            break;
          }
        }
        if (hit) matched.push(compiled.rule);
      }

      return matched;
    }

    return { enabledRules, activeRuleIds, match };
  }

  function matchWatchRules(item, rulesOrCompiled) {
    if (!item || typeof item !== 'object') return [];
    if (
      rulesOrCompiled &&
      typeof rulesOrCompiled === 'object' &&
      !Array.isArray(rulesOrCompiled) &&
      typeof rulesOrCompiled.match === 'function'
    ) {
      return rulesOrCompiled.match(item);
    }
    const enabledRules = getEnabledWatchRules(rulesOrCompiled);
    if (enabledRules.length === 0) return [];
    const parts = parseWatchSourceInternal(item.source);
    const matched = [];
    let keywordTextLower = null;

    for (let i = 0; i < enabledRules.length; i++) {
      const rule = enabledRules[i];
      if (rule.source) {
        const sourceLower = normalizeText(rule.source);
        if (!matchesNormalizedSourceType(parts.sourceTypeLower, sourceLower, SHORT_ASCII_TERM.test(sourceLower))) {
          continue;
        }
      }
      if (rule.author && !matchesAuthorParts(parts, rule.author)) {
        continue;
      }
      if (rule.keywords.length > 0) {
        if (keywordTextLower === null) {
          keywordTextLower = `${item.title || ''}\n${item.summary || ''}`.trim().toLowerCase();
        }
        let hit = false;
        for (let k = 0; k < rule.keywords.length; k++) {
          const termLower = normalizeText(rule.keywords[k]);
          if (includesNormalizedTerm(keywordTextLower, termLower, SHORT_ASCII_TERM.test(termLower))) {
            hit = true;
            break;
          }
        }
        if (!hit) continue;
      }
      matched.push(rule);
    }

    return matched;
  }

  function getWatchAuthorLabel(source) {
    const parts = parseWatchSourceInternal(source).publicResult;
    return parts.authorName || String(source || '').trim();
  }

  function unionKeywords(existing, incoming) {
    const merged = [...existing];
    incoming.forEach(keyword => {
      if (!merged.some(value => normalizeText(value) === normalizeText(keyword))) merged.push(keyword);
    });
    return merged;
  }

  // 添加规则时与「同来源 + 同作者」的规则合并，且不得缩小已有规则的匹配范围。
  // 优先合并已启用规则；只有停用的同名规则时重新启用它，避免出现两条重叠规则。
  // outcome: empty | added | merged | broadened | covered | duplicate | reenabled
  function mergeWatchRuleInput(rules, input, options = {}) {
    const normalized = normalizeWatchRuleList(rules);
    const source = String(input?.source || '').trim();
    const author = String(input?.author || '').trim();
    const keywords = splitWatchKeywords(input?.keywords);
    if (!source && !author && keywords.length === 0) return { rules: normalized, outcome: 'empty', ruleId: '' };
    const isSame = rule => normalizeText(rule.source) === normalizeText(source) && normalizeText(rule.author) === normalizeText(author);
    const sameRule = normalized.find(rule => rule.enabled && isSame(rule)) || normalized.find(isSame);
    if (!sameRule) {
      const nowIso = options.now || new Date().toISOString();
      const id = options.id || `wr_${Date.now()}`;
      return {
        rules: [...normalized, { id, source, author, keywords, enabled: true, createdAt: nowIso }],
        outcome: 'added',
        ruleId: id
      };
    }
    // 已有规则不限关键词时保持不限；新输入不限关键词时放宽；否则取并集。
    const nextKeywords = sameRule.keywords.length === 0 || keywords.length === 0
      ? []
      : unionKeywords(sameRule.keywords, keywords);
    const nextRules = normalized.map(rule => rule.id === sameRule.id ? { ...rule, keywords: nextKeywords, enabled: true } : rule);
    if (!sameRule.enabled) return { rules: nextRules, outcome: 'reenabled', ruleId: sameRule.id };
    if (sameRule.keywords.length === 0) {
      return { rules: normalized, outcome: keywords.length === 0 ? 'duplicate' : 'covered', ruleId: sameRule.id };
    }
    if (keywords.length === 0) return { rules: nextRules, outcome: 'broadened', ruleId: sameRule.id };
    if (nextKeywords.length === sameRule.keywords.length) return { rules: normalized, outcome: 'duplicate', ruleId: sameRule.id };
    return { rules: nextRules, outcome: 'merged', ruleId: sameRule.id };
  }

  function removeWatchRuleKeyword(rules, ruleId, keywordIndex) {
    return normalizeWatchRuleList(normalizeWatchRuleList(rules)
      .map(rule => rule.id === ruleId ? { ...rule, keywords: rule.keywords.filter((_, index) => index !== keywordIndex) } : rule));
  }

  // 已打标的 history 条目是否仍命中启用中的规则。弹窗列表、置顶、标签与「只看特关」角标共用，
  // 保证列表与角标口径一致。旧数据只有 watchMatched 没有 watchRuleIds 时按命中兼容。
  function hasActiveWatchMatch(item, rulesOrSet) {
    if (!item || typeof item !== 'object') return false;
    if (!Array.isArray(item.watchRuleIds)) return item.watchMatched === true;
    const activeRuleIds = isSetLike(rulesOrSet)
      ? rulesOrSet
      : (rulesOrSet && isSetLike(rulesOrSet.activeRuleIds)
        ? rulesOrSet.activeRuleIds
        : getActiveWatchRuleIdSet(rulesOrSet));
    if (activeRuleIds.size === 0) return false;
    for (let i = 0; i < item.watchRuleIds.length; i++) {
      if (activeRuleIds.has(String(item.watchRuleIds[i]))) return true;
    }
    return false;
  }

  return {
    splitWatchKeywords,
    normalizeWatchRuleList,
    getEnabledWatchRules,
    getActiveWatchRuleIdSet,
    parseWatchSource,
    includesTerm,
    matchesSourceType,
    compileWatchRules,
    matchWatchRules,
    getWatchAuthorLabel,
    mergeWatchRuleInput,
    removeWatchRuleKeyword,
    hasActiveWatchMatch
  };
});
