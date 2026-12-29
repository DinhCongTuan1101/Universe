/** UniSchedule – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import {
  getSemesters,
  createSemester,
  updateSemester,
  deleteSemester,
  getSubjects,
  getSubjectOptions,
  getSubjectById,
  checkSubjectConflicts,
  createSubject,
  updateSubject,
  deleteSubject,
  getMeetings,
  getTaskSessions,
  getUnscheduledReviews,
  getMeetingById,
  updateMeeting,
  deleteMeeting,
  getConflicts,
  getAdapters,
  downloadTemplate,
  getImports,
  previewImport,
  revalidateImport,
  checkImportConflicts,
  confirmImport,
  cancelImport,
} from '../controllers/scheduleController.js';
import { requireAuth } from '../middlewares/auth.js';
import { uploadLimiter } from '../middlewares/rateLimiters.js';
import { uploadScheduleFile } from '../middlewares/upload.js';
import { validateId } from '../middlewares/validators/common.js';
import {
  validateCreateSemester,
  validateUpdateSemester,
  validateSubjectList,
  validateCreateSubject,
  validateUpdateSubject,
  validateCheckSubjectConflicts,
  validateMeetingList,
  validateUnscheduledReviews,
  validateUpdateMeeting,
  validateRevalidateImport,
  validateConfirmImport,
  validateCheckImportConflicts,
} from '../middlewares/validators/scheduleValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

// Học kỳ
router.get('/semesters', getSemesters);
router.post('/semesters', validateCreateSemester, createSemester);
router.patch('/semesters/:id', validateUpdateSemester, updateSemester);
router.delete('/semesters/:id', validateId, deleteSemester);

// Môn học
router.get('/subjects', validateSubjectList, getSubjects);
router.get('/subjects/options', getSubjectOptions);
router.get('/subjects/:id', validateId, getSubjectById);
router.post('/subjects/check-conflicts', validateCheckSubjectConflicts, checkSubjectConflicts); // chỉ kiểm tra, không lưu
router.post('/subjects', validateCreateSubject, createSubject);
router.patch('/subjects/:id', validateUpdateSubject, updateSubject);
router.delete('/subjects/:id', validateId, deleteSubject);

// Buổi học cụ thể theo ngày
router.get('/meetings', validateMeetingList, getMeetings);
router.get('/task-sessions', validateMeetingList, getTaskSessions); // phiên task đã xếp giờ (không phải buổi học)
router.get('/unscheduled-reviews', validateUnscheduledReviews, getUnscheduledReviews); // task ôn chưa xếp giờ
router.get('/meetings/:id', validateId, getMeetingById);
router.patch('/meetings/:id', validateUpdateMeeting, updateMeeting);
router.delete('/meetings/:id', validateId, deleteMeeting); // xóa đúng một buổi theo ngày
router.get('/conflicts', validateMeetingList, getConflicts);

// Nhập thời khóa biểu từ file
router.get('/import/adapters', getAdapters);
router.get('/import/template', downloadTemplate);
router.get('/imports', getImports);
router.post('/import/preview', uploadLimiter, uploadScheduleFile, previewImport);
router.post('/import/:id/revalidate', validateRevalidateImport, revalidateImport);
router.post('/import/:id/check-conflicts', validateCheckImportConflicts, checkImportConflicts); // chỉ kiểm tra, không lưu
router.post('/import/:id/confirm', validateConfirmImport, confirmImport);
router.delete('/import/:id', validateId, cancelImport);

export default router;
