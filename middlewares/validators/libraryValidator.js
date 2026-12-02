import { z } from 'zod';
import { validate } from '../validate.js';
import { LibraryModel } from '../../models/libraryModel.js';
import { id, pagination } from './common.js';

const entityType = z.enum(LibraryModel.ENTITY_TYPES);
const trashType = z.enum(LibraryModel.TRASH_TYPES);

export const validateFavoriteList = validate({ query: z.object({ type: entityType.optional() }) });

export const validateSetFavorite = validate({
  body: z.object({ entityType, entityId: id, favorite: z.boolean() }),
});

export const validateRecentList = validate({
  query: z.object({
    type: entityType.optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
});

export const validateTrashItem = validate({ body: z.object({ entityType: trashType, entityId: id }) });

export const validateActivityList = validate({ query: pagination });
