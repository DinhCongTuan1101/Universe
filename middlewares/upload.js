/**
 * Third-party middleware multer: đọc file gửi lên (multipart/form-data) vào req.file / req.files.
 * File nằm tạm trong RAM để Model kiểm tra NỘI DUNG trước khi ghi xuống ổ đĩa,
 * không tin tên file hay định dạng do trình duyệt khai báo.
 */
import multer from 'multer';
import config from '../config/index.js';

const MB = 1024 * 1024;

const createUploader = (maxBytes, maxFiles) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: maxFiles, fields: 20, fieldSize: 64 * 1024 },
  });

// Tên trong single('...') / array('...') phải trùng với tên trường mà frontend gửi lên
export const uploadDriveFiles = createUploader(config.storage.maxUploadBytes, 10).array('files', 10);
export const uploadAvatar = createUploader(2 * MB, 1).single('avatar');
export const uploadNoteImage = createUploader(8 * MB, 1).single('image');
export const uploadScheduleFile = createUploader(5 * MB, 1).single('file');
export const uploadSheetFile = createUploader(10 * MB, 1).single('file');
