/** UniSchedule – tầng Controller: nhận req, gọi Model, trả JSON về cho frontend. */
import { ScheduleModel } from '../models/scheduleModel.js';
import { parseScheduleFile, listAdapters } from '../utils/importers/index.js';
import { genericAdapter } from '../utils/importers/genericAdapter.js';
import { decodeOriginalName } from '../utils/fileType.js';
import { badRequest } from '../utils/errors.js';

// ---------- Học kỳ ----------

// GET /api/v1/schedules/semesters
export const getSemesters = async (req, res) => {
  const semesters = await ScheduleModel.listSemesters(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: semesters });
};

// POST /api/v1/schedules/semesters
export const createSemester = async (req, res) => {
  const semester = await ScheduleModel.createSemester(req.user.id, req.body);
  res.status(201).json({ success: true, message: 'Đã tạo học kỳ', data: semester });
};

// PATCH /api/v1/schedules/semesters/:id
export const updateSemester = async (req, res) => {
  const semester = await ScheduleModel.updateSemester(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật học kỳ', data: semester });
};

// DELETE /api/v1/schedules/semesters/:id
export const deleteSemester = async (req, res) => {
  await ScheduleModel.deleteSemester(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa học kỳ', data: null });
};

// ---------- Môn học ----------

// GET /api/v1/schedules/subjects
export const getSubjects = async (req, res) => {
  const subjects = await ScheduleModel.listSubjects(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: subjects });
};

// GET /api/v1/schedules/subjects/options – danh sách rút gọn cho ô chọn môn học
export const getSubjectOptions = async (req, res) => {
  const options = await ScheduleModel.subjectOptions(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: options });
};

// GET /api/v1/schedules/subjects/:id
export const getSubjectById = async (req, res) => {
  const subject = await ScheduleModel.getSubject(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: subject });
};

// POST /api/v1/schedules/subjects/check-conflicts – kiểm tra trùng lịch, KHÔNG lưu gì
export const checkSubjectConflicts = async (req, res) => {
  const result = await ScheduleModel.checkSubjectConflicts(req.user.id, req.body);
  res.status(200).json({ success: true, message: result.hasConflict ? 'Lịch học bị trùng' : 'Không trùng lịch', data: result });
};

// POST /api/v1/schedules/subjects
// Trùng lịch mà chưa xác nhận => Model ném 409 (SCHEDULE_CONFLICT / SCHEDULE_CHANGED), không lưu gì.
export const createSubject = async (req, res) => {
  const subject = await ScheduleModel.createSubject(req.user.id, req.body);
  const message = subject.replacedSubjects.length ? `Đã xóa ${subject.replacedSubjects.length} môn cũ và thêm môn mới` : 'Đã thêm môn học';
  res.status(201).json({ success: true, message, data: subject });
};

// PATCH /api/v1/schedules/subjects/:id
export const updateSubject = async (req, res) => {
  const subject = await ScheduleModel.updateSubject(req.user.id, req.params.id, req.body);
  const message = subject.replacedSubjects.length ? `Đã xóa ${subject.replacedSubjects.length} môn cũ và cập nhật môn học` : 'Đã cập nhật môn học';
  res.status(200).json({ success: true, message, data: subject });
};

// DELETE /api/v1/schedules/subjects/:id
export const deleteSubject = async (req, res) => {
  await ScheduleModel.deleteSubject(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã xóa môn học', data: null });
};

// ---------- Buổi học cụ thể theo ngày ----------

// GET /api/v1/schedules/meetings
export const getMeetings = async (req, res) => {
  const meetings = await ScheduleModel.listMeetings(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: meetings });
};

// GET /api/v1/schedules/task-sessions – phiên task đã xếp giờ trong khoảng ngày (vẽ cạnh buổi học)
export const getTaskSessions = async (req, res) => {
  const sessions = await ScheduleModel.listTaskSessions(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: sessions });
};

// GET /api/v1/schedules/unscheduled-reviews – task ôn cá nhân chưa xếp giờ (khu vực chờ xếp giờ trên UniSchedule)
export const getUnscheduledReviews = async (req, res) => {
  const result = await ScheduleModel.listUnscheduledReviews(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: result });
};

// GET /api/v1/schedules/meetings/:id
export const getMeetingById = async (req, res) => {
  const meeting = await ScheduleModel.getMeeting(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Thành công', data: meeting });
};

// PATCH /api/v1/schedules/meetings/:id
export const updateMeeting = async (req, res) => {
  const meeting = await ScheduleModel.updateMeeting(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã cập nhật buổi học', data: meeting });
};

// DELETE /api/v1/schedules/meetings/:id – xóa đúng một buổi học (không xóa lịch lặp hay môn học)
export const deleteMeeting = async (req, res) => {
  const result = await ScheduleModel.deleteMeeting(req.user.id, req.params.id);
  let message = 'Đã xóa buổi học';
  if (result.keptTaskCount) message = `Đã xóa buổi học. ${result.keptTaskCount} công việc của buổi vẫn được giữ trong UniTask`;
  res.status(200).json({ success: true, message, data: result });
};

// GET /api/v1/schedules/conflicts – các buổi học bị trùng giờ
export const getConflicts = async (req, res) => {
  const conflicts = await ScheduleModel.conflicts(req.user.id, req.query);
  res.status(200).json({ success: true, message: 'Thành công', data: conflicts });
};

// ---------- Nhập thời khóa biểu từ file ----------

// GET /api/v1/schedules/import/adapters – các định dạng file được hỗ trợ
export const getAdapters = (req, res) => {
  const adapters = listAdapters();
  res.status(200).json({ success: true, message: 'Thành công', data: adapters });
};

// GET /api/v1/schedules/import/template
export const downloadTemplate = (req, res) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="universe-mau-thoi-khoa-bieu.csv"');
  res.send(genericAdapter.TEMPLATE_CSV);
};

// GET /api/v1/schedules/imports – lịch sử nhập
export const getImports = async (req, res) => {
  const imports = await ScheduleModel.listImports(req.user.id);
  res.status(200).json({ success: true, message: 'Thành công', data: imports });
};

// POST /api/v1/schedules/import/preview
export const previewImport = async (req, res) => {
  if (!req.file) throw badRequest('Vui lòng chọn file thời khóa biểu');
  const fileName = decodeOriginalName(req.file.originalname);
  const parsed = parseScheduleFile(req.file.buffer, fileName, req.body.adapter);
  const preview = await ScheduleModel.previewImport(req.user.id, parsed, fileName);
  res.status(200).json({ success: true, message: 'Đã đọc file – hãy kiểm tra trước khi lưu', data: preview });
};

// POST /api/v1/schedules/import/:id/revalidate – kiểm tra lại sau khi người dùng chỉnh sửa
export const revalidateImport = async (req, res) => {
  const preview = await ScheduleModel.revalidateImport(req.user.id, req.params.id, req.body.subjects);
  res.status(200).json({ success: true, message: 'Thành công', data: preview });
};

// POST /api/v1/schedules/import/:id/check-conflicts – kiểm tra trùng với lịch đã có, KHÔNG lưu gì
export const checkImportConflicts = async (req, res) => {
  const result = await ScheduleModel.checkImportConflicts(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: result.hasConflict ? 'Lịch học bị trùng' : 'Không trùng lịch', data: result });
};

// POST /api/v1/schedules/import/:id/confirm – lưu chính thức
export const confirmImport = async (req, res) => {
  const result = await ScheduleModel.confirmImport(req.user.id, req.params.id, req.body);
  res.status(200).json({ success: true, message: 'Đã nhập thời khóa biểu', data: result });
};

// DELETE /api/v1/schedules/import/:id
export const cancelImport = async (req, res) => {
  await ScheduleModel.cancelImport(req.user.id, req.params.id);
  res.status(200).json({ success: true, message: 'Đã hủy phiên import', data: null });
};
