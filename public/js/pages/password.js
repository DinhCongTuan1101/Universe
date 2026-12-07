/**
 * Quên mật khẩu (/forgot-password) và Đặt mật khẩu mới (/reset-password#token=...).
 * Mã đặt lại nằm sau dấu # nên trình duyệt không gửi nó lên server khi tải trang.
 */
import { h, icon, btn } from '../core/dom.js';
import { api } from '../core/api.js';
import { store } from '../core/store.js';
import { field, applyFieldErrors, withLoading, skeleton } from '../core/ui.js';
import { fmtDateTime } from '../core/format.js';
import { authLayout } from './auth.js';

export function mount(container, { meta }) {
  if (meta.mode === 'reset') mountReset(container);
  else mountForgot(container);
}

const backToLogin = () => h('p', { class: 'center muted mt-16' }, 'Đã nhớ mật khẩu? ', h('a', { href: '/login' }, 'Đăng nhập'));

function submitButton(label) {
  const button = btn(label, { variant: 'primary', size: 'lg', type: 'submit' });
  button.classList.add('w-full');
  return button;
}

// ---------------------------------------------------------------- Quên mật khẩu
function mountForgot(container) {
  const err = h('div', { class: 'alert danger', hidden: true });
  const email = h('input', { class: 'input', name: 'email', type: 'email', autocomplete: 'email', required: true, placeholder: 'ban@truong.edu.vn', autofocus: true });
  const submit = submitButton('Gửi yêu cầu');
  const box = h('div');

  const form = h(
    'form',
    {
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        err.hidden = true;
        await withLoading(submit, async () => {
          try {
            const res = await api.send('POST', '/auth/forgot-password', { email: email.value.trim() });
            box.replaceChildren(
              h('div', { class: 'alert success mb-16' }, icon('check-circle'), h('div', { class: 'small' }, res.message)),
              h(
                'ul',
                { class: 'small muted', style: { paddingLeft: '18px', lineHeight: '1.7' } },
                h('li', {}, 'Kiểm tra cả thư mục Spam / Quảng cáo nếu chưa thấy email.'),
                h('li', {}, 'Link đặt lại chỉ dùng được 1 lần và có thời hạn.'),
                h('li', {}, 'Nếu hệ thống chưa bật gửi email, quản trị viên sẽ liên hệ và gửi link cho bạn.')
              ),
              btn('Gửi lại với email khác', { variant: 'ghost', size: 'sm', onClick: () => box.replaceChildren(form) })
            );
          } catch (ex) {
            if (!applyFieldErrors(form, ex)) {
              err.textContent = ex.message;
              err.hidden = false;
            }
          }
        });
      },
    },
    err,
    field('Email đã đăng ký', email),
    submit
  );
  box.append(form);

  container.append(
    authLayout({
      title: 'Quên mật khẩu',
      subtitle: 'Nhập email tài khoản UniVerse, chúng tôi sẽ giúp bạn đặt mật khẩu mới.',
      content: box,
      footer: backToLogin(),
    })
  );
}

// ---------------------------------------------------------------- Đặt mật khẩu mới
function mountReset(container) {
  const token = new URLSearchParams(location.hash.slice(1)).get('token') || '';
  // Xóa mã khỏi thanh địa chỉ để không bị lưu vào lịch sử trình duyệt
  if (location.hash) history.replaceState({}, '', location.pathname);

  const box = h('div', {}, skeleton(3));
  container.append(
    authLayout({
      title: 'Đặt mật khẩu mới',
      subtitle: 'Mật khẩu mới tối thiểu 8 ký tự, có chữ và số.',
      content: box,
      footer: backToLogin(),
    })
  );

  const invalid = (message) =>
    box.replaceChildren(
      h('div', { class: 'alert danger mb-16' }, icon('alert'), h('div', { class: 'small' }, message)),
      h('a', { href: '/forgot-password', class: 'btn primary w-full' }, 'Yêu cầu link mới')
    );

  if (!token) return invalid('Link đặt lại mật khẩu không đầy đủ. Hãy mở lại đúng link bạn nhận được.');

  api
    .post('/auth/reset-password/check', { token })
    .then((info) => showForm(info))
    .catch((ex) => invalid(ex.message));

  function showForm(info) {
    const err = h('div', { class: 'alert danger', hidden: true });
    const newPassword = h('input', { class: 'input', name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true, placeholder: 'Tối thiểu 8 ký tự, có chữ và số', autofocus: true });
    const confirm = h('input', { class: 'input', name: 'confirm', type: 'password', autocomplete: 'new-password', required: true, placeholder: 'Nhập lại mật khẩu mới' });
    const toggle = h('button', { type: 'button', class: 'btn ghost sm', style: { position: 'absolute', right: '4px', top: '4px' }, onclick: () => (newPassword.type = confirm.type = newPassword.type === 'password' ? 'text' : 'password') }, icon('eye'));
    const submit = submitButton('Lưu mật khẩu mới');

    const form = h(
      'form',
      {
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          err.hidden = true;
          if (newPassword.value !== confirm.value) {
            err.textContent = 'Hai mật khẩu không khớp';
            err.hidden = false;
            return;
          }
          await withLoading(submit, async () => {
            try {
              await api.post('/auth/reset-password', { token, newPassword: newPassword.value });
              store.set({ user: null }); // mọi phiên đăng nhập đã bị đăng xuất
              box.replaceChildren(
                h('div', { class: 'alert success mb-16' }, icon('check-circle'), h('div', { class: 'small' }, 'Đã đặt mật khẩu mới. Tài khoản đã được đăng xuất khỏi mọi thiết bị.')),
                h('a', { href: `/login`, class: 'btn primary lg w-full' }, 'Đăng nhập ngay')
              );
            } catch (ex) {
              if (ex.code === 'RESET_LINK_INVALID') return invalid(ex.message);
              if (!applyFieldErrors(form, ex)) {
                err.textContent = ex.message;
                err.hidden = false;
              }
            }
          });
        },
      },
      h('div', { class: 'alert info mb-16' }, icon('user'), h('div', { class: 'small' }, 'Tài khoản: ', h('b', {}, info.email), h('div', { class: 'tiny muted' }, `Link hết hạn lúc ${fmtDateTime(info.expiresAt)}`))),
      err,
      field('Mật khẩu mới', h('div', { style: { position: 'relative' } }, newPassword, toggle)),
      field('Nhập lại mật khẩu mới', confirm),
      submit
    );
    box.replaceChildren(form);
  }
}
