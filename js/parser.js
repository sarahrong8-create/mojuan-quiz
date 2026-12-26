/**
 * 智能题库文档解析引擎
 * 支持单选 / 多选 / 判断题，兼容多种常见排版：
 * 1) 答案与逐项解析位于选项下方（答案：B / 解析：A项... B项...）
 * 2) 答案位于题干末尾（如 ……的提出者是：D / ……著作是 AC / ……口号是：B、E）
 * 3) 答案折行在题干下方、选项 A 上方（如 ……十九世纪：\nD）
 * 4) 答案嵌在题干括号或下划线内（如 （ A ） / _D_____）
 * 5) 跨页断行、章节标题重新编号、选项标点缺失/笔误（.A、 / B。 / C 文本 / D《...》）
 */
(function (global) {
  'use strict';

  const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  function generateId(prefix) {
    return (prefix || 'q') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function normalizeText(raw) {
    return String(raw || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\u3000/g, ' ')
      .replace(/\u00a0/g, ' ')
      .replace(/\t/g, '   ');
  }

  /**
   * 过滤页码、封面占位符等无意义噪声行
   */
  function isNoiseLine(line) {
    const t = line.trim();
    if (!t) return true;
    if (/^[-—–\s]*\d{1,4}[-—–\s]*$/.test(t)) return true;
    if (/^第\s*\d+\s*页(\s*共\s*\d+\s*页)?$/.test(t)) return true;
    if (/^\d+\s*\/\s*\d+$/.test(t)) return true;
    if (/^\[(?:日期|公司地址|页码)\]$/.test(t)) return true;
    return false;
  }

  /**
   * 检测章节/题型大标题，例如：
   * <中国近现代史纲要>多项选择题练习总汇
   * 一、单项选择题（共 30 题）
   * 二、判断题
   */
  function detectSectionHeader(line) {
    const t = line.trim();
    if (!t || t.length > 60) return null;
    // 不能是普通题号开头的题目（如 1、...）
    if (/^\d{1,3}\s*[、.．)）]/.test(t)) return null;
    // 不能是选项行
    if (/^\.?[A-H]\s*[、.．。:：)）]/.test(t)) return null;
    // 不能是答案或解析行
    if (/^(?:【|\[)?(?:参考答案|正确答案|标准答案|答案|解析|答案解析|详解)/.test(t)) return null;

    const hasTypeWord = /(单项选择|单选题|多项选择|多选题|不定项|判断题|是非题|选择题练习|选择题汇总|单、多项选择)/.test(t);
    const hasHeadingStructure =
      /^[一二三四五六七八九十]+[、.．\s]/.test(t) ||
      /^第[一二三四五六七八九十\d]+[章节部分篇]/.test(t) ||
      /^[<《【\[]/.test(t) ||
      (hasTypeWord && t.length <= 36 && !/[？?。]$/.test(t));

    if (!hasTypeWord && !hasHeadingStructure) return null;

    let hintType = null;
    if (/单、多项/.test(t)) {
      hintType = null; // 混合章节不强制单多选
    } else if (/多项选择|多选题|不定项/.test(t)) {
      hintType = 'multi';
    } else if (/单项选择|单选题/.test(t)) {
      hintType = 'single';
    } else if (/判断题|是非题/.test(t)) {
      hintType = 'judge';
    }

    // 避免把封面页无关短语（如“更多资料尽在公众号”）当成章节标题
    if (!hasTypeWord && !/^[一二三四五六七八九十]+[、.．]/.test(t) && !/^第[一二三四五六七八九十\d]+[章节部分篇]/.test(t)) {
      return null;
    }

    return { title: t.replace(/^[<《【\[]|[>》】\]]$/g, '').trim(), hintType };
  }

  /**
   * 检测是否为新题开头，返回 { num, rest } 或 null
   */
  function matchQuestionStart(line) {
    const t = line.trim();
    // 匹配: 1、xxx | 1. xxx | 1．xxx | 1) xxx | (1) xxx | （1）xxx | 第1题 xxx | 【1】xxx
    let m = t.match(/^(?:第\s*(\d{1,4})\s*题\s*[、.．:：]?\s*|[\[【(（]\s*(\d{1,4})\s*[\]】)）]\s*[、.．]?\s*|(\d{1,4})\s*[、.．)）]\s*)(.*)$/);
    if (!m) return null;
    const num = parseInt(m[1] || m[2] || m[3], 10);
    const rest = (m[4] || '').trim();
    // 排除像 "1946." 或过大的年份数字
    if (isNaN(num) || num <= 0 || num > 2000) return null;
    // 排除纯小数或日期如 "3.14" / "1.2"
    if (/^\d/.test(rest) && /^\d+\./.test(t) && !/^\d+\.\s+/.test(t)) return null;
    return { num, rest };
  }

  /**
   * 尝试识别纯答案字母串（如 "D"、"ACD"、"B、E"、"A, C"）
   */
  function parseChoiceLetters(str) {
    if (!str) return [];
    const cleaned = str.trim().toUpperCase().replace(/[，、,\s;；/|]+/g, '');
    if (/^[A-H]{1,8}$/.test(cleaned)) {
      // 去重并按字母序排列
      const set = Array.from(new Set(cleaned.split('')));
      return set.sort();
    }
    return [];
  }

  /**
   * 尝试识别判断题答案
   */
  function parseJudgeValue(str) {
    if (!str) return null;
    const t = str.trim().toUpperCase();
    if (/^(对|正确|√|✓|✔|T|TRUE|Y|YES|是|A)$/.test(t)) return 'A';
    if (/^(错|错误|×|✕|✗|✘|F|FALSE|N|NO|否|B)$/.test(t)) return 'B';
    return null;
  }

  /**
   * 把同一行里的多个选项（如 A、大连 B、旅顺 C、平壤 D、花园口）精准切开
   */
  function splitOptionsInLine(line, currentExpectedIdx) {
    const trimmed = line.trim();
    if (!trimmed) return [];

    // 先处理开头偶发前导点（如 .A、《南京条约》）
    const normalized = trimmed.replace(/^\.(?=[A-H]\s*[、.．。:：)）])/, '');

    // 1) 标准显式分隔符匹配：A、 / A. / A． / A。 / A) / A） / A: / A： / (A) / （A）
    const tokens = [];
    const explicitRegex = /(?:^|\s{1,})(?:[(（]\s*([A-H])\s*[)）]|([A-H])\s*([、.．。:：)）]))/g;
    let m;
    while ((m = explicitRegex.exec(normalized)) !== null) {
      const letter = (m[1] || m[2]).toUpperCase();
      const matchStart = m.index + (m[0].length - m[0].trimStart().length);
      const contentStart = m.index + m[0].length;
      // 避免把英文句子中的 "A." 误判（要求位于行首，或者前面有空白且字母顺序合理）
      const prevChar = matchStart > 0 ? normalized[matchStart - 1] : '';
      if (matchStart === 0 || /\s/.test(prevChar)) {
        tokens.push({ letter, matchStart, contentStart });
      }
    }

    // 2) 补检“无标点笔误选项”，例如：
    //    行首 "C 巩固了抗日民族统一战线" 或 行内 "   D《黄埔条约》"
    //    只在符合当前期望的顺序字母（如刚出现 B 或 C）时启用，避免误伤普通英文单词
    const nextLetters = [];
    const baseIdx = Math.max(0, currentExpectedIdx || 0);
    for (let k = baseIdx; k < Math.min(OPTION_LETTERS.length, baseIdx + 4); k++) {
      nextLetters.push(OPTION_LETTERS[k]);
    }
    if (nextLetters.length) {
      const letterGroup = nextLetters.join('');
      // 匹配行首或空白后的单个选项字母，后面紧跟空格+中文/引号，或紧跟《/“
      const looseRegex = new RegExp(`(?:^|\\s+)(${'[' + letterGroup + ']'})(?:\\s+(?=[\\u4e00-\\u9fa5《“"（(0-9])|(?=[《“"]))`, 'g');
      while ((m = looseRegex.exec(normalized)) !== null) {
        const letter = m[1].toUpperCase();
        const matchStart = m.index + (m[0].length - m[0].trimStart().length);
        const contentStart = m.index + m[0].length;
        // 避免与已识别的 token 重叠
        const overlaps = tokens.some(tk => Math.abs(tk.matchStart - matchStart) <= 1);
        if (!overlaps) {
          tokens.push({ letter, matchStart, contentStart });
        }
      }
    }

    if (!tokens.length) return [];

    tokens.sort((a, b) => a.matchStart - b.matchStart);

    // 过滤掉乱序噪音（例如题干/选项里偶尔出现的字母），确保从头开始按字母递增或合理起始
    const filtered = [];
    let lastLetterIdx = -1;
    for (const tk of tokens) {
      const idx = OPTION_LETTERS.indexOf(tk.letter);
      if (filtered.length === 0) {
        // 行首必须非常靠前（offset 0）才把这一行当作选项行
        if (tk.matchStart > 2) continue;
        // 不能比当前期望倒退太多（除非是全新的 A）
        if (currentExpectedIdx > 0 && idx < currentExpectedIdx && idx !== 0) continue;
        filtered.push(tk);
        lastLetterIdx = idx;
      } else {
        // 同行后续选项必须严格递增且紧邻（允许跳过 0-1 个）
        if (idx > lastLetterIdx && idx <= lastLetterIdx + 2) {
          filtered.push(tk);
          lastLetterIdx = idx;
        }
      }
    }

    if (!filtered.length) return [];

    const result = [];
    for (let i = 0; i < filtered.length; i++) {
      const cur = filtered[i];
      const end = i + 1 < filtered.length ? filtered[i + 1].matchStart : normalized.length;
      const text = normalized.slice(cur.contentStart, end).trim();
      result.push({ key: cur.letter, text });
    }
    return result;
  }

  /**
   * 合并换行文本，避免中文词语中间多出空格
   */
  function smartJoinLines(a, b) {
    if (!a) return b.trim();
    if (!b) return a.trim();
    const left = a.trimEnd();
    const right = b.trimStart();
    if (/[\u4e00-\u9fa5，。、；：“”‘’（）《》]$/.test(left) && /^[\u4e00-\u9fa5，。、；：“”‘’（）《》]/.test(right)) {
      return left + right;
    }
    return left + ' ' + right;
  }

  /**
   * 从题干末尾或括号/下划线中提取隐藏的答案，并清洗题干防止剧透
   */
  function extractAnswerFromStem(stem, optionKeys, sectionHint) {
    let cleanStem = stem.trim();
    let answer = [];
    let judgeAns = null;

    // 1) 题干末尾紧跟冒号/问号/空格 + 答案字母，例如：
    //    "……的提出者是：D" | "……是谁的著作？D" | "……口号是：B、E" | "……著作是 AC" | "……正确的有 ABC"
    const tailChoiceMatch = cleanStem.match(
      /([：:？?是为有在\s])\s*([A-H](?:[\s、,，]*[A-H])*)\s*[。.]?$/
    );
    if (tailChoiceMatch) {
      const prevToken = tailChoiceMatch[1];
      const rawLetters = tailChoiceMatch[2];
      const letters = parseChoiceLetters(rawLetters);
      // 校验提取出的字母都在有效选项中（若尚无选项如判断题则跳过）
      const validLetters = optionKeys.length
        ? letters.filter(l => optionKeys.includes(l))
        : letters;
      if (validLetters.length && validLetters.length === letters.length) {
        // 避免把英文句尾的单个词误判，要求前面是中文标点/汉字/空格，且不是连续英文单词
        const cutPos = cleanStem.length - tailChoiceMatch[0].length;
        const charBefore = cutPos > 0 ? cleanStem[cutPos - 1] : '';
        const isEnglishWord = /[A-Za-z]/.test(charBefore) && /\s/.test(prevToken);
        if (!isEnglishWord) {
          answer = validLetters;
          // 保留冒号/问号/动词，去掉答案字母
          const keepChar = /[：:？?是为有在]/.test(prevToken) ? prevToken : '';
          cleanStem = (cleanStem.slice(0, cutPos) + keepChar).trim();
          if (/[是为有在]$/.test(cleanStem)) {
            cleanStem += '（ ）';
          }
          return { cleanStem, answer, judgeAns };
        }
      }
    }

    // 2) 题干内括号中的答案，例如 "下列正确的是（ A ）" / "(ABC)" / "（ √ ）" / "（ 错 ）"
    const parenRegex = /([（(])\s*([A-Ha-h](?:[\s、,，]*[A-Ha-h])*|正确|错误|对|错|√|×|✓|✗|T|F)\s*([）)])/g;
    let lastParenMatch = null;
    let pm;
    while ((pm = parenRegex.exec(cleanStem)) !== null) {
      lastParenMatch = pm;
    }
    if (lastParenMatch) {
      const inside = lastParenMatch[2].trim();
      const jv = sectionHint === 'judge' || optionKeys.length === 0 ? parseJudgeValue(inside) : null;
      const letters = parseChoiceLetters(inside);
      const validLetters = optionKeys.length ? letters.filter(l => optionKeys.includes(l)) : letters;

      if (optionKeys.length > 0 && validLetters.length && validLetters.length === letters.length) {
        answer = validLetters;
        cleanStem =
          cleanStem.slice(0, lastParenMatch.index) +
          lastParenMatch[1] + '   ' + lastParenMatch[3] +
          cleanStem.slice(lastParenMatch.index + lastParenMatch[0].length);
        return { cleanStem, answer, judgeAns };
      } else if (jv && (optionKeys.length === 0 || /^(正确|错误|对|错|√|×|✓|✗|T|F)$/i.test(inside))) {
        judgeAns = jv;
        cleanStem =
          cleanStem.slice(0, lastParenMatch.index) +
          lastParenMatch[1] + '   ' + lastParenMatch[3] +
          cleanStem.slice(lastParenMatch.index + lastParenMatch[0].length);
        return { cleanStem, answer: [jv], judgeAns };
      }
    }

    // 3) 题干下划线内嵌入答案，例如 "第一个五年计划是在_D_____时期完成的"
    const underMatch = cleanStem.match(/(_+)\s*([A-H]{1,6})\s*(_+)/);
    if (underMatch) {
      const letters = parseChoiceLetters(underMatch[2]);
      const validLetters = optionKeys.length ? letters.filter(l => optionKeys.includes(l)) : letters;
      if (validLetters.length && validLetters.length === letters.length) {
        answer = validLetters;
        cleanStem = cleanStem.replace(underMatch[0], '______');
        return { cleanStem, answer, judgeAns };
      }
    }

    // 4) 题干末尾判断题标记（如 "...。对" / "...。（×）" / "...：正确"）
    if (optionKeys.length === 0) {
      const tailJudge = cleanStem.match(/([：:？?。\s])\s*(正确|错误|对|错|√|×|✓|✗)\s*$/);
      if (tailJudge) {
        const jv = parseJudgeValue(tailJudge[2]);
        if (jv) {
          judgeAns = jv;
          const cutPos = cleanStem.length - tailJudge[0].length;
          const keepChar = /[：:？?。]/.test(tailJudge[1]) ? tailJudge[1] : '';
          cleanStem = (cleanStem.slice(0, cutPos) + keepChar).trim();
          return { cleanStem, answer: [jv], judgeAns };
        }
      }
    }

    return { cleanStem, answer, judgeAns };
  }

  /**
   * 将解析正文拆分为：
   * - generalExplanation: 总体解析
   * - optionExplanations: { A: '...', B: '...', ... } 逐项解析
   */
  function parseOptionExplanations(expText, optionKeys) {
    const raw = (expText || '').trim();
    if (!raw) {
      return { generalExplanation: '', optionExplanations: {} };
    }

    const validSet = new Set(optionKeys && optionKeys.length ? optionKeys : ['A', 'B', 'C', 'D', 'E']);
    const optionExplanations = {};
    const generalLines = [];

    // 先按行检查是否出现 "A项：..." / "A. ..." / "选项A：..." / "【A】..." / "A错误，..."
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const optLineRegex = /^(?:选项\s*([A-H])|【([A-H])】|\[([A-H])\]|([A-H])\s*(?:项|选项)?(?:\s*[：:、.．)）]|(?=(?:正确|错误|不对|符合|不符合|排除|为|是|指|属于))))\s*(.*)$/i;

    let currentOptKey = null;
    let matchedCount = 0;

    for (const line of lines) {
      // 同一行可能用分号串联了多个选项解析，如 "A项错误，……；B项正确，……；C项……；D项……"
      const inlineMatches = splitInlineOptionExplanations(line, validSet);
      if (inlineMatches && Object.keys(inlineMatches.map).length >= 2) {
        if (inlineMatches.prefix) generalLines.push(inlineMatches.prefix);
        for (const [k, v] of Object.entries(inlineMatches.map)) {
          optionExplanations[k] = optionExplanations[k] ? optionExplanations[k] + '\n' + v : v;
          matchedCount++;
        }
        currentOptKey = null;
        continue;
      }

      const m = line.match(optLineRegex);
      if (m) {
        const key = (m[1] || m[2] || m[3] || m[4]).toUpperCase();
        if (validSet.has(key)) {
          const rest = (m[5] || '').replace(/^[：:、.．)）\s]+/, '').trim();
          currentOptKey = key;
          optionExplanations[key] = optionExplanations[key]
            ? optionExplanations[key] + '\n' + rest
            : rest;
          matchedCount++;
          continue;
        }
      }

      if (currentOptKey) {
        optionExplanations[currentOptKey] = smartJoinLines(optionExplanations[currentOptKey], line);
      } else {
        generalLines.push(line);
      }
    }

    if (matchedCount === 0) {
      return { generalExplanation: raw, optionExplanations: {} };
    }

    return {
      generalExplanation: generalLines.join('\n').trim(),
      optionExplanations
    };
  }

  function splitInlineOptionExplanations(line, validSet) {
    // 匹配句中以分号或句号分隔的 A项.../B项.../选项A.../A错误...
    const re = /(?:^|[；;。\s])((?:选项\s*[A-H]|[A-H]\s*(?:项|选项))(?:\s*[：:、.．])?|[A-H](?=(?:正确|错误|不对|符合|不符合|排除)))/g;
    const hits = [];
    let m;
    while ((m = re.exec(line)) !== null) {
      const marker = m[1];
      const letterMatch = marker.match(/[A-H]/);
      if (!letterMatch) continue;
      const key = letterMatch[0].toUpperCase();
      if (!validSet.has(key)) continue;
      const start = m.index + (m[0].length - marker.length);
      hits.push({ key, start, contentStart: m.index + m[0].length });
    }
    if (hits.length < 2) return null;

    const prefix = line.slice(0, hits[0].start).replace(/[；;。\s]+$/, '').trim();
    const map = {};
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const end = i + 1 < hits.length ? hits[i + 1].start : line.length;
      const text = line.slice(h.contentStart, end).replace(/^[：:、.．\s]+/, '').replace(/[；;\s]+$/, '').trim();
      if (text) {
        map[h.key] = text;
      }
    }
    return { prefix, map };
  }

  /**
   * 检测是否为答案行，支持同一行后半段紧跟解析（如 "答案：B 解析：..."）
   */
  function matchAnswerLine(line) {
    const t = line.trim();
    const m = t.match(/^(?:【|\[)?(?:参考答案|正确答案|标准答案|答案|答)(?:】|\])?\s*[：:]?\s*(.*)$/);
    if (!m) return null;
    // 避免误判正文里恰好以“答案”开头的普通句子（如“答案是显而易见的”）
    if (!/^(?:【|\[)?(?:参考答案|正确答案|标准答案|答案|答)(?:】|\])?\s*[：:]/.test(t) &&
        !/^(?:【|\[)(?:参考答案|正确答案|标准答案|答案|答)(?:】|\])/.test(t)) {
      return null;
    }
    const rest = (m[1] || '').trim();
    // 检查同行内是否紧跟 解析：
    const expSplit = rest.match(/^(.*?)\s+(?:【|\[)?(?:答案解析|解析|详解|分析|思路)(?:】|\])?\s*[：:]\s*(.*)$/);
    if (expSplit) {
      return { ansRaw: expSplit[1].trim(), inlineExp: expSplit[2].trim() };
    }
    return { ansRaw: rest, inlineExp: '' };
  }

  /**
   * 检测是否为解析行
   */
  function matchExplanationLine(line) {
    const t = line.trim();
    const m = t.match(/^(?:【|\[)?(?:答案解析|试题解析|解析|详解|分析|考点解析|思路|点评)(?:】|\])?\s*[：:]\s*(.*)$/);
    if (!m) {
      const m2 = t.match(/^(?:【|\[)(?:答案解析|试题解析|解析|详解|分析|考点解析)(?:】|\])\s*(.*)$/);
      if (!m2) return null;
      return (m2[1] || '').trim();
    }
    return (m[1] || '').trim();
  }

  /**
   * 主解析入口
   * @param {string} rawText
   * @param {object} [opts] { highlightedSnippets?: string[] }
   */
  function parseDocumentText(rawText, opts) {
    const text = normalizeText(rawText);
    const rawLines = text.split('\n');
    const highlightedSnippets = (opts && opts.highlightedSnippets) || [];

    const rawQuestions = [];
    let currentQ = null;
    let currentSection = '';
    let currentSectionType = null;
    let state = 'idle'; // idle | stem | options | explanation
    let lastNum = 0;

    function flushCurrent() {
      if (!currentQ) return;
      rawQuestions.push(currentQ);
      currentQ = null;
      state = 'idle';
    }

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      if (isNoiseLine(line)) continue;
      const trimmed = line.trim();

      // 1) 检查章节/题型标题
      const sec = detectSectionHeader(trimmed);
      if (sec) {
        flushCurrent();
        currentSection = sec.title;
        currentSectionType = sec.hintType;
        lastNum = 0;
        continue;
      }

      // 2) 检查解析行（必须处于某道题内）
      if (currentQ) {
        const expStart = matchExplanationLine(trimmed);
        if (expStart !== null) {
          state = 'explanation';
          if (expStart) {
            currentQ.expLines.push(expStart);
          }
          continue;
        }

        // 3) 检查显式答案行
        const ansMatch = matchAnswerLine(trimmed);
        if (ansMatch) {
          currentQ.explicitAnswerRaw = ansMatch.ansRaw;
          if (ansMatch.inlineExp) {
            state = 'explanation';
            currentQ.expLines.push(ansMatch.inlineExp);
          }
          continue;
        }
      }

      // 4) 检查新题开头
      const qStart = matchQuestionStart(trimmed);
      if (qStart) {
        // 如果当前正在解析块内，确认这真的是新题（题号递进，或紧接选项，或上一题已经有选项/答案）
        let acceptAsNewQuestion = true;
        if (state === 'explanation' && currentQ) {
          const looksSequential = qStart.num === lastNum + 1 || qStart.num === 1;
          const nextLine = (rawLines[i + 1] || '').trim();
          const nextLooksLikeOption = splitOptionsInLine(nextLine, 0).length > 0;
          if (!looksSequential && !nextLooksLikeOption && qStart.num <= 5) {
            // 很可能是解析里的编号列表（如 "1. xxx"）
            acceptAsNewQuestion = false;
          }
        }

        if (acceptAsNewQuestion) {
          flushCurrent();
          lastNum = qStart.num;
          currentQ = {
            origNum: qStart.num,
            chapter: currentSection,
            sectionType: currentSectionType,
            stemLines: qStart.rest ? [qStart.rest] : [],
            standaloneAnsCandidate: '',
            options: [], // [{ key, text }]
            explicitAnswerRaw: '',
            expLines: []
          };
          state = 'stem';
          continue;
        }
      }

      // 若还没遇到任何题号，跳过封面/前言文字
      if (!currentQ) continue;

      // 5) 在解析模式下继续累积解析
      if (state === 'explanation') {
        currentQ.expLines.push(trimmed);
        continue;
      }

      // 6) 检查是否是选项行
      const expectedOptIdx = currentQ.options.length;
      const parsedOpts = splitOptionsInLine(trimmed, expectedOptIdx);
      if (parsedOpts.length > 0) {
        state = 'options';
        for (const opt of parsedOpts) {
          // 防止重复 key（极少见），若已存在则追加
          const existing = currentQ.options.find(o => o.key === opt.key);
          if (existing) {
            existing.text = smartJoinLines(existing.text, opt.text);
          } else {
            currentQ.options.push(opt);
          }
        }
        continue;
      }

      // 7) 题干与选项之间的独立答案行（如 "D" / "ACD" / "B、E"）
      if (state === 'stem') {
        const loneLetters = parseChoiceLetters(trimmed);
        if (loneLetters.length > 0 && trimmed.length <= 12) {
          // 检查下一非空行是不是选项 A，若是则确定这是折行的答案！
          let nextNonEmpty = '';
          for (let j = i + 1; j < Math.min(rawLines.length, i + 4); j++) {
            if (!isNoiseLine(rawLines[j])) {
              nextNonEmpty = rawLines[j].trim();
              break;
            }
          }
          const nextOpts = splitOptionsInLine(nextNonEmpty, 0);
          if (nextOpts.length > 0 && nextOpts[0].key === 'A') {
            currentQ.standaloneAnsCandidate = trimmed;
            continue;
          }
        }
        currentQ.stemLines.push(trimmed);
        continue;
      }

      // 8) 选项折行延续（如 "D、《马关条\n约》"）
      if (state === 'options' && currentQ.options.length > 0) {
        const lastOpt = currentQ.options[currentQ.options.length - 1];
        lastOpt.text = smartJoinLines(lastOpt.text, trimmed);
      }
    }

    flushCurrent();

    // 整理并规范化每道题
    const questions = [];
    for (let idx = 0; idx < rawQuestions.length; idx++) {
      const rq = rawQuestions[idx];
      let stem = '';
      for (const sl of rq.stemLines) {
        stem = smartJoinLines(stem, sl);
      }
      if (!stem && rq.options.length === 0) continue;

      const optionKeys = rq.options.map(o => o.key);
      let answer = [];
      let isJudge = false;

      // A) 优先解析显式答案行（答案：...）
      if (rq.explicitAnswerRaw) {
        if (rq.options.length === 0 || rq.sectionType === 'judge') {
          const jv = parseJudgeValue(rq.explicitAnswerRaw);
          if (jv) {
            answer = [jv];
            isJudge = true;
          }
        }
        if (!answer.length) {
          const letters = parseChoiceLetters(rq.explicitAnswerRaw);
          if (letters.length) {
            answer = optionKeys.length ? letters.filter(l => optionKeys.includes(l)) : letters;
          } else {
            // 如果选项里是 正确/错误，也可以按文字匹配
            const jv = parseJudgeValue(rq.explicitAnswerRaw);
            if (jv) {
              answer = [jv];
              isJudge = true;
            }
          }
        }
      }

      // B) 其次是题干和选项之间的独立折行答案（如 Q29 / 多选 Q9）
      if (!answer.length && rq.standaloneAnsCandidate) {
        const letters = parseChoiceLetters(rq.standaloneAnsCandidate);
        const valid = optionKeys.length ? letters.filter(l => optionKeys.includes(l)) : letters;
        if (valid.length) {
          answer = valid;
        }
      }

      // C) 再次从题干末尾 / 括号 / 下划线提取并防剧透清洗
      if (!answer.length) {
        const extracted = extractAnswerFromStem(stem, optionKeys, rq.sectionType);
        stem = extracted.cleanStem;
        if (extracted.answer.length) {
          answer = extracted.answer;
          if (extracted.judgeAns) isJudge = true;
        }
      } else {
        // 即使题目底下已有显式答案，如果题干括号/下划线里也重复写了答案字母，一并挖空防止刷题剧透
        const scrubbed = extractAnswerFromStem(stem, optionKeys, rq.sectionType);
        if (scrubbed.answer.length > 0 && scrubbed.cleanStem !== stem) {
          stem = scrubbed.cleanStem;
        }
      }

      // D) 如果是 .docx 且未提取出文本答案，尝试用高亮/标红文本匹配选项
      if (!answer.length && highlightedSnippets.length && rq.options.length) {
        const matchedKeys = [];
        for (const opt of rq.options) {
          const hit = highlightedSnippets.some(sn =>
            sn.length >= 2 && (opt.text.includes(sn) || sn.includes(opt.text) || sn.includes(opt.key + '、' + opt.text))
          );
          if (hit) matchedKeys.push(opt.key);
        }
        if (matchedKeys.length > 0 && matchedKeys.length < rq.options.length) {
          answer = matchedKeys;
        }
      }

      // 判断是否为判断题
      let options = rq.options;
      if (
        isJudge ||
        rq.sectionType === 'judge' ||
        (options.length === 0 && (answer.length <= 1)) ||
        (options.length === 2 &&
          /^(正确|对|√|T)$/i.test(options[0].text) &&
          /^(错误|错|×|F)$/i.test(options[1].text))
      ) {
        isJudge = true;
        options = [
          { key: 'A', text: '正确' },
          { key: 'B', text: '错误' }
        ];
        if (answer.length) {
          const mapped = parseJudgeValue(answer[0]);
          answer = mapped ? [mapped] : [];
        }
      }

      // 判定题型：judge | multi | single
      let type = 'single';
      if (isJudge) {
        type = 'judge';
      } else if (answer.length > 1) {
        type = 'multi';
      } else if (rq.sectionType === 'multi') {
        type = 'multi';
      } else if (/(多项|多选|至少有两|哪几个|包括哪些)/.test(stem) && options.length >= 4) {
        type = 'multi';
      }

      // 解析逐项解析与总解析
      const expRaw = rq.expLines.join('\n').trim();
      const { generalExplanation, optionExplanations } = parseOptionExplanations(
        expRaw,
        options.map(o => o.key)
      );

      // 质量自检标记
      const reviewReasons = [];
      if (!answer.length) reviewReasons.push('未检测到答案');
      if (type !== 'judge' && options.length < 2) reviewReasons.push('选项数量不足');

      questions.push({
        id: generateId('q'),
        origNum: rq.origNum,
        type,
        chapter: rq.chapter || '',
        stem: stem.trim(),
        options,
        answer,
        explanation: generalExplanation,
        optionExplanations,
        needsReview: reviewReasons.length > 0,
        reviewReason: reviewReasons.join('、')
      });
    }

    const stats = {
      total: questions.length,
      single: questions.filter(q => q.type === 'single').length,
      multi: questions.filter(q => q.type === 'multi').length,
      judge: questions.filter(q => q.type === 'judge').length,
      withExplanation: questions.filter(q => q.explanation || Object.keys(q.optionExplanations || {}).length > 0).length,
      needsReview: questions.filter(q => q.needsReview).length
    };

    return { questions, stats };
  }

  global.QuizParser = {
    parseDocumentText,
    parseOptionExplanations,
    generateId
  };
})(typeof window !== 'undefined' ? window : globalThis);
