import { z } from 'zod';
import { validate } from '../validate.js';
import { color, emailText, id, idParams, optionalDateTime, optionalId, optionalText, pagination } from './common.js';

const status = z.enum(['TODO', 'IN_PROGRESS', 'DONE']);

const groupFields = z.object({
  name: z.string().trim().min(2).max(120),
  description: optionalText(5000),
  color: color.optional(),
});

const taskFields = z.object({
  title: z.string().trim().min(1).max(255),
  description: optionalText(10000),
  assigneeId: optionalId,
  dueAt: optionalDateTime,
  remindAt: optionalDateTime,
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  status: status.optional(),
});

const memberParams = z.object({ id, userId: id }); // /:id/members/:userId
const taskParams = z.object({ id, taskId: id }); // /:id/tasks/:taskId
const commentTarget = z.object({ targetType: z.enum(['GROUP', 'TASK']), targetId: id });

// ---------- Nhóm ----------
export const validateCreateGroup = validate({ body: groupFields });
export const validateUpdateGroup = validate({ params: idParams, body: groupFields.partial() });
export const validateJoinGroup = validate({ body: z.object({ code: z.string().trim().min(6).max(12) }) });
export const validateTransfer = validate({ params: idParams, body: z.object({ userId: id }) });

// ---------- Lời mời & thành viên ----------
export const validateInvite = validate({ params: idParams, body: z.object({ email: emailText }) });
export const validateRespondInvite = validate({ params: idParams, body: z.object({ accept: z.boolean() }) });
export const validateInviteParams = validate({ params: z.object({ id, inviteId: id }) });
export const validateMemberParams = validate({ params: memberParams });
export const validateUpdateMember = validate({
  params: memberParams,
  body: z.object({ role: z.enum(['LEADER', 'MEMBER']) }),
});

// ---------- Nhiệm vụ ----------
export const validateGroupTaskList = validate({
  params: idParams,
  query: z.object({ status: status.optional(), assigneeId: optionalId }),
});
export const validateCreateGroupTask = validate({ params: idParams, body: taskFields });
export const validateCreateGroupTasks = validate({
  params: idParams,
  body: z.object({ items: z.array(taskFields).min(1).max(20) }),
});
export const validateGroupTaskParams = validate({ params: taskParams });
export const validateUpdateGroupTask = validate({ params: taskParams, body: taskFields.partial() });

// ---------- Tài nguyên chia sẻ ----------
export const validateShareResource = validate({
  params: idParams,
  body: z
    .object({ type: z.enum(['FILE', 'NOTE']), fileId: optionalId, noteId: optionalId })
    .refine((body) => (body.type === 'FILE' ? body.fileId : body.noteId), 'Thiếu file hoặc ghi chú'),
});
export const validateResourceParams = validate({ params: z.object({ id, resourceId: id }) });

// ---------- Bình luận & lịch sử ----------
export const validateGroupCommentList = validate({ params: idParams, query: commentTarget });
export const validateAddGroupComment = validate({
  params: idParams,
  body: commentTarget.extend({ content: z.string().trim().min(1).max(5000) }),
});
export const validateGroupCommentParams = validate({ params: z.object({ id, commentId: id }) });
export const validateGroupActivity = validate({ params: idParams, query: pagination });

// ---------- AI ----------
export const validateGroupPlan = validate({
  params: idParams,
  body: z.object({ goal: z.string().trim().min(5).max(3000) }),
});
