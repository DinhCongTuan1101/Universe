/**
 * Kiểm tra dữ liệu client gửi lên TRƯỚC khi vào controller.
 * Quy định của từng trường được mô tả bằng thư viện zod trong thư mục middlewares/validators/.
 *
 * Cách dùng:  export const validateLogin = validate({ body: loginSchema });
 *             router.post('/login', validateLogin, login);
 *
 * Dữ liệu sai  -> chuyển lỗi cho errorHandler (trả về 422).
 * Dữ liệu đúng -> req.params / req.query / req.body được thay bằng bản đã làm sạch:
 *                 bỏ trường lạ, cắt khoảng trắng, đổi '5' thành số 5, điền giá trị mặc định.
 *                 Vì vậy trong controller, req.params.id đã là số, không cần Number() nữa.
 */
export const validate = (schemas) => (req, res, next) => {
  for (const source of ['params', 'query', 'body']) {
    const schema = schemas[source];
    if (!schema) continue;

    const result = schema.safeParse(req[source] ?? {});
    if (!result.success) return next(result.error);

    // Express 5 không cho viết req.query = ..., nên dùng defineProperty để ghi đè
    Object.defineProperty(req, source, { value: result.data, writable: true, configurable: true, enumerable: true });
  }
  next();
};
