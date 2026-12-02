/** UniAI – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { AiModel } from '../models/aiModel.js';
import { ConversationModel } from '../models/conversationModel.js';

// GET /api/v1/ai/status
export const getStatus = (req, res) => {
  const status = AiModel.status();
  res.status(200).json({ success: true, message: 'Thành công', data: status });
};

// GET /api/v1/ai/usage – số lượt AI đã dùng
export const getUsage = async (req, res) => {
  const usage = await AiModel.usageSummary(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: usage });
};

// ---------- Hội thoại ----------

// GET /api/v1/ai/conversations
export const getConversations = async (req, res) => {
  const conversations = await ConversationModel.getAll(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: conversations });
};

// POST /api/v1/ai/conversations
export const createConversation = async (req, res) => {
  const conversation = await ConversationModel.create(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo cuộc hội thoại', data: conversation });
};

// GET /api/v1/ai/conversations/:id
export const getConversationById = async (req, res) => {
  const conversation = await ConversationModel.getById(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: conversation });
};

// PATCH /api/v1/ai/conversations/:id
export const updateConversation = async (req, res) => {
  const conversation = await ConversationModel.update(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật', data: conversation });
};

// DELETE /api/v1/ai/conversations/:id
export const deleteConversation = async (req, res) => {
  await ConversationModel.delete(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa cuộc hội thoại', data: null });
};

// POST /api/v1/ai/conversations/:id/messages – gửi câu hỏi, nhận câu trả lời
export const sendMessage = async (req, res) => {
  const reply = await ConversationModel.send(req.user.id, req.params.id, req.body.content);
  res.status(200).json({ success: true, message: 'Thành công', data: reply });
};
