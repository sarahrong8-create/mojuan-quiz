/**
 * 纯原生零依赖 .docx 本地读取器（离线可用，兼容直接双击 file:// 打开）
 * 利用浏览器内置 DecompressionStream('deflate-raw') + DOMParser 解析 word/document.xml
 * 同时检测文档中“高亮/标红”的选项文本，供无显式答案字母时辅助推断。
 */
(function (global) {
  'use strict';

  function findEOCD(view) {
    // ZIP End of Central Directory signature = 0x06054b50
    const minOffset = Math.max(0, view.byteLength - 65557);
    for (let i = view.byteLength - 22; i >= minOffset; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        return i;
      }
    }
    return -1;
  }

  async function inflateRaw(compressedBytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前浏览器版本较旧，不支持本地解压 .docx，请升级 Chrome / Safari / Edge，或使用「粘贴文本」导入。');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const outChunks = [];
    const reader = ds.readable.getReader();
    let totalLen = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      outChunks.push(value);
      totalLen += value.byteLength;
    }
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of outChunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  async function extractZipEntryText(arrayBuffer, targetFilename) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    const eocdOffset = findEOCD(view);
    if (eocdOffset < 0) {
      throw new Error('文件不是有效的 .docx (ZIP) 格式，如果是老式 .doc 请另存为 .docx 或直接复制粘贴文本。');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const decoder = new TextDecoder('utf-8');

    let ptr = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
      if (view.getUint32(ptr, true) !== 0x02014b50) break;
      const compressionMethod = view.getUint16(ptr + 10, true);
      const compressedSize = view.getUint32(ptr + 20, true);
      const fileNameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);

      const fileName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen));
      if (fileName === targetFilename) {
        if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
          throw new Error('DOCX 内部文件头损坏');
        }
        const localNameLen = view.getUint16(localHeaderOffset + 26, true);
        const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const compressedData = bytes.subarray(dataStart, dataStart + compressedSize);

        let rawBytes;
        if (compressionMethod === 0) {
          rawBytes = compressedData;
        } else if (compressionMethod === 8) {
          rawBytes = await inflateRaw(compressedData);
        } else {
          throw new Error('不支持的 DOCX 压缩方式: ' + compressionMethod);
        }
        return decoder.decode(rawBytes);
      }

      ptr += 46 + fileNameLen + extraLen + commentLen;
    }

    throw new Error('DOCX 中未找到正文内容 (' + targetFilename + ')');
  }

  function isMarkedRun(rNode) {
    const rPr = rNode.getElementsByTagName('w:rPr')[0];
    if (!rPr) return false;
    // 检测荧光笔高亮
    const hl = rPr.getElementsByTagName('w:highlight')[0];
    if (hl) {
      const val = (hl.getAttribute('w:val') || '').toLowerCase();
      if (val && val !== 'none' && val !== 'white') return true;
    }
    // 检测红色/明显彩色字
    const color = rPr.getElementsByTagName('w:color')[0];
    if (color) {
      const hex = (color.getAttribute('w:val') || '').toUpperCase();
      if (/^[0-9A-F]{6}$/.test(hex)) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        // 偏红或偏蓝绿且不是黑灰
        if (r > 150 && g < 100 && b < 100) return true;
      }
    }
    return false;
  }

  function parseWordXmlToLines(xmlText) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
    const paragraphs = xmlDoc.getElementsByTagName('w:p');
    const lines = [];
    const highlightedSnippets = [];

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      let paraText = '';
      let markedText = '';

      const childNodes = p.childNodes;
      for (let c = 0; c < childNodes.length; c++) {
        const node = childNodes[c];
        const tag = node.nodeName;
        if (tag === 'w:r') {
          const marked = isMarkedRun(node);
          let runStr = '';
          for (let k = 0; k < node.childNodes.length; k++) {
            const sub = node.childNodes[k];
            if (sub.nodeName === 'w:t') {
              runStr += sub.textContent || '';
            } else if (sub.nodeName === 'w:tab') {
              runStr += '   ';
            } else if (sub.nodeName === 'w:br' || sub.nodeName === 'w:cr') {
              runStr += '\n';
            }
          }
          paraText += runStr;
          if (marked && runStr.trim()) {
            markedText += runStr;
          }
        } else if (tag === 'w:hyperlink') {
          paraText += node.textContent || '';
        }
      }

      if (markedText.trim()) {
        highlightedSnippets.push(markedText.trim());
      }

      const splitLines = paraText.split('\n');
      for (const l of splitLines) {
        lines.push(l);
      }
    }

    return {
      text: lines.join('\n'),
      highlightedSnippets
    };
  }

  async function readDocxFile(file) {
    const buffer = await file.arrayBuffer();
    const xmlText = await extractZipEntryText(buffer, 'word/document.xml');
    return parseWordXmlToLines(xmlText);
  }

  global.DocxReader = {
    readDocxFile,
    parseWordXmlToLines
  };
})(window);
