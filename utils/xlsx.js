/**
 * Thư viện SheetJS (đọc/ghi Excel) đã cấu hình sẵn cho ES Modules.
 * Bản ESM không tự nạp module fs và bảng mã ký tự, nên phải gắn thủ công một lần ở đây.
 */
import fs from 'node:fs';
import XLSX, { set_fs, set_cptable } from 'xlsx';
import * as cptable from 'xlsx/dist/cpexcel.full.mjs';

set_fs(fs);
set_cptable(cptable); // cần cho file .xls đời cũ

export default XLSX;
