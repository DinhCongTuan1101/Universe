/** UniDrive – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getDriveItems,
  getFolderTree,
  getTags,
  createFolder,
  updateFolder,
  deleteFolder,
  uploadFiles,
  getFileById,
  updateFile,
  copyFile,
  deleteFile,
  downloadFile,
  previewFile,
  getFileText,
  getFileChunk,
  reprocessFile,
  createEmbeddings,
  runFileAi,
  askDocuments,
} from '../controllers/driveController.js';
import { requireAuth } from '../middlewares/auth.js';
import { uploadLimiter, aiLimiter } from '../middlewares/rateLimiters.js';
import { uploadDriveFiles } from '../middlewares/upload.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateDriveList,
  validateCreateFolder,
  validateUpdateFolder,
  validateUpload,
  validateUpdateFile,
  validateCopyFile,
  validateFileAi,
  validateFileChunk,
  validateAskDocuments,
} from '../middlewares/validators/driveValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

// Danh sách và thư mục
router.get('/', validateDriveList, getDriveItems);
router.get('/folders/tree', getFolderTree);
router.get('/tags', getTags);
router.post('/folders', validateCreateFolder, createFolder);
router.patch('/folders/:id', validateUpdateFolder, updateFolder);
router.delete('/folders/:id', validateId, deleteFolder);

// File
router.post('/upload', uploadLimiter, uploadDriveFiles, validateUpload, uploadFiles);
router.get('/files/:id', validateId, getFileById);
router.patch('/files/:id', validateUpdateFile, updateFile);
router.post('/files/:id/copy', validateCopyFile, copyFile);
router.delete('/files/:id', validateId, deleteFile);
router.get('/files/:id/download', validateId, downloadFile);
router.get('/files/:id/preview', validateId, previewFile);
router.get('/files/:id/text', validateId, getFileText);
router.get('/files/:id/chunks/:chunkIndex', validateFileChunk, getFileChunk);

// Xử lý tài liệu và AI
router.post('/files/:id/reprocess', validateId, reprocessFile);
router.post('/files/:id/embeddings', aiLimiter, validateId, createEmbeddings);
router.post('/files/:id/ai', aiLimiter, validateFileAi, runFileAi);
router.post('/ask', aiLimiter, validateAskDocuments, askDocuments);

export default router;
