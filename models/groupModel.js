/**
 * UniGroup: nhóm học tập, thành viên, lời mời, nhiệm vụ, tài nguyên chia sẻ, bình luận.
 * Tầng Model: đọc/ghi MySQL và quy tắc nghiệp vụ, KHÔNG chứa req, res.
 */
import crypto from 'node:crypto';
import prisma from '../config/database.js';
import { ActivityModel } from './activityModel.js';
import { NotificationModel } from './notificationModel.js';
import { LibraryModel } from './libraryModel.js';
import { AiModel } from './aiModel.js';
import aiPrompts from '../utils/aiPrompts.js';
import { notFound, forbidden, badRequest, conflict } from '../utils/errors.js';

// Bỏ các ký tự dễ nhầm (I, O, 0, 1) để người dùng gõ mã tham gia không bị sai
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const TASK_STATUS_LABELS = { TODO: 'Cần làm', IN_PROGRESS: 'Đang làm', DONE: 'Hoàn thành' };

/** Mã tham gia ngẫu nhiên 8 ký tự (crypto.randomInt an toàn hơn Math.random). */
function newCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/** Thử tối đa 6 mã để tránh trùng mã của nhóm khác (cột joinCode là UNIQUE). */
async function generateUniqueJoinCode() {
  let joinCode = newCode();
  for (let attempt = 0; attempt < 5; attempt++) {
    const taken = await prisma.group.findUnique({ where: { joinCode } });
    if (!taken) break;
    joinCode = newCode();
  }
  return joinCode;
}

const MEMBER_SELECT = { id: true, role: true, joinedAt: true, user: { select: { id: true, fullName: true, email: true, avatarPath: true } } };

// ------------------------------------------------------------------ Phân quyền
/** Trả về { group, member } nếu người dùng là thành viên, ngược lại 404 (không tiết lộ nhóm tồn tại). */
async function membership(userId, groupId) {
  const member = await prisma.groupMember.findFirst({ where: { groupId, userId, group: { deletedAt: null } }, include: { group: true } });
  if (!member) throw notFound('Không tìm thấy nhóm hoặc bạn không phải thành viên');
  return { group: member.group, member, isLeader: member.role === 'LEADER', isOwner: member.group.ownerId === userId };
}

async function requireLeader(userId, groupId) {
  const m = await membership(userId, groupId);
  if (!m.isLeader) throw forbidden('Chỉ trưởng nhóm mới được thực hiện thao tác này');
  return m;
}

async function groupLog(userId, groupId, action, summary, opts = {}) {
  await ActivityModel.log(userId, action, summary, { ...opts, groupId });
}

/** Id các thành viên nhóm (bỏ một người nếu cần, vd: không tự gửi thông báo cho chính mình). */
async function memberIds(groupId, exceptUserId) {
  const where = { groupId };
  if (exceptUserId) where.NOT = { userId: exceptUserId };
  const rows = await prisma.groupMember.findMany({ where, select: { userId: true } });
  return rows.map((r) => r.userId);
}

/** Gửi thông báo hoạt động nhóm cho một hoặc nhiều người. */
function notifyGroup(recipients, title, link, body) {
  return NotificationModel.notify(recipients, { type: 'group.activity', title, body, link });
}

// ------------------------------------------------------------------ Nhóm
async function getAll(userId) {
  const rows = await prisma.group.findMany({
    where: { deletedAt: null, members: { some: { userId } } },
    include: {
      _count: { select: { members: true, resources: true, tasks: { where: { deletedAt: null } } } },
      members: { where: { userId }, select: { role: true } },
      owner: { select: { id: true, fullName: true } },
    },
    orderBy: { updatedAt: 'desc' },
  });
  const invites = await prisma.groupInvite.findMany({
    where: { inviteeId: userId, status: 'PENDING', group: { deletedAt: null } },
    include: { group: { select: { id: true, name: true, color: true } }, inviter: { select: { fullName: true } } },
    orderBy: { createdAt: 'desc' },
  });
  // members chỉ chứa dòng của chính người dùng => lấy ra vai trò của họ trong từng nhóm
  const groups = [];
  for (const row of rows) {
    const { members, ...group } = row;
    groups.push({ ...group, myRole: members[0]?.role });
  }
  return { groups, invites };
}

async function create(userId, { name, description, color }) {
  const joinCode = await generateUniqueJoinCode();
  // Người tạo nhóm đồng thời là trưởng nhóm đầu tiên
  const g = await prisma.group.create({
    data: { name, description, color, ownerId: userId, joinCode, members: { create: { userId, role: 'LEADER' } } },
  });
  await groupLog(userId, g.id, 'group.create', `Tạo nhóm "${name}"`, { entityType: 'GROUP', entityId: g.id });
  return getById(userId, g.id);
}

async function getById(userId, groupId) {
  const { isLeader, isOwner } = await membership(userId, groupId);
  const g = await prisma.group.findUnique({
    where: { id: groupId },
    include: {
      members: { select: MEMBER_SELECT, orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }] },
      owner: { select: { id: true, fullName: true } },
      _count: { select: { resources: true, tasks: { where: { deletedAt: null } } } },
    },
  });
  const progress = await taskProgress(groupId);

  // Chỉ trưởng nhóm thấy mã mời và danh sách lời mời đang chờ
  let pendingInvites = [];
  if (isLeader) {
    pendingInvites = await prisma.groupInvite.findMany({
      where: { groupId, status: 'PENDING' },
      include: { invitee: { select: { id: true, fullName: true, email: true } } },
    });
  }

  await LibraryModel.touchRecent(userId, 'GROUP', groupId);
  return {
    ...g,
    joinCode: isLeader ? g.joinCode : undefined,
    myRole: isLeader ? 'LEADER' : 'MEMBER',
    isOwner,
    progress,
    pendingInvites,
  };
}

/** Đếm nhiệm vụ chính (không tính việc con) theo trạng thái và % hoàn thành. */
async function taskProgress(groupId) {
  const counts = await prisma.task.groupBy({ by: ['status'], where: { groupId, deletedAt: null, parentId: null }, _count: true });
  const progress = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
  for (const row of counts) progress[row.status] = row._count;

  const total = progress.TODO + progress.IN_PROGRESS + progress.DONE;
  let percent = 0;
  if (total > 0) percent = Math.round((progress.DONE / total) * 100);
  return { ...progress, total, percent };
}

async function update(userId, groupId, data) {
  await requireLeader(userId, groupId);
  await prisma.group.update({ where: { id: groupId }, data });
  await groupLog(userId, groupId, 'group.update', 'Cập nhật thông tin nhóm', { entityType: 'GROUP', entityId: groupId });
  return getById(userId, groupId);
}

async function remove(userId, groupId) {
  const { isOwner, group } = await membership(userId, groupId);
  if (!isOwner) throw forbidden('Chỉ người tạo nhóm mới được xóa nhóm');
  await prisma.group.update({ where: { id: groupId }, data: { deletedAt: new Date() } });
  const recipients = await memberIds(groupId, userId);
  await notifyGroup(recipients, `Nhóm "${group.name}" đã bị giải tán`, '/groups');
}

async function regenerateCode(userId, groupId) {
  await requireLeader(userId, groupId);
  const g = await prisma.group.update({ where: { id: groupId }, data: { joinCode: newCode() } });
  return { joinCode: g.joinCode };
}

async function joinByCode(userId, code) {
  const g = await prisma.group.findFirst({ where: { joinCode: code.toUpperCase(), deletedAt: null } });
  if (!g) throw notFound('Mã tham gia không đúng');
  const exists = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId: g.id, userId } } });
  if (exists) throw conflict('Bạn đã là thành viên của nhóm này');
  await addMember(userId, g);
  return getById(userId, g.id);
}

async function addMember(userId, group) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { fullName: true } });
  await prisma.$transaction([
    prisma.groupMember.create({ data: { groupId: group.id, userId, role: 'MEMBER' } }),
    prisma.groupInvite.updateMany({ where: { groupId: group.id, inviteeId: userId, status: 'PENDING' }, data: { status: 'ACCEPTED' } }),
  ]);
  await groupLog(userId, group.id, 'group.join', `${user.fullName} đã tham gia nhóm`, { entityType: 'GROUP', entityId: group.id });
  const recipients = await memberIds(group.id, userId);
  await notifyGroup(recipients, `${user.fullName} đã tham gia "${group.name}"`, `/groups/${group.id}`);
}

async function invite(userId, groupId, email) {
  const { group } = await requireLeader(userId, groupId);
  const invitee = await prisma.user.findFirst({ where: { email, isActive: true }, select: { id: true, fullName: true } });
  if (!invitee) throw notFound('Không tìm thấy người dùng với email này');
  const isMember = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: invitee.id } } });
  if (isMember) throw conflict('Người này đã là thành viên');
  const pending = await prisma.groupInvite.findFirst({ where: { groupId, inviteeId: invitee.id, status: 'PENDING' } });
  if (pending) throw conflict('Đã gửi lời mời cho người này');
  const inv = await prisma.groupInvite.create({ data: { groupId, inviterId: userId, inviteeId: invitee.id } });
  const inviter = await prisma.user.findUnique({ where: { id: userId }, select: { fullName: true } });
  await NotificationModel.notify(invitee.id, {
    type: 'group.invite',
    title: `${inviter.fullName} mời bạn vào nhóm "${group.name}"`,
    body: 'Mở UniGroup để chấp nhận hoặc từ chối.',
    link: '/groups?tab=invites',
  });
  await groupLog(userId, groupId, 'group.invite', `Mời ${invitee.fullName} vào nhóm`);
  return inv;
}

async function respondInvite(userId, inviteId, accept) {
  const inv = await prisma.groupInvite.findFirst({ where: { id: inviteId, inviteeId: userId, status: 'PENDING' }, include: { group: true } });
  if (!inv || inv.group.deletedAt) throw notFound('Lời mời không còn hiệu lực');
  if (!accept) {
    await prisma.groupInvite.update({ where: { id: inviteId }, data: { status: 'DECLINED' } });
    return { groupId: inv.groupId, status: 'DECLINED' };
  }

  // Có thể đã vào nhóm bằng mã tham gia trước đó => chỉ cần đánh dấu lời mời đã nhận
  const alreadyMember = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId: inv.groupId, userId } } });
  if (alreadyMember) {
    await prisma.groupInvite.update({ where: { id: inviteId }, data: { status: 'ACCEPTED' } });
  } else {
    await addMember(userId, inv.group);
  }
  return { groupId: inv.groupId, status: 'ACCEPTED' };
}

async function cancelInvite(userId, groupId, inviteId) {
  await requireLeader(userId, groupId);
  const r = await prisma.groupInvite.updateMany({ where: { id: inviteId, groupId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  if (!r.count) throw notFound('Không tìm thấy lời mời');
}

async function leave(userId, groupId) {
  const { isOwner, group } = await membership(userId, groupId);
  if (isOwner) throw badRequest('Người tạo nhóm không thể rời nhóm. Hãy chuyển quyền sở hữu hoặc giải tán nhóm.');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { fullName: true } });
  // Rời nhóm và trả lại các việc chưa xong được giao cho người này (cùng một transaction)
  await prisma.$transaction([
    prisma.groupMember.delete({ where: { groupId_userId: { groupId, userId } } }),
    unassignOpenTasks(groupId, userId),
  ]);
  await groupLog(userId, groupId, 'group.leave', `${user.fullName} đã rời nhóm`);
  const recipients = await memberIds(groupId);
  await notifyGroup(recipients, `${user.fullName} đã rời "${group.name}"`, `/groups/${groupId}`);
}

/** Câu lệnh bỏ giao các việc chưa xong của một người (dùng khi họ rời / bị xóa khỏi nhóm). */
function unassignOpenTasks(groupId, assigneeId) {
  return prisma.task.updateMany({ where: { groupId, assigneeId, status: { not: 'DONE' } }, data: { assigneeId: null } });
}

async function findMember(groupId, memberUserId) {
  const member = await prisma.groupMember.findUnique({
    where: { groupId_userId: { groupId, userId: memberUserId } },
    include: { user: { select: { fullName: true } } },
  });
  if (!member) throw notFound('Không tìm thấy thành viên');
  return member;
}

async function updateMember(userId, groupId, memberUserId, { role }) {
  const { group } = await requireLeader(userId, groupId);
  if (memberUserId === group.ownerId) throw badRequest('Không thể thay đổi vai trò của người tạo nhóm');
  const m = await findMember(groupId, memberUserId);
  await prisma.groupMember.update({ where: { id: m.id }, data: { role } });
  const roleLabel = role === 'LEADER' ? 'trưởng nhóm' : 'thành viên';
  await groupLog(userId, groupId, 'group.role', `Đặt ${m.user.fullName} làm ${roleLabel}`);
  return getById(userId, groupId);
}

async function removeMember(userId, groupId, memberUserId) {
  const { group } = await requireLeader(userId, groupId);
  if (memberUserId === group.ownerId) throw badRequest('Không thể xóa người tạo nhóm');
  if (memberUserId === userId) throw badRequest('Hãy dùng chức năng Rời nhóm');
  const m = await findMember(groupId, memberUserId);
  await prisma.$transaction([prisma.groupMember.delete({ where: { id: m.id } }), unassignOpenTasks(groupId, memberUserId)]);
  await groupLog(userId, groupId, 'group.remove_member', `Xóa ${m.user.fullName} khỏi nhóm`);
  await notifyGroup(memberUserId, `Bạn đã bị xóa khỏi nhóm "${group.name}"`, '/groups');
}

async function transferOwnership(userId, groupId, newOwnerId) {
  const { isOwner } = await membership(userId, groupId);
  if (!isOwner) throw forbidden('Chỉ người tạo nhóm mới chuyển được quyền sở hữu');
  const target = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: newOwnerId } } });
  if (!target) throw notFound('Người nhận không phải thành viên nhóm');
  await prisma.$transaction([
    prisma.group.update({ where: { id: groupId }, data: { ownerId: newOwnerId } }),
    prisma.groupMember.update({ where: { id: target.id }, data: { role: 'LEADER' } }),
  ]);
  await groupLog(userId, groupId, 'group.transfer', 'Chuyển quyền sở hữu nhóm');
  return getById(userId, groupId);
}

// ------------------------------------------------------------------ Nhiệm vụ nhóm
const TASK_INCLUDE = {
  assignee: { select: { id: true, fullName: true } },
  user: { select: { id: true, fullName: true } },
  _count: { select: { subtasks: { where: { deletedAt: null } } } },
};

async function listTasks(userId, groupId, { status, assigneeId }) {
  await membership(userId, groupId);
  const where = { groupId, deletedAt: null, parentId: null };
  if (status) where.status = status;
  if (assigneeId) where.assigneeId = assigneeId;

  const tasks = await prisma.task.findMany({
    where,
    include: TASK_INCLUDE,
    orderBy: [{ status: 'asc' }, { dueAt: { sort: 'asc', nulls: 'last' } }],
  });

  // Bình luận nằm ở bảng Comment dùng chung => đếm riêng rồi gắn vào từng nhiệm vụ
  const taskIds = tasks.map((t) => t.id);
  const counts = await prisma.comment.groupBy({ by: ['targetId'], where: { targetType: 'TASK', targetId: { in: taskIds }, deletedAt: null }, _count: true });
  const commentCountById = new Map();
  for (const row of counts) commentCountById.set(row.targetId, row._count);

  const result = [];
  for (const task of tasks) result.push({ ...task, commentCount: commentCountById.get(task.id) || 0 });
  return result;
}

function notifyAssigned(assigneeId, taskTitle, group) {
  return NotificationModel.notify(assigneeId, {
    type: 'task.assigned',
    title: `Bạn được giao "${taskTitle}"`,
    body: `Nhóm ${group.name}`,
    link: `/groups/${group.id}?tab=tasks`,
  });
}

async function checkAssignee(groupId, assigneeId) {
  if (!assigneeId) return;
  const m = await prisma.groupMember.findUnique({ where: { groupId_userId: { groupId, userId: assigneeId } } });
  if (!m) throw badRequest('Người được giao không phải thành viên nhóm');
}

async function createTask(userId, groupId, data) {
  const { isLeader, group } = await membership(userId, groupId);
  if (data.assigneeId && data.assigneeId !== userId && !isLeader) throw forbidden('Chỉ trưởng nhóm mới giao việc cho người khác');
  await checkAssignee(groupId, data.assigneeId);
  const t = await prisma.task.create({ data: { ...data, groupId, userId }, include: TASK_INCLUDE });

  let summary = `Tạo nhiệm vụ "${t.title}"`;
  if (t.assignee) summary += ` – giao cho ${t.assignee.fullName}`;
  await groupLog(userId, groupId, 'group.task_create', summary, { entityType: 'TASK', entityId: t.id });

  if (t.assigneeId && t.assigneeId !== userId) await notifyAssigned(t.assigneeId, t.title, group);
  return t;
}

async function groupTask(groupId, taskId) {
  const t = await prisma.task.findFirst({ where: { id: taskId, groupId, deletedAt: null } });
  if (!t) throw notFound('Không tìm thấy nhiệm vụ');
  return t;
}

/**
 * Quyền sửa nhiệm vụ nhóm:
 *  - Trưởng nhóm: sửa mọi thứ.
 *  - Người tạo: sửa nội dung, chỉ được giao việc cho chính mình.
 *  - Người được giao (không phải người tạo): chỉ được đổi trạng thái.
 */
function assertCanUpdateTask(userId, isLeader, task, data) {
  if (isLeader) return;
  const isCreator = task.userId === userId;
  const isAssignee = task.assigneeId === userId;

  if (!isCreator && !isAssignee) throw forbidden('Bạn không có quyền sửa nhiệm vụ này');
  if (!isCreator) {
    for (const field of Object.keys(data)) {
      if (field !== 'status') throw forbidden('Bạn chỉ được cập nhật trạng thái nhiệm vụ được giao');
    }
  }
  if (data.assigneeId && data.assigneeId !== userId) throw forbidden('Chỉ trưởng nhóm mới giao việc cho người khác');
}

async function updateTask(userId, groupId, taskId, data) {
  const { isLeader, group } = await membership(userId, groupId);
  const t = await groupTask(groupId, taskId);
  assertCanUpdateTask(userId, isLeader, t, data);
  await checkAssignee(groupId, data.assigneeId);

  const statusChanged = Boolean(data.status) && data.status !== t.status;
  const changes = { ...data };
  if (statusChanged) changes.completedAt = data.status === 'DONE' ? new Date() : null;
  if ('remindAt' in data) changes.reminderSentAt = null; // đổi giờ nhắc => cho phép nhắc lại

  const updated = await prisma.task.update({ where: { id: taskId }, data: changes, include: TASK_INCLUDE });

  if (statusChanged) {
    const summary = `Chuyển "${t.title}" sang ${TASK_STATUS_LABELS[data.status]}`;
    await groupLog(userId, groupId, 'group.task_status', summary, { entityType: 'TASK', entityId: taskId });
  }
  const newlyAssignedToSomeoneElse = data.assigneeId && data.assigneeId !== t.assigneeId && data.assigneeId !== userId;
  if (newlyAssignedToSomeoneElse) await notifyAssigned(data.assigneeId, updated.title, group);
  return updated;
}

async function deleteTask(userId, groupId, taskId) {
  const { isLeader } = await membership(userId, groupId);
  const t = await groupTask(groupId, taskId);
  if (!isLeader && t.userId !== userId) throw forbidden('Chỉ trưởng nhóm hoặc người tạo mới xóa được nhiệm vụ');
  await prisma.task.update({ where: { id: taskId }, data: { deletedAt: new Date() } });
  await groupLog(userId, groupId, 'group.task_delete', `Xóa nhiệm vụ "${t.title}"`);
}

// ------------------------------------------------------------------ Tài liệu & ghi chú chia sẻ
async function listResources(userId, groupId) {
  await membership(userId, groupId);
  return prisma.groupResource.findMany({
    where: { groupId, OR: [{ file: { deletedAt: null } }, { note: { deletedAt: null } }] },
    include: {
      sharedBy: { select: { id: true, fullName: true } },
      file: { select: { id: true, originalName: true, extension: true, size: true, updatedAt: true } },
      note: { select: { id: true, title: true, icon: true, updatedAt: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
}

async function shareResource(userId, groupId, { type, fileId, noteId }) {
  const { group } = await membership(userId, groupId);
  let title;
  if (type === 'FILE') {
    const f = await prisma.driveFile.findFirst({ where: { id: fileId, userId, deletedAt: null } });
    if (!f) throw notFound('Chỉ chia sẻ được file của chính bạn');
    title = f.originalName;
  } else {
    const n = await prisma.note.findFirst({ where: { id: noteId, userId, deletedAt: null } });
    if (!n) throw notFound('Chỉ chia sẻ được ghi chú của chính bạn');
    title = n.title || 'Ghi chú';
  }
  const data = { groupId, type, sharedById: userId, fileId: null, noteId: null };
  if (type === 'FILE') data.fileId = fileId;
  else data.noteId = noteId;

  let resource;
  try {
    resource = await prisma.groupResource.create({ data });
  } catch (e) {
    // P2002 = vi phạm UNIQUE: mục này đã được chia sẻ trong nhóm
    if (e.code === 'P2002') throw conflict('Đã chia sẻ mục này trong nhóm');
    throw e;
  }

  const kindLabel = type === 'FILE' ? 'tài liệu' : 'ghi chú';
  await groupLog(userId, groupId, 'group.share', `Chia sẻ ${kindLabel} "${title}"`, { entityType: type, entityId: fileId || noteId });
  const recipients = await memberIds(groupId, userId);
  await notifyGroup(recipients, `Tài liệu mới trong "${group.name}"`, `/groups/${groupId}?tab=resources`, title);
  return resource;
}

async function unshareResource(userId, groupId, resourceId) {
  const { isLeader } = await membership(userId, groupId);
  const r = await prisma.groupResource.findFirst({ where: { id: resourceId, groupId } });
  if (!r) throw notFound('Không tìm thấy mục chia sẻ');
  if (!isLeader && r.sharedById !== userId) throw forbidden('Chỉ người chia sẻ hoặc trưởng nhóm mới gỡ được');
  await prisma.groupResource.delete({ where: { id: resourceId } });
  await groupLog(userId, groupId, 'group.unshare', 'Gỡ một mục chia sẻ');
}

// ------------------------------------------------------------------ Bình luận
async function assertCommentTarget(userId, groupId, targetType, targetId) {
  await membership(userId, groupId);
  if (targetType === 'GROUP' && targetId !== groupId) throw badRequest('Đối tượng bình luận không hợp lệ');
  if (targetType === 'TASK') await groupTask(groupId, targetId);
}

async function listComments(userId, groupId, { targetType, targetId }) {
  await assertCommentTarget(userId, groupId, targetType, targetId);
  return prisma.comment.findMany({
    where: { targetType, targetId, deletedAt: null },
    include: { user: { select: { id: true, fullName: true, avatarPath: true } } },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
}

async function addComment(userId, groupId, { targetType, targetId, content }) {
  await assertCommentTarget(userId, groupId, targetType, targetId);
  const c = await prisma.comment.create({
    data: { userId, targetType, targetId, content },
    include: { user: { select: { id: true, fullName: true, avatarPath: true } } },
  });
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { name: true } });

  // Bình luận thảo luận chung => báo cả nhóm; bình luận nhiệm vụ => chỉ báo người tạo và người được giao
  let recipients;
  let tab;
  if (targetType === 'TASK') {
    const t = await groupTask(groupId, targetId);
    recipients = [t.userId, t.assigneeId].filter((id) => id && id !== userId);
    tab = 'tasks';
  } else {
    recipients = await memberIds(groupId, userId);
    tab = 'discussion';
  }
  await NotificationModel.notify(recipients, {
    type: 'group.comment',
    title: `${c.user.fullName} bình luận trong "${group.name}"`,
    body: content.slice(0, 120),
    link: `/groups/${groupId}?tab=${tab}`,
  });
  await groupLog(userId, groupId, 'group.comment', `${c.user.fullName} đã bình luận`);
  return c;
}

async function deleteComment(userId, groupId, commentId) {
  const { isLeader } = await membership(userId, groupId);
  const c = await prisma.comment.findFirst({ where: { id: commentId, deletedAt: null, targetType: { in: ['GROUP', 'TASK'] } } });
  if (!c) throw notFound('Không tìm thấy bình luận');
  // Bình luận phải thuộc nhóm này
  if (c.targetType === 'GROUP' && c.targetId !== groupId) throw notFound('Không tìm thấy bình luận');
  if (c.targetType === 'TASK') await groupTask(groupId, c.targetId);
  if (!isLeader && c.userId !== userId) throw forbidden('Bạn chỉ xóa được bình luận của mình');
  await prisma.comment.update({ where: { id: commentId }, data: { deletedAt: new Date() } });
}

async function activityLog(userId, groupId, { page, pageSize }) {
  await membership(userId, groupId);
  const where = { groupId };
  const items = await prisma.activityLog.findMany({
    where,
    include: { user: { select: { id: true, fullName: true } } },
    orderBy: { createdAt: 'desc' },
    skip: (page - 1) * pageSize, // phân trang: bỏ qua các trang trước
    take: pageSize,
  });
  const total = await prisma.activityLog.count({ where });
  return { items, total, page, pageSize };
}

// ------------------------------------------------------------------ AI (đề xuất)
async function aiPlan(userId, groupId, { goal }) {
  const { group } = await membership(userId, groupId);
  const [members, tasks] = await Promise.all([
    prisma.groupMember.findMany({ where: { groupId }, select: { user: { select: { id: true, fullName: true } }, role: true } }),
    prisma.task.findMany({ where: { groupId, deletedAt: null, parentId: null }, select: { id: true, title: true, status: true, dueAt: true, assigneeId: true }, take: 60 }),
  ]);
  const { data } = await AiModel.completeJson(userId, 'group.plan', {
    system: aiPrompts.GROUP_PLAN,
    messages: [{ role: 'user', content: groupPlanPrompt(group, goal, members, tasks) }],
  });

  // Không tin dữ liệu AI trả về: chỉ giữ tối đa 15 việc có tiêu đề, người được giao phải là thành viên thật
  const memberIdSet = new Set(members.map((m) => m.user.id));
  const rawTasks = Array.isArray(data?.tasks) ? data.tasks : [];
  const suggested = [];
  for (const raw of rawTasks) {
    if (suggested.length >= 15) break;
    if (!raw?.title) continue;
    suggested.push(sanitizeSuggestedTask(raw, memberIdSet));
  }
  return {
    plan: data?.plan ? String(data.plan) : '',
    tasks: suggested,
    note: 'Đây là đề xuất – trưởng nhóm chọn nhiệm vụ muốn tạo rồi xác nhận.',
  };
}

/** Nội dung gửi AI để lập kế hoạch: thông tin nhóm, thành viên (kèm id) và nhiệm vụ hiện có. */
function groupPlanPrompt(group, goal, members, tasks) {
  const memberLines = [];
  for (const m of members) memberLines.push(`#${m.user.id} ${m.user.fullName} (${m.role})`);

  const taskLines = [];
  for (const t of tasks) {
    let line = `- ${t.title} [${t.status}]`;
    if (t.assigneeId) line += ` giao #${t.assigneeId}`;
    taskLines.push(line);
  }

  return [
    `Nhóm: ${group.name}`,
    `Mô tả: ${group.description || '(không có)'}`,
    `Mục tiêu/yêu cầu: ${goal}`,
    `Thành viên: ${memberLines.join(', ')}`,
    'Nhiệm vụ hiện có:',
    taskLines.join('\n') || '(chưa có)',
  ].join('\n');
}

/** Cắt độ dài, kiểm tra người được giao và giới hạn số ngày (0–365) cho một việc AI đề xuất. */
function sanitizeSuggestedTask(raw, memberIdSet) {
  const assigneeId = Number(raw.assigneeId);
  const dueInDays = Number(raw.dueInDays);
  return {
    title: String(raw.title).slice(0, 255),
    description: raw.description ? String(raw.description).slice(0, 3000) : null,
    assigneeId: memberIdSet.has(assigneeId) ? assigneeId : null,
    dueInDays: Number.isFinite(dueInDays) ? Math.max(0, Math.min(365, dueInDays)) : null,
  };
}

async function aiProgress(userId, groupId) {
  const { group } = await membership(userId, groupId);
  const tasks = await prisma.task.findMany({
    where: { groupId, deletedAt: null, parentId: null },
    include: { assignee: { select: { fullName: true } } },
    take: 80,
  });
  const lines = [];
  for (const t of tasks) {
    let line = `- ${t.title} [${t.status}] `;
    line += t.assignee ? `– ${t.assignee.fullName}` : '– chưa giao';
    if (t.dueAt) line += ` – hạn ${t.dueAt.toISOString().slice(0, 10)}`;
    lines.push(line);
  }
  const today = new Date().toISOString().slice(0, 10);
  const content = `Nhóm "${group.name}". Hôm nay: ${today}\n${lines.join('\n') || '(chưa có nhiệm vụ)'}`;

  const r = await AiModel.complete(userId, 'group.progress', {
    system: aiPrompts.PROGRESS,
    messages: [{ role: 'user', content }],
  });
  return { content: r.text };
}

async function createTasksBulk(userId, groupId, items) {
  await requireLeader(userId, groupId);
  const created = [];
  for (const it of items) created.push(await createTask(userId, groupId, it));
  return created;
}

export const GroupModel = {
  membership,
  getAll,
  create,
  getById,
  update,
  delete: remove,
  regenerateCode,
  joinByCode,
  invite,
  respondInvite,
  cancelInvite,
  leave,
  updateMember,
  removeMember,
  transferOwnership,
  listTasks,
  createTask,
  updateTask,
  deleteTask,
  listResources,
  shareResource,
  unshareResource,
  listComments,
  addComment,
  deleteComment,
  activityLog,
  aiPlan,
  aiProgress,
  createTasksBulk,
};
