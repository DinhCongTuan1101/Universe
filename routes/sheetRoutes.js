/** UniSheet – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getWorkbooks,
  createWorkbook,
  importWorkbook,
  suggestFormula,
  explainFormula,
  analyzeSheet,
  getWorkbookById,
  updateWorkbook,
  deleteWorkbook,
  exportWorkbook,
  addSheet,
  saveSheet,
  duplicateSheet,
  deleteSheet,
} from '../controllers/sheetController.js';
import { requireAuth } from '../middlewares/auth.js';
import { uploadLimiter, aiLimiter } from '../middlewares/rateLimiters.js';
import { uploadSheetFile } from '../middlewares/upload.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateWorkbookList,
  validateCreateWorkbook,
  validateImportWorkbook,
  validateSuggestFormula,
  validateExplainFormula,
  validateAnalyzeSheet,
  validateUpdateWorkbook,
  validateExportWorkbook,
  validateAddSheet,
  validateSaveSheet,
  validateSheetParams,
} from '../middlewares/validators/sheetValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/', validateWorkbookList, getWorkbooks);
router.post('/', validateCreateWorkbook, createWorkbook);
router.post('/import', uploadLimiter, uploadSheetFile, validateImportWorkbook, importWorkbook);

// AI (đặt trước /:id để chữ "ai" không bị hiểu nhầm là id)
router.post('/ai/formula', aiLimiter, validateSuggestFormula, suggestFormula);
router.post('/ai/explain', aiLimiter, validateExplainFormula, explainFormula);
router.post('/ai/analyze', aiLimiter, validateAnalyzeSheet, analyzeSheet);

// Một bảng tính
router.get('/:id', validateId, getWorkbookById);
router.patch('/:id', validateUpdateWorkbook, updateWorkbook);
router.delete('/:id', validateId, deleteWorkbook);
router.get('/:id/export', validateExportWorkbook, exportWorkbook);

// Các trang tính trong bảng tính
router.post('/:id/sheets', validateAddSheet, addSheet);
router.patch('/:id/sheets/:sheetId', validateSaveSheet, saveSheet);
router.post('/:id/sheets/:sheetId/duplicate', validateSheetParams, duplicateSheet);
router.delete('/:id/sheets/:sheetId', validateSheetParams, deleteSheet);

export default router;
