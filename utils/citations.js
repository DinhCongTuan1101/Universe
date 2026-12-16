/**
 * Kiểm tra số trích dẫn [n] trong câu trả lời AI so với các đoạn tài liệu ĐÃ TRUY XUẤT thật.
 * AI có thể viết [7] dù chỉ có 3 đoạn => bỏ số đó đi, không để người dùng tưởng có nguồn thứ 7.
 */

// [1] hoặc [1, 3] hoặc [1][2] hoặc chữ[1] – chỉ gồm chữ số; không bắt [1](link) của Markdown.
// Bắt kèm 1 dấu cách phía trước để khi bỏ số bịa không để lại 2 dấu cách liền nhau.
const CITATION = /( ?)\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g;
// Đoạn code trong ``` ``` hoặc ` ` (vd. `arr[5]`) giữ nguyên, không coi là trích dẫn
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/;

/**
 * @param {string} text  câu trả lời của AI
 * @param {number} sourceCount  số đoạn đã truy xuất (đánh số 1..sourceCount)
 * @returns {{ text: string, citedRefs: number[], removedRefs: number[] }}
 */
export function cleanCitations(text, sourceCount) {
  const cited = new Set();
  const removed = new Set();

  const fixCitations = (whole, space, list) => {
    const keep = [];
    for (const part of list.split(',')) {
      const ref = Number(part.trim());
      if (ref >= 1 && ref <= sourceCount) {
        keep.push(ref);
        cited.add(ref);
      } else {
        removed.add(ref);
      }
    }
    if (keep.length === 0) return ''; // toàn số bịa => bỏ cả cặp ngoặc
    return `${space}[${keep.join(', ')}]`;
  };

  // split với nhóm bắt => phần tử lẻ là code, phần tử chẵn là văn bản thường
  const parts = String(text).split(CODE);
  for (let i = 0; i < parts.length; i += 2) parts[i] = parts[i].replace(CITATION, fixCitations);
  const cleaned = parts.join('');

  const byNumber = (a, b) => a - b;
  return { text: cleaned, citedRefs: [...cited].sort(byNumber), removedRefs: [...removed].sort(byNumber) };
}

/**
 * Nguồn lưu kèm câu trả lời: chỉ các đoạn đã truy xuất.
 * - AI có trích dẫn => chỉ giữ đoạn được trích (giữ nguyên số [n] để khớp với câu trả lời).
 * - AI không trích dẫn số nào => giữ mọi đoạn đã dùng làm ngữ cảnh, đánh dấu uncited để giao diện nói rõ.
 */
export function pickSources(items, citedRefs) {
  if (citedRefs.length === 0) return { items, uncited: true };
  const cited = [];
  for (const item of items) {
    if (citedRefs.includes(item.ref)) cited.push(item);
  }
  return { items: cited, uncited: false };
}
