/** UniSheet – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { SheetModel } from '../models/sheetModel.js';

// GET /api/v1/sheets
export const getWorkbooks = async (req, res) => {
  const workbooks = await SheetModel.getAll(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: workbooks });
};

// POST /api/v1/sheets
export const createWorkbook = async (req, res) => {
  const workbook = await SheetModel.create(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo bảng tính', data: workbook });
};

// POST /api/v1/sheets/import
export const importWorkbook = async (req, res) => {
  const workbook = await SheetModel.importFile(req.user.id, req.file, req.body);
  res.status(201).json({ success: true, message: 'Đã nhập bảng tính', data: workbook });
};

// ---------- AI (đặt trước /:id để chữ "ai" không bị hiểu nhầm là id) ----------

// POST /api/v1/sheets/ai/formula
export const suggestFormula = async (req, res) => {
  const suggestion = await SheetModel.aiSuggestFormula(req.user.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: suggestion });
};

// POST /api/v1/sheets/ai/explain
export const explainFormula = async (req, res) => {
  const explanation = await SheetModel.aiExplainFormula(req.user.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: explanation });
};

// POST /api/v1/sheets/ai/analyze
export const analyzeSheet = async (req, res) => {
  const analysis = await SheetModel.aiAnalyze(req.user.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: analysis });
};

// ---------- Một bảng tính ----------

// GET /api/v1/sheets/:id
export const getWorkbookById = async (req, res) => {
  const workbook = await SheetModel.getById(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: workbook });
};

// PATCH /api/v1/sheets/:id
export const updateWorkbook = async (req, res) => {
  const workbook = await SheetModel.update(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật', data: workbook });
};

// DELETE /api/v1/sheets/:id
export const deleteWorkbook = async (req, res) => {
  await SheetModel.delete(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã chuyển bảng tính vào thùng rác', data: null });
};

// GET /api/v1/sheets/:id/export
export const exportWorkbook = async (req, res) => {
  const file = await SheetModel.exportFile(req.user.id, req.params.id, req.query);
  res.set('Content-Disposition', `attachment; filename="export.${req.query.format}"; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  res.type(file.mime).send(file.buffer);
};

// ---------- Các trang tính trong bảng tính ----------

// POST /api/v1/sheets/:id/sheets
export const addSheet = async (req, res) => {
  const sheet = await SheetModel.addSheet(req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, message: 'Đã thêm trang tính', data: sheet });
};

// PATCH /api/v1/sheets/:id/sheets/:sheetId
export const saveSheet = async (req, res) => {
  const sheet = await SheetModel.saveSheet(req.user.id, req.params.id, req.params.sheetId, req.body);
  res.status(200).json({ success: true, message: 'Đã lưu', data: sheet });
};

// POST /api/v1/sheets/:id/sheets/:sheetId/duplicate
export const duplicateSheet = async (req, res) => {
  const sheet = await SheetModel.duplicateSheet(req.user.id, req.params.id, req.params.sheetId);
  res.status(201).json({ success: true, message: 'Đã nhân bản trang tính', data: sheet });
};

// DELETE /api/v1/sheets/:id/sheets/:sheetId
export const deleteSheet = async (req, res) => {
  await SheetModel.deleteSheet(req.user.id, req.params.id, req.params.sheetId);
  res.status(200).json({ success: true, message: 'Đã xóa trang tính', data: null });
};
