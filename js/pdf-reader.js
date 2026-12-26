/**
 * 浏览器端 PDF 文本提取器
 * 按需加载 pdf.js (v3.11.174 UMD + 内联 worker，兼容 file:// 本地双击打开)，
 * 并基于字符 (x, y) 坐标智能还原行与选项间距。
 */
(function (global) {
  'use strict';

  const PDFJS_MIRRORS = [
    {
      lib: 'https://cdn.staticfile.net/pdf.js/3.11.174/pdf.min.js',
      worker: 'https://cdn.staticfile.net/pdf.js/3.11.174/pdf.worker.min.js'
    },
    {
      lib: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
    },
    {
      lib: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
      worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
    },
    {
      lib: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js',
      worker: 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js'
    }
  ];

  let pdfjsReadyPromise = null;

  function loadScript(src, timeoutMs) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          script.remove();
          reject(new Error('加载超时: ' + src));
        }
      }, timeoutMs || 10000);

      script.onload = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };
      script.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          script.remove();
          reject(new Error('加载失败: ' + src));
        }
      };
      document.head.appendChild(script);
    });
  }

  async function ensurePdfJsLoaded(onStatus) {
    if (global.pdfjsLib && global.pdfjsWorker) {
      return global.pdfjsLib;
    }
    if (pdfjsReadyPromise) {
      return pdfjsReadyPromise;
    }

    pdfjsReadyPromise = (async () => {
      let lastErr = null;
      for (let i = 0; i < PDFJS_MIRRORS.length; i++) {
        const m = PDFJS_MIRRORS[i];
        try {
          if (onStatus) onStatus('正在加载 PDF 解析引擎…');
          // 先加载 worker 脚本，设置 globalThis.pdfjsWorker，这样在 file:// 协议下也能零跨域直接解析
          await loadScript(m.worker, 9000);
          await loadScript(m.lib, 9000);
          if (global.pdfjsLib) {
            return global.pdfjsLib;
          }
        } catch (err) {
          lastErr = err;
        }
      }
      pdfjsReadyPromise = null;
      throw new Error('PDF 解析组件加载失败（需要联网加载一次 pdf.js）。你也可以直接打开 PDF 全选复制，切到「粘贴文本」离线导入。' + (lastErr ? ' (' + lastErr.message + ')' : ''));
    })();

    return pdfjsReadyPromise;
  }

  /**
   * 根据 PDF 文本块的 (x, y) 坐标重建自然行与列间距
   */
  function reconstructPageLines(items) {
    const cleanItems = [];
    for (const item of items) {
      if (!item || typeof item.str !== 'string') continue;
      if (item.str === '' && !item.hasEOL) continue;
      const tx = item.transform || [12, 0, 0, 12, 0, 0];
      const x = tx[4];
      const y = tx[5];
      const fontSize = Math.max(Math.abs(tx[0]), Math.abs(tx[3]), 10);
      const width = item.width || 0;
      cleanItems.push({ str: item.str, x, y, width, fontSize });
    }

    if (!cleanItems.length) return [];

    // 按 y 从上到下（降序），同行按 x 从左到右（升序）
    cleanItems.sort((a, b) => {
      if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
      return a.x - b.x;
    });

    const rows = [];
    for (const item of cleanItems) {
      let placed = false;
      for (let r = rows.length - 1; r >= Math.max(0, rows.length - 3); r--) {
        const row = rows[r];
        const tolerance = Math.max(row.fontSize * 0.48, 4.2);
        if (Math.abs(row.y - item.y) <= tolerance) {
          row.items.push(item);
          placed = true;
          break;
        }
      }
      if (!placed) {
        rows.push({ y: item.y, fontSize: item.fontSize, items: [item] });
      }
    }

    rows.sort((a, b) => b.y - a.y);

    const lines = [];
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      let line = '';
      let prevEnd = null;
      let prevFontSize = row.fontSize;

      for (const item of row.items) {
        const text = item.str;
        if (!text) continue;
        if (prevEnd !== null) {
          const gap = item.x - prevEnd;
          if (gap > prevFontSize * 1.1) {
            line += '   ';
          } else if (gap > prevFontSize * 0.25) {
            if (!line.endsWith(' ') && !text.startsWith(' ')) {
              line += ' ';
            }
          }
        }
        line += text;
        prevEnd = item.x + item.width;
        prevFontSize = item.fontSize;
      }

      const trimmed = line.replace(/\s+$/g, '');
      if (trimmed) {
        lines.push(trimmed);
      }
    }

    return lines;
  }

  async function readPdfFile(file, onStatus) {
    const pdfjsLib = await ensurePdfJsLoaded(onStatus);
    const buffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true
    });
    const pdf = await loadingTask.promise;
    const allLines = [];

    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      if (onStatus) onStatus(`正在解析 PDF 第 ${pageNum} / ${pdf.numPages} 页…`);
      const page = await pdf.getPage(pageNum);
      const content = await page.getTextContent();
      const pageLines = reconstructPageLines(content.items || []);
      for (const l of pageLines) {
        allLines.push(l);
      }
    }

    return {
      text: allLines.join('\n'),
      pageCount: pdf.numPages
    };
  }

  global.PdfReader = {
    readPdfFile
  };
})(window);
