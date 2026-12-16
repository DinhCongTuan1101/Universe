/**
 * Registry các Import Adapter cho UniSchedule.
 *
 * Mỗi adapter: { id, name, detect(workbook) => 0..1, parse(workbook) => ParsedSchedule }
 * ParsedSchedule = {
 *   adapter, sheetName,
 *   meta: { semester: { term, academicYear, phase, label }, student: {...}, totalCredits, shifts, shiftNotes },
 *   subjects: [{ key, code, name, credits, classCode, lecturer, rawTimeText, warnings,
 *                periods: [{ startDate, endDate, rawText, invalid, sessions: [{ dayOfWeek, periods, startPeriod, endPeriod, room, note, rawText }] }] }],
 *   warnings: [], errors: []
 * }
 * Thêm trường mới: viết file xxxAdapter.js và đăng ký vào ADAPTERS – không cần sửa nghiệp vụ UniSchedule.
 */
import XLSX from '../xlsx.js';
import { parse as parseCsv } from 'csv-parse/sync';
import { readWorkbook } from './sheetGrid.js';
import { kmaAdapter } from './kmaAdapter.js';
import { genericAdapter } from './genericAdapter.js';
import { detectFileType } from '../fileType.js';
import { badRequest, unprocessable } from '../errors.js';

export const ADAPTERS = [kmaAdapter, genericAdapter];

export function listAdapters() {
  return ADAPTERS.map((a) => ({ id: a.id, name: a.name }));
}

/** Dòng đầu có nhiều dấu ';' hơn dấu ',' => file CSV dùng ';' (Excel bản tiếng Việt hay xuất như vậy). */
function guessCsvDelimiter(text) {
  const firstLine = text.split('\n')[0];
  const semicolons = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  if (semicolons > commas) return ';';
  return ',';
}

function loadWorkbook(buffer, originalName) {
  const type = detectFileType(buffer, originalName, ['xls', 'xlsx', 'csv', 'txt']);
  if (!type) throw badRequest('Chỉ hỗ trợ file .xls, .xlsx hoặc .csv (nội dung file không khớp định dạng).');
  if (type.ext === 'csv' || type.ext === 'txt') {
    let text = buffer.toString('utf8').replace(/^﻿/, '');
    const delimiter = guessCsvDelimiter(text);
    let records;
    try {
      records = parseCsv(text, { delimiter, relax_column_count: true, skip_empty_lines: false, bom: true });
    } catch (err) {
      throw unprocessable(`CSV không hợp lệ: ${err.message}`);
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(records), 'CSV');
    return { workbook: wb, format: 'csv' };
  }
  try {
    return { workbook: readWorkbook(buffer), format: type.ext };
  } catch {
    throw unprocessable('Không đọc được file bảng tính (file hỏng hoặc được bảo vệ bằng mật khẩu).');
  }
}

/**
 * @param {Buffer} buffer
 * @param {string} originalName
 * @param {string} [adapterId] chỉ định adapter; bỏ trống = tự nhận diện
 */
export function parseScheduleFile(buffer, originalName, adapterId) {
  const { workbook, format } = loadWorkbook(buffer, originalName);
  let adapter;
  if (adapterId) {
    adapter = ADAPTERS.find((a) => a.id === adapterId);
    if (!adapter) throw badRequest('Định dạng import không được hỗ trợ');
  } else {
    const scored = ADAPTERS.map((a) => ({ a, score: a.detect(workbook) })).sort((x, y) => y.score - x.score);
    adapter = scored[0].score > 0 ? scored[0].a : ADAPTERS[0];
  }
  const result = adapter.parse(workbook);
  result.format = format;
  return result;
}
