/** UniDrive – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { DriveModel } from '../models/driveModel.js';
import { DocumentModel } from '../models/documentModel.js';

/** Gửi file về trình duyệt. inline = true: xem trực tiếp; false: tải xuống. */
const sendDriveFile = async (req, res, inline) => {
  const file = await DriveModel.fileForDownload(req.user.id, req.params.id, { inline });
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'private, no-store');

  // File do người dùng tải lên có thể chứa mã độc: sandbox không cho chạy script.
  // Riêng PDF không đặt sandbox vì trình xem PDF của Chrome từ chối hiển thị.
  if (file.ext === 'pdf') res.set('Content-Security-Policy', "default-src 'none'; object-src 'self'");
  else res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");

  // Tên file có dấu tiếng Việt phải mã hóa; filename="..." là tên không dấu cho trình duyệt cũ
  const simpleName = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  const disposition = file.inline ? 'inline' : 'attachment';
  res.set('Content-Disposition', `${disposition}; filename="${simpleName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`);

  const isText = ['txt', 'md', 'csv'].includes(file.ext);
  res.type(isText ? 'text/plain; charset=utf-8' : file.mime).sendFile(file.path);
};

// ---------- Danh sách và thư mục ----------

// GET /api/v1/drive
export const getDriveItems = async (req, res) => {
  const items = await DriveModel.getAll(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: items });
};

// GET /api/v1/drive/folders/tree
export const getFolderTree = async (req, res) => {
  const tree = await DriveModel.folderTree(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: tree });
};

// GET /api/v1/drive/tags
export const getTags = async (req, res) => {
  const tags = await DriveModel.listTags(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: tags });
};

// POST /api/v1/drive/folders
export const createFolder = async (req, res) => {
  const folder = await DriveModel.createFolder(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo thư mục', data: folder });
};

// PATCH /api/v1/drive/folders/:id
export const updateFolder = async (req, res) => {
  const folder = await DriveModel.updateFolder(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật thư mục', data: folder });
};

// DELETE /api/v1/drive/folders/:id
export const deleteFolder = async (req, res) => {
  await DriveModel.deleteFolder(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã chuyển thư mục vào thùng rác', data: null });
};

// ---------- File ----------

// POST /api/v1/drive/upload
export const uploadFiles = async (req, res) => {
  const result = await DriveModel.upload(req.user.id, req.files, req.body);
  let message = `Đã tải lên ${result.files.length} file`;
  if (result.rejected.length > 0) message += `, ${result.rejected.length} file bị từ chối`;
  res.status(201).json({ success: true, message, data: result });
};

// GET /api/v1/drive/files/:id
export const getFileById = async (req, res) => {
  const file = await DriveModel.getFile(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: file });
};

// PATCH /api/v1/drive/files/:id
export const updateFile = async (req, res) => {
  const file = await DriveModel.updateFile(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật file', data: file });
};

// POST /api/v1/drive/files/:id/copy
export const copyFile = async (req, res) => {
  const file = await DriveModel.copyFile(req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, message: 'Đã sao chép file', data: file });
};

// DELETE /api/v1/drive/files/:id
export const deleteFile = async (req, res) => {
  await DriveModel.deleteFile(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã chuyển file vào thùng rác', data: null });
};

// GET /api/v1/drive/files/:id/download
export const downloadFile = async (req, res) => {
  await sendDriveFile(req, res, false);
};

// GET /api/v1/drive/files/:id/preview
export const previewFile = async (req, res) => {
  await sendDriveFile(req, res, true);
};

// GET /api/v1/drive/files/:id/text – văn bản trích xuất từ tài liệu
export const getFileText = async (req, res) => {
  const text = await DriveModel.fileText(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: text });
};

// GET /api/v1/drive/files/:id/chunks/:chunkIndex – một đoạn được trích dẫn (mở từ nguồn của UniAI)
export const getFileChunk = async (req, res) => {
  const chunk = await DriveModel.getChunk(req.user.id, req.params.id, req.params.chunkIndex);
  res.status(200).json({ success: true, message: 'Thành công', data: chunk });
};

// ---------- Xử lý tài liệu và AI ----------

// POST /api/v1/drive/files/:id/reprocess
export const reprocessFile = async (req, res) => {
  const document = await DocumentModel.retry(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã đưa tài liệu vào hàng đợi xử lý', data: document });
};

// POST /api/v1/drive/files/:id/embeddings
export const createEmbeddings = async (req, res) => {
  const result = await DocumentModel.generateEmbeddings(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã tạo embedding cho tài liệu', data: result });
};

// POST /api/v1/drive/files/:id/ai – tóm tắt, ý chính, giải thích, phân loại
export const runFileAi = async (req, res) => {
  const result = await DriveModel.aiAction(req.user.id, req.params.id, req.body.action);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// POST /api/v1/drive/ask – hỏi đáp dựa trên tài liệu
export const askDocuments = async (req, res) => {
  const answer = await DriveModel.ask(req.user.id, req.body.fileIds, req.body.question);
  res.status(200).json({ success: true, message: 'Thành công', data: answer });
};
