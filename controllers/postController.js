/** UniShare – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { PostModel } from '../models/postModel.js';

// ---------- Bài viết ----------

// GET /api/v1/community/posts
export const getPosts = async (req, res) => {
  const posts = await PostModel.getAll(req.user, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: posts });
};

// GET /api/v1/community/facets – danh sách môn học, chủ đề để lọc
export const getFacets = async (req, res) => {
  const facets = await PostModel.facets();
  res.status(200).json({ success: true, message: 'Thành công', data: facets });
};

// POST /api/v1/community/posts
export const createPost = async (req, res) => {
  const post = await PostModel.create(req.user, req.body);
  res.status(201).json({ success: true, message: 'Đã đăng bài', data: post });
};

// GET /api/v1/community/posts/:id
export const getPostById = async (req, res) => {
  const post = await PostModel.getById(req.user, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: post });
};

// PATCH /api/v1/community/posts/:id
export const updatePost = async (req, res) => {
  const post = await PostModel.update(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật bài viết', data: post });
};

// DELETE /api/v1/community/posts/:id
export const deletePost = async (req, res) => {
  await PostModel.delete(req.user, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa bài viết', data: null });
};

// PUT /api/v1/community/posts/:id/rating
export const ratePost = async (req, res) => {
  const rating = await PostModel.rate(req.user, req.params.id, req.body.value);
  res.status(200).json({ success: true, message: 'Cảm ơn bạn đã đánh giá', data: rating });
};

// ---------- Bình luận ----------

// GET /api/v1/community/posts/:id/comments
export const getComments = async (req, res) => {
  const comments = await PostModel.listComments(req.user, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: comments });
};

// POST /api/v1/community/posts/:id/comments
export const addComment = async (req, res) => {
  const comment = await PostModel.addComment(req.user, req.params.id, req.body.content);
  res.status(201).json({ success: true, message: 'Đã gửi bình luận', data: comment });
};

// DELETE /api/v1/community/comments/:id
export const deleteComment = async (req, res) => {
  await PostModel.deleteComment(req.user, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa bình luận', data: null });
};

// POST /api/v1/community/reports – báo cáo vi phạm
export const createReport = async (req, res) => {
  const report = await PostModel.report(req.user, req.body);
  res.status(201).json({ success: true, message: 'Đã gửi báo cáo – cảm ơn bạn', data: report });
};

// ---------- Kiểm duyệt (Moderator và Admin) ----------

// GET /api/v1/community/moderation/reports
export const getReports = async (req, res) => {
  const reports = await PostModel.listReports(req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: reports });
};

// POST /api/v1/community/moderation/reports/:id/resolve
export const resolveReport = async (req, res) => {
  const report = await PostModel.resolveReport(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã xử lý báo cáo', data: report });
};

// PATCH /api/v1/community/moderation/posts/:id
export const moderatePost = async (req, res) => {
  const post = await PostModel.moderatePost(req.user, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật trạng thái bài viết', data: post });
};
