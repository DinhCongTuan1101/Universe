/** UniNote – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { NoteModel } from '../models/noteModel.js';

// GET /api/v1/notes
export const getNotes = async (req, res) => {
  const notes = await NoteModel.getAll(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: notes });
};

// POST /api/v1/notes
export const createNote = async (req, res) => {
  const note = await NoteModel.create(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo ghi chú', data: note });
};

// GET /api/v1/notes/:id
export const getNoteById = async (req, res) => {
  const note = await NoteModel.getById(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: note });
};

// PATCH /api/v1/notes/:id
export const updateNote = async (req, res) => {
  const note = await NoteModel.update(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã lưu', data: note });
};

// DELETE /api/v1/notes/:id
export const deleteNote = async (req, res) => {
  const result = await NoteModel.delete(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã chuyển vào thùng rác', data: result });
};

// ---------- Ảnh trong ghi chú ----------

// POST /api/v1/notes/:id/images
export const addNoteImage = async (req, res) => {
  const image = await NoteModel.uploadImage(req.user.id, req.params.id, req.file);
  res.status(201).json({ success: true, message: 'Đã tải ảnh lên', data: image });
};

// GET /api/v1/notes/:id/images/:fileId
export const getNoteImage = async (req, res) => {
  const { id, fileId } = req.params;
  const image = await NoteModel.imageFile(req.user.id, id, fileId);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'private, max-age=600');
  res.type(image.mime).sendFile(image.path);
};

// ---------- AI ----------

// POST /api/v1/notes/:id/ai
export const runNoteAi = async (req, res) => {
  const result = await NoteModel.aiAction(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};
