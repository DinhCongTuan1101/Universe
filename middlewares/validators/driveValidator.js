import { z } from 'zod';
import { validate } from '../validate.js';
import { color, id, idParams, optionalId, optionalText, searchText } from './common.js';

const folder = z.object({
  name: z.string().trim().min(1).max(191),
  parentId: optionalId,
  color: color.optional(),
});

export const validateDriveList = validate({
  query: z.object({
    view: z.enum(['my', 'shared', 'favorites', 'recent']).default('my'),
    folderId: optionalId,
    subjectId: optionalId,
    tagId: optionalId,
    search: searchText,
    sort: z.enum(['name', 'date', 'size']).default('name'),
    type: z.enum(['document', 'spreadsheet', 'presentation', 'image', 'archive']).optional(),
  }),
});

export const validateCreateFolder = validate({ body: folder });
export const validateUpdateFolder = validate({ params: idParams, body: folder.partial() });

export const validateUpload = validate({ body: z.object({ folderId: optionalId, subjectId: optionalId }) });

export const validateUpdateFile = validate({
  params: idParams,
  body: z.object({
    name: z.string().trim().min(1).max(255).optional(),
    folderId: optionalId,
    subjectId: optionalId,
    description: optionalText(5000),
    tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  }),
});

export const validateCopyFile = validate({ params: idParams, body: z.object({ folderId: optionalId }) });

// GET /files/:id/chunks/:chunkIndex – chunkIndex bắt đầu từ 0
export const validateFileChunk = validate({
  params: z.object({ id, chunkIndex: z.coerce.number().int().min(0) }),
});

export const validateFileAi = validate({
  params: idParams,
  body: z.object({ action: z.enum(['summarize', 'keypoints', 'explain', 'classify']) }),
});

export const validateAskDocuments = validate({
  body: z.object({
    fileIds: z.array(id).min(1).max(10),
    question: z.string().trim().min(2).max(2000),
  }),
});
