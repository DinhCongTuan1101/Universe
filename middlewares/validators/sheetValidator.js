import { z } from 'zod';
import { validate } from '../validate.js';
import { SheetModel } from '../../models/sheetModel.js';
import { color, id, idParams, optionalId, searchText } from './common.js';

const sheetParams = z.object({ id, sheetId: id }); // /:id/sheets/:sheetId
const title = z.string().trim().min(1).max(191);

const cellStyle = z
  .object({
    b: z.boolean().optional(),
    i: z.boolean().optional(),
    u: z.boolean().optional(),
    align: z.enum(['left', 'center', 'right']).optional(),
    color: color.optional(),
    bg: color.optional(),
    fmt: z
      .object({
        type: z.enum(['general', 'number', 'percent', 'currency']),
        decimals: z.number().int().min(0).max(10).optional(),
      })
      .optional(),
  })
  .strict();

// { "A1": { v: "=SUM(B1:B3)", s: { b: true } }, ... }
const cells = z
  .record(
    z.string().regex(/^[A-Z]{1,3}\d{1,5}$/),
    z.object({ v: z.string().max(5000).optional(), s: cellStyle.optional() }).strict()
  )
  .refine((value) => Object.keys(value).length <= 100000, 'Quá nhiều ô');

// Độ rộng cột / chiều cao dòng: { "0": 120, "3": 80 }
const sizes = z.record(z.string().regex(/^\d{1,5}$/), z.number().int().min(16).max(800));

export const validateWorkbookList = validate({ query: z.object({ search: searchText, subjectId: optionalId }) });
export const validateCreateWorkbook = validate({ body: z.object({ title, subjectId: optionalId }) });
export const validateUpdateWorkbook = validate({
  params: idParams,
  body: z.object({ title: title.optional(), subjectId: optionalId }),
});
export const validateImportWorkbook = validate({ body: z.object({ title: z.string().trim().max(191).optional() }) });
export const validateExportWorkbook = validate({
  params: idParams,
  query: z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx'), sheetId: optionalId }),
});

export const validateAddSheet = validate({
  params: idParams,
  body: z.object({ name: z.string().trim().max(60).optional() }),
});
export const validateSheetParams = validate({ params: sheetParams });
export const validateSaveSheet = validate({
  params: sheetParams,
  body: z.object({
    version: z.number().int().positive().optional(),
    name: z.string().trim().min(1).max(60).optional(),
    cells: cells.optional(),
    rowCount: z.number().int().min(1).max(SheetModel.LIMITS.rows).optional(),
    colCount: z.number().int().min(1).max(SheetModel.LIMITS.cols).optional(),
    colWidths: sizes.optional(),
    rowHeights: sizes.optional(),
  }),
});

export const validateSuggestFormula = validate({
  body: z.object({ description: z.string().trim().min(3).max(1000), context: z.string().max(6000).optional() }),
});
export const validateExplainFormula = validate({ body: z.object({ formula: z.string().trim().min(2).max(2000) }) });
export const validateAnalyzeSheet = validate({ body: z.object({ csv: z.string().min(1).max(20000) }) });
