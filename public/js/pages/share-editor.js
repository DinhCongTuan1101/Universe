import { h, icon, btn } from '../core/dom.js';
import { api } from '../core/api.js';
import { navigate, query } from '../core/router.js';
import { toast, showError, errorState, loading, select, field, withLoading, applyFieldErrors, modal } from '../core/ui.js';
import { renderMarkdown } from '../core/markdown.js';
import { POST_TYPES } from './share.js';

const LICENSES = ['', 'CC BY 4.0', 'CC BY-SA 4.0', 'CC BY-NC 4.0', 'Tác giả giữ bản quyền – chỉ dùng cho học tập', 'Phạm vi công cộng'];

function defaultType(q) {
  if (q.quizSetId) return 'QUIZ';
  if (q.noteId) return 'NOTE';
  if (q.fileId) return 'DOCUMENT';
  return 'ARTICLE';
}

export async function mount(container, { params }) {
  const editId = params.id ? Number(params.id) : null;
  const q = query();
  container.append(loading());
  let post = null;
  let files = [];
  let notes = [];
  let subjects = [];
  let quizSets = [];
  try {
    [files, notes, subjects, quizSets] = await Promise.all([
      api.get('/drive', { view: 'my', sort: 'date' }).then((d) => d.files).catch(() => []),
      api.get('/notes').catch(() => []),
      api.get('/schedules/subjects/options').catch(() => []),
      api.get('/quiz/sets').catch(() => []),
    ]);
    if (editId) post = await api.get(`/community/posts/${editId}`);
  } catch (e) {
    container.replaceChildren(errorState(e));
    return;
  }
  const v = post || {
    type: defaultType(q),
    title: '',
    content: '',
    subjectName: '',
    topic: '',
    fileId: q.fileId ? Number(q.fileId) : null,
    noteId: q.noteId ? Number(q.noteId) : null,
    quizSetId: q.quizSetId ? Number(q.quizSetId) : null,
    externalUrl: '',
    license: '',
    copyrightConfirmed: false,
  };

  // Chỉ liệt kê bộ câu hỏi có ít nhất 1 câu (server cũng kiểm tra lại)
  const quizOptions = [{ value: '', label: '— Chọn bộ câu hỏi —' }];
  for (const set of quizSets) {
    if (set._count?.questions) quizOptions.push({ value: set.id, label: `${set.title} (${set._count.questions} câu)` });
  }

  // Danh sách file chỉ có file ở thư mục gốc. Khi sửa bài, file đang đính kèm có thể nằm trong thư mục con:
  // thêm nó vào danh sách để bấm Lưu không vô tình gỡ file khỏi bài.
  const fileOptions = [{ value: '', label: '— Không đính kèm —' }];
  for (const file of files) fileOptions.push({ value: file.id, label: file.originalName });
  if (post?.file && post.type !== 'QUIZ' && !files.some((file) => file.id === post.file.id)) {
    fileOptions.push({ value: post.file.id, label: post.file.originalName });
  }
  // Mở từ menu UniDrive (?fileId=) với file nằm trong thư mục con: lấy tên file để hiện trong ô chọn
  if (!post && v.fileId && !files.some((file) => file.id === v.fileId)) {
    const picked = await api.get(`/drive/files/${v.fileId}`).catch(() => null);
    if (picked) {
      files.push(picked);
      fileOptions.push({ value: picked.id, label: picked.originalName });
    }
  }

  const f = {
    type: select(Object.entries(POST_TYPES).map(([k, t]) => ({ value: k, label: t.label })), v.type, { name: 'type' }),
    title: h('input', { class: 'input', name: 'title', value: v.title, maxlength: 191, placeholder: 'Tiêu đề rõ ràng, vd: Tổng hợp công thức Xác suất thống kê chương 2' }),
    content: h('textarea', { class: 'textarea', name: 'content', rows: 14, value: v.content, placeholder: 'Nội dung (hỗ trợ Markdown: # tiêu đề, **đậm**, - danh sách, ```code```)...' }),
    subjectName: h('input', { class: 'input', name: 'subjectName', value: v.subjectName || '', list: 'subject-list', placeholder: 'vd: Cấu trúc dữ liệu và giải thuật' }),
    topic: h('input', { class: 'input', name: 'topic', value: v.topic || '', placeholder: 'vd: Đồ thị' }),
    fileId: select(fileOptions, v.type === 'QUIZ' ? '' : v.fileId || v.file?.id || '', { name: 'fileId' }),
    noteId: select([{ value: '', label: '— Không đính kèm —' }, ...notes.map((n) => ({ value: n.id, label: `${n.icon || '📄'} ${n.title || 'Không tiêu đề'}` }))], v.noteId || v.note?.id || '', { name: 'noteId' }),
    quizSetId: select(quizOptions, v.quizSetId || '', { name: 'quizSetId' }),
    shareSource: h('input', { type: 'checkbox' }),
    externalUrl: h('input', { class: 'input', name: 'externalUrl', value: v.externalUrl || '', placeholder: 'https://...' }),
    license: select(LICENSES.map((l) => ({ value: l, label: l || '— Chọn giấy phép —' })), v.license || '', { name: 'license' }),
    copyright: h('input', { type: 'checkbox', checked: v.copyrightConfirmed }),
  };

  // ---------- Bộ câu hỏi + tài liệu nguồn (chỉ chia sẻ nguồn khi người dùng tự tích chọn) ----------
  let quizDetail = null; // bộ câu hỏi đang chọn (của chính người dùng)
  const sourceLabel = h('span', {});
  const sourceBox = h('label', { class: 'checkbox small', hidden: true }, f.shareSource, sourceLabel);
  const quizInfo = h('div', { class: 'tiny muted' });
  const fileField = field('Đính kèm tài liệu (UniDrive)', f.fileId);
  const quizField = field('Bộ câu hỏi (UniQuiz) *', h('div', { class: 'col', style: { gap: '6px' } }, f.quizSetId, quizInfo, sourceBox));

  async function loadQuizDetail() {
    quizDetail = null;
    sourceBox.hidden = true;
    f.shareSource.checked = false;
    quizInfo.textContent = '';
    if (!f.quizSetId.value) return;
    try {
      quizDetail = await api.get(`/quiz/sets/${f.quizSetId.value}`);
    } catch (e) {
      showError(e);
      return;
    }
    quizInfo.textContent = `${quizDetail.questions.length} câu. Người xem chỉ thấy đáp án sau khi nộp bài.`;
    const source = quizDetail.sourceFile;
    if (source) {
      sourceLabel.textContent = `Chia sẻ kèm tài liệu nguồn "${source.originalName}" (người xem sẽ tải được file này)`;
      sourceBox.hidden = false;
      // Khi sửa bài: giữ lựa chọn cũ nếu bài đang đính kèm đúng file nguồn
      f.shareSource.checked = Boolean(post && post.fileId === source.id);
    }
    if (!f.title.value.trim()) f.title.value = `Bộ câu hỏi: ${quizDetail.title}`.slice(0, 191);
  }

  function syncTypeFields() {
    const isQuiz = f.type.value === 'QUIZ';
    quizField.hidden = !isQuiz;
    fileField.hidden = isQuiz; // bài bộ câu hỏi chỉ đính kèm file qua ô "tài liệu nguồn"
  }
  f.type.addEventListener('change', syncTypeFields);
  f.quizSetId.addEventListener('change', loadQuizDetail);
  syncTypeFields();
  if (f.quizSetId.value) loadQuizDetail();

  const preview = h('div', { class: 'card card-pad', style: { minHeight: '200px' } });
  const updatePreview = () => preview.replaceChildren(f.content.value.trim() ? renderMarkdown(f.content.value) : h('p', { class: 'muted small' }, 'Xem trước nội dung sẽ hiển thị ở đây.'));
  f.content.addEventListener('input', updatePreview);
  updatePreview();
  const datalist = h('datalist', { id: 'subject-list' }, subjects.map((s) => h('option', { value: s.name })));

  const form = h(
    'form',
    { onsubmit: (e) => e.preventDefault() },
    h('div', { class: 'form-grid' }, field('Loại nội dung', f.type), field('Môn học', f.subjectName), field('Tiêu đề *', f.title, { className: 'span-2' }), field('Chủ đề', f.topic), field('Giấy phép', f.license)),
    quizField,
    field('Nội dung *', f.content),
    h('div', { class: 'form-grid' }, fileField, field('Đính kèm ghi chú (UniNote)', f.noteId), field('Liên kết ngoài', f.externalUrl, { className: 'span-2' })),
    h('div', { class: 'alert warning' }, icon('shield'), h('label', { class: 'checkbox small', style: { alignItems: 'flex-start' } }, f.copyright, h('span', {}, 'Tôi xác nhận có quyền chia sẻ nội dung/tài liệu này (là tác giả hoặc được phép), không vi phạm bản quyền và quy định của trường. ', h('b', {}, 'Bắt buộc'), ' khi đính kèm tài liệu, bộ câu hỏi hoặc đăng đề cương.'))),
    datalist
  );

  /** Dữ liệu gửi lên server, đọc từ form. */
  function readBody() {
    const isQuiz = f.type.value === 'QUIZ';
    let fileId = f.fileId.value ? Number(f.fileId.value) : null;
    if (isQuiz) {
      // Bài bộ câu hỏi: chỉ gửi file khi người dùng tự tích "chia sẻ kèm tài liệu nguồn"
      fileId = f.shareSource.checked && quizDetail?.sourceFile ? quizDetail.sourceFile.id : null;
    }
    return {
      type: f.type.value,
      title: f.title.value.trim(),
      content: f.content.value.trim(),
      subjectName: f.subjectName.value,
      topic: f.topic.value,
      fileId,
      noteId: f.noteId.value ? Number(f.noteId.value) : null,
      quizSetId: isQuiz && f.quizSetId.value ? Number(f.quizSetId.value) : null,
      externalUrl: f.externalUrl.value.trim(),
      license: f.license.value,
      copyrightConfirmed: f.copyright.checked,
    };
  }

  /** Liệt kê chính xác những gì sẽ được công khai để người đăng xác nhận. */
  function publicItems(body) {
    const items = [`Nội dung bài viết "${body.title}"`];
    if (body.quizSetId && quizDetail) {
      items.push(`Bộ câu hỏi "${quizDetail.title}" (${quizDetail.questions.length} câu): người xem làm bài được, đáp án chỉ hiện sau khi nộp. Người xem không sửa được bộ câu hỏi.`);
      if (quizDetail.sourceFile) {
        items.push(body.fileId ? `Tài liệu nguồn "${quizDetail.sourceFile.originalName}": CÓ chia sẻ, người xem tải được.` : `Tài liệu nguồn "${quizDetail.sourceFile.originalName}": KHÔNG chia sẻ.`);
      }
    } else if (body.fileId) {
      const file = files.find((x) => x.id === body.fileId);
      items.push(`Tài liệu "${file?.originalName || post?.file?.originalName || 'đã chọn'}": người xem tải được.`);
    }
    if (body.noteId) {
      const note = notes.find((n) => n.id === body.noteId);
      items.push(`Ghi chú "${note?.title || post?.note?.title || 'đã chọn'}": người xem đọc được (chỉ đọc).`);
    }
    if (body.externalUrl) items.push(`Liên kết ngoài: ${body.externalUrl}`);
    return items;
  }

  function confirmPublish(body) {
    const m = modal({
      title: editId ? 'Xác nhận lưu thay đổi' : 'Xem trước trước khi đăng',
      icon: 'eye',
      size: 'wide',
      body: h(
        'div',
        { class: 'col gap-12' },
        h('div', { class: 'alert info' }, icon('info'), h('div', { class: 'small' }, 'Sau khi đăng, mọi thành viên UniVerse sẽ thấy các nội dung dưới đây. Bạn có thể gỡ bài bất cứ lúc nào; gỡ bài không xóa file hay bộ câu hỏi gốc của bạn.')),
        h('ul', { style: { margin: 0, paddingLeft: '18px' } }, publicItems(body).map((text) => h('li', { class: 'small' }, text))),
        h('div', { class: 'card card-pad' }, h('div', { class: 'bold mb-8' }, body.title), renderMarkdown(body.content))
      ),
      footer: (close) => [btn('Quay lại sửa', { onClick: () => close(false) }), btn(editId ? 'Xác nhận lưu' : 'Xác nhận đăng', { icon: 'send', variant: 'primary', onClick: () => close(true) })],
    });
    return m.promise.then((value) => value === true);
  }

  const submit = btn(editId ? 'Lưu thay đổi' : 'Xem trước và đăng', { icon: 'send', variant: 'primary', size: 'lg' });
  submit.addEventListener('click', () =>
    withLoading(submit, async () => {
      const body = readBody();
      if (body.type === 'QUIZ' && !body.quizSetId) return toast.error('Hãy chọn bộ câu hỏi muốn chia sẻ');
      if (body.type === 'QUIZ' && !quizDetail) return toast.error('Chưa tải được bộ câu hỏi, hãy chọn lại');
      if (!(await confirmPublish(body))) return; // "Quay lại sửa": chưa gửi gì lên server
      try {
        const r = editId ? await api.patch(`/community/posts/${editId}`, body) : await api.post('/community/posts', body);
        toast(editId ? 'Đã cập nhật bài viết' : 'Đã đăng bài');
        navigate(`/share/${r.id}`, { replace: true });
      } catch (e) {
        if (!applyFieldErrors(form, e)) showError(e);
        else showError(e);
      }
    })
  );

  container.replaceChildren(
    h('div', { class: 'breadcrumb' }, h('a', { href: '/share' }, 'UniShare'), h('span', { class: 'sep' }, '/'), h('span', {}, editId ? 'Sửa bài viết' : 'Đăng bài')),
    h('h1', { class: 'mb-16' }, editId ? 'Sửa bài viết' : 'Chia sẻ kiến thức'),
    h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)' }, id: 'share-editor-grid' }, h('div', { class: 'card card-pad' }, form), h('div', {}, h('div', { class: 'section-title' }, 'Xem trước'), preview)),
    h('div', { class: 'import-actions' }, btn('Hủy', { onClick: () => history.back() }), h('div', { class: 'spacer' }), submit)
  );
}
