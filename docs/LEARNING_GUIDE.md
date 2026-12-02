# Hướng dẫn đọc code UniVerse cho người mới học Node.js & Express

Tài liệu này dành cho bạn vừa học xong 6 buổi Node.js & Express. Bạn không cần đọc hết dự án. Chỉ cần hiểu **một chức năng** (quản lý công việc), các chức năng còn lại đi theo đúng đường đó.

**Mở sẵn 5 file này khi đọc:**

1. [app.js](../app.js)
2. [routes/taskRoutes.js](../routes/taskRoutes.js)
3. [middlewares/validators/taskValidator.js](../middlewares/validators/taskValidator.js)
4. [controllers/taskController.js](../controllers/taskController.js)
5. [models/taskModel.js](../models/taskModel.js) (chỉ đọc từ đầu file tới hàm `remove`)

Gặp từ lạ thì xem [mục 5](#5-từ-mới).

---

## 1. Vì sao UniVerse không dùng EJS?

Ở Buổi 5, server ghép dữ liệu vào file `.ejs` rồi gửi về **HTML hoàn chỉnh**. Cách đó gọi là **SSR** (Server-Side Rendering).

UniVerse làm cách khác. Server chỉ gửi **dữ liệu JSON**, còn JavaScript chạy trên trình duyệt tự tạo giao diện. Cách đó gọi là **CSR** (Client-Side Rendering).

| | Bài học Buổi 5–6 (SSR) | UniVerse (CSR) |
|---|---|---|
| Controller kết thúc bằng | `res.render('products/index', { products })` | `res.status(200).json({ success, message, data })` |
| Ai tạo HTML? | Server, từ file `.ejs` | Trình duyệt, từ file trong `public/js/pages/` |
| Gửi form | `<form method="POST">`, trang tải lại | `fetch()` gửi JSON, trang không tải lại |
| Sau khi lưu | `res.redirect('/products')` | Frontend tự gọi API lấy lại danh sách |
| Phần View nằm ở | `views/` | `public/` |

UniVerse còn là **SPA** (Single Page Application – ứng dụng một trang). Cả ứng dụng chỉ có một file [public/index.html](../public/index.html), bên trong gần như trống:

```html
<div id="app"> ... </div>
<script type="module" src="/js/main.js"></script>
```

Khi bạn bấm từ "UniTask" sang "UniNote", trình duyệt **không** tải trang mới. JavaScript chỉ xóa nội dung cũ trong `<div id="app">` và vẽ nội dung mới. Vì vậy trong `app.js`, các địa chỉ như `/tasks`, `/notes` đều nhận về cùng một file `index.html`.

**Vì sao chọn cách này?** UniVerse có nhiều thao tác liên tục: kéo thả công việc, ghi chú tự lưu khi đang gõ, bảng tính. Nếu mỗi thao tác đều tải lại trang thì rất khó dùng.

**Vậy có còn là MVC không?** Vẫn là MVC. Model và Controller giống hệt bài học. Chỉ phần View được tách ra chạy trên trình duyệt.

---

## 2. Một request đi qua những đâu?

Ví dụ: bạn mở trang UniTask, trình duyệt gửi `GET /api/v1/tasks?status=TODO`.

```
 Trình duyệt   public/js/pages/tasks.js gọi api.get('/tasks', { status: 'TODO' })
      │
      ▼
 app.js        MIDDLEWARE CHUNG – mọi request API đều đi qua, lần lượt từ trên xuống
      │          1. securityHeaders   gắn header bảo mật
      │          2. express.json()    đọc JSON gửi lên, đặt vào req.body
      │          3. express.urlencoded()  đọc dữ liệu form (giống Buổi 5)
      │          4. sessionMiddleware nhận ra phiên đăng nhập qua cookie → req.session
      │          5. requestLogger     ghi nhật ký (giống Lab 04)
      │          6. apiLimiter        gửi quá nhiều request → chặn, 429
      │          7. loadUser          tìm người dùng trong database → req.user
      │          8. verifyCsrf        chỉ kiểm tra POST, PUT, PATCH, DELETE → sai thì 403
      ▼
 routes/       taskRoutes.js   router.get('/', validateTaskList, getTasks)
      │          9. requireAuth        chưa đăng nhập → 401
      │         10. validateTaskList   ?status=... có hợp lệ không → sai thì 422
      ▼
 controllers/  getTasks(req, res)      lấy thông tin từ req, gọi Model
      ▼
 models/       TaskModel.getAll(...)   nghiệp vụ + viết câu truy vấn
      ▼
 Prisma        đổi lệnh JavaScript thành câu SQL
      ▼
 MySQL         trả về các dòng dữ liệu
      │
      ▼  (quay ngược lại: Model → Controller)
 controllers/  res.status(200).json({ success: true, message: 'Thành công', data: tasks })
      ▼
 Trình duyệt   nhận JSON và vẽ danh sách công việc
```

Cần nhớ ba điều:

- **`next()` là "đi tiếp".** Middleware nào không gọi `next()` thì phải tự trả lời bằng `res`.
- **`next(lỗi)` hoặc `throw` là "có lỗi".** Express bỏ qua các bước còn lại và nhảy thẳng tới [middlewares/errorHandler.js](../middlewares/errorHandler.js), nơi duy nhất trả lỗi về cho trình duyệt.
- **Controller chỉ chạy khi mọi middleware phía trước đã cho qua.** Vì vậy trong controller, chắc chắn đã có `req.user` và dữ liệu gửi lên đã hợp lệ.

---

## 3. Ví dụ đầy đủ: CRUD công việc

### 3.1. Bảng đường dẫn

| Thao tác | Request | Hàm Controller | Hàm Model | Bài học Buổi 6 |
|---|---|---|---|---|
| Xem danh sách | `GET /api/v1/tasks` | `getTasks` | `TaskModel.getAll` | `getProducts` |
| Xem chi tiết | `GET /api/v1/tasks/5` | `getTaskById` | `TaskModel.getById` | `getProductDetail` |
| Thêm | `POST /api/v1/tasks` | `createTask` | `TaskModel.create` | `createProduct` |
| Sửa | `PATCH /api/v1/tasks/5` | `updateTask` | `TaskModel.update` | `updateProduct` |
| Xóa | `DELETE /api/v1/tasks/5` | `deleteTask` | `TaskModel.delete` | `deleteProduct` |

Khác với bài học một chút: trong bài, form HTML chỉ gửi được GET và POST nên phải viết `/products/delete/:id`. Ở đây dùng `fetch()` nên gửi được cả PATCH và DELETE, đường dẫn không cần chứa động từ.

### 3.2. THÊM công việc – đi từng bước

**Bước 1. Trình duyệt gửi dữ liệu.** Bạn bấm "Tạo công việc", [public/js/pages/tasks.js](../public/js/pages/tasks.js) gọi `api.post('/tasks', body)`. Request thật trông như sau:

```http
POST /api/v1/tasks HTTP/1.1
Content-Type: application/json
X-CSRF-Token: ...mã ngẫu nhiên...

{ "title": "  Làm bài tập Express  ", "priority": "HIGH", "dueAt": "2026-12-10T08:00:00.000Z" }
```

**Bước 2. Route chọn đường đi.** File `app.js` gắn `taskRoutes` vào `/api/v1/tasks`, nên `'/'` bên dưới chính là `/api/v1/tasks`:

```js
// routes/taskRoutes.js
router.use(requireAuth);                              // mọi route bên dưới đều cần đăng nhập
router.post('/', validateCreateTask, createTask);     // kiểm tra dữ liệu → controller
```

Route không có `if`, không gọi database. Nó chỉ nói "đường dẫn này thì đi qua những ai".

**Bước 3. Validator kiểm tra dữ liệu.** Trong Lab 04 bạn viết `if (!name || !price) return res.status(400)...`. Ở đây, thư viện **zod** làm việc đó:

```js
// middlewares/validators/taskValidator.js (trích)
const taskFields = z.object({
  title: z.string().trim().min(1, 'Vui lòng nhập tiêu đề').max(255),
  priority: priority.optional(),        // LOW, MEDIUM, HIGH hoặc URGENT
  // ...
});
export const validateCreateTask = validate({ body: taskFields });
```

Đọc là: `title` là chuỗi, cắt khoảng trắng hai đầu, ít nhất 1 ký tự, nhiều nhất 255 ký tự. Nếu đạt, `req.body` được thay bằng bản đã làm sạch: `"  Làm bài tập Express  "` thành `"Làm bài tập Express"`, trường lạ bị bỏ đi.

**Bước 4. Controller điều phối.** Chỉ hai dòng:

```js
// controllers/taskController.js
export const createTask = async (req, res) => {
  const task = await TaskModel.create(req.user.id, req.body);                             // gọi Model
  res.status(201).json({ success: true, message: 'Đã tạo công việc', data: task });       // trả kết quả
};
```

Để ý `req.user.id`: mã người dùng lấy từ phiên đăng nhập, **không** lấy từ `req.body`. Nếu lấy từ `req.body` thì ai cũng có thể giả làm người khác.

**Bước 5. Model xử lý nghiệp vụ và lưu.**

```js
// models/taskModel.js
async function create(userId, data) {
  await checkLinks(userId, data);              // môn học, buổi học gửi lên có phải của người này không?
  const maxOrder = await prisma.task.aggregate({ /* ... */ });   // tìm vị trí cuối cùng trong cột
  const t = await prisma.task.create({
    data: {
      ...data,                                 // spread – Buổi 1
      userId,
      sortOrder: (maxOrder._max.sortOrder ?? 0) + 1,
      completedAt: data.status === 'DONE' ? new Date() : null,
    },
  });
  await ActivityModel.log(/* ... */);          // ghi vào lịch sử hoạt động
  return getById(userId, t.id);                // trả về công việc kèm môn học, việc con
}
```

Model không có `req` và `res`. Nhờ vậy hàm này dùng lại được ở nơi không có request nào, ví dụ tác vụ nền trong [utils/jobs.js](../utils/jobs.js) cũng gọi `TaskModel`.

**Bước 6. Trả lời.**

```http
HTTP/1.1 201 Created
Content-Type: application/json; charset=utf-8

{
  "success": true,
  "message": "Đã tạo công việc",
  "data": { "id": 63, "title": "Làm bài tập Express", "status": "TODO", "priority": "HIGH", ... }
}
```

Frontend nhận được thì hiện thông báo, đóng hộp thoại và gọi `GET /api/v1/tasks` để vẽ lại danh sách.

### 3.3. XEM danh sách

Dữ liệu nằm trong `req.query` (phần sau dấu `?`), ví dụ `?status=TODO&sort=priority&search=express`.

Trong bài học bạn lọc mảng bằng `products.filter(...)`. Ở đây việc lọc giao cho MySQL, vì không nên lấy hết dữ liệu về rồi mới lọc. Trong `models/taskModel.js`:

- `buildFilter(userId, query)` đổi các bộ lọc trên URL thành điều kiện `where`.
- `SORT_OPTIONS` cho biết mỗi giá trị `?sort=` ứng với cách sắp xếp nào.
- `getAll(userId, query)` ghép hai phần trên vào `prisma.task.findMany(...)`.

| JavaScript với mảng | Prisma với MySQL |
|---|---|
| `tasks.filter(t => t.status === 'TODO')` | `findMany({ where: { status: 'TODO' } })` |
| `tasks.find(t => t.id === 5)` | `findFirst({ where: { id: 5 } })` |
| `tasks.push(newTask)` | `create({ data: newTask })` |
| `Object.assign(task, body)` | `update({ where: { id: 5 }, data: body })` |
| đọc/ghi tệp `.json` | Prisma tự lo |

### 3.4. SỬA công việc

`PATCH /api/v1/tasks/5` với nội dung `{ "status": "DONE" }`:

1. `validateUpdateTask` kiểm tra cả `req.params.id` lẫn `req.body`. Validator đổi luôn `'5'` thành số `5`, nên controller không cần viết `Number(req.params.id)`.
2. `updateTask` gọi `TaskModel.update(req.user.id, req.params.id, req.body)`.
3. Model gọi `ownTask()` để chắc chắn công việc này là của bạn, rồi mới cập nhật. Chuyển sang `DONE` thì Model tự ghi thêm `completedAt`.

Dùng **PATCH** chứ không phải PUT vì chỉ những trường được gửi lên mới thay đổi. Hạn chót, mô tả... vẫn giữ nguyên.

### 3.5. XÓA công việc

`TaskModel.delete` không xóa hẳn dòng dữ liệu. Nó ghi thời điểm xóa vào cột `deletedAt`, gọi là **xóa mềm**. Mọi câu truy vấn đều có `deletedAt: null` nên công việc biến mất khỏi danh sách, nhưng vẫn khôi phục được trong Thùng rác.

Tên hàm là `remove` rồi xuất ra thành `delete: remove`, vì `delete` là từ khóa của JavaScript, không đặt tên hàm được.

### 3.6. Khi có lỗi

Đây là các phản hồi thật khi gọi sai:

| Tình huống | Ai phát hiện | Mã | Thông báo |
|---|---|---|---|
| Chưa đăng nhập | `requireAuth` | 401 | Bạn cần đăng nhập |
| Thiếu mã CSRF | `verifyCsrf` | 403 | Thiếu CSRF token. Hãy tải lại trang. |
| `title` để trống | `validateCreateTask` | 422 | Dữ liệu không hợp lệ (kèm `details`: "Vui lòng nhập tiêu đề") |
| `GET /tasks/abc` | `validateId` | 422 | Dữ liệu không hợp lệ |
| Xem công việc của người khác | `TaskModel.getById` | 404 | Không tìm thấy công việc |

Dòng cuối trả về 404 chứ không phải 403 là có chủ ý: người lạ không biết được công việc số 5 có tồn tại hay không.

**Vì sao controller không có `try...catch`?** Ở Buổi 1 bạn học bọc `await` trong `try...catch`. Express 5 tự làm việc này cho hàm `async`: Model viết `throw notFound('Không tìm thấy công việc')`, Express bắt lỗi và chuyển tới `errorHandler`. Nhờ vậy cả trăm controller không phải lặp lại cùng một đoạn `catch`.

---

## 4. Sáu buổi học nằm ở đâu trong dự án?

### Buổi 1 – JavaScript, Promise, async/await

| Kiến thức | Xem tại |
|---|---|
| `async/await` | mọi hàm trong `controllers/taskController.js` |
| Spread `...` | hàm `create` trong `models/taskModel.js` |
| Destructuring | `const { status, ...rest } = data;` trong hàm `update` cùng file |
| Tự tạo `Promise` | `regenerateSession` trong `controllers/authController.js`: bọc hàm dùng callback để dùng được với `await` |
| `Promise.all` (chạy song song) | `getStats` trong `models/dashboardModel.js` |
| `try...catch` | `getHealth` trong `controllers/systemController.js` |

### Buổi 2 – NPM, ES Modules, đọc/ghi file

| Kiến thức | Xem tại |
|---|---|
| `"type": "module"`, `scripts`, `dependencies` | `package.json` |
| `import` / `export` (nhớ đuôi `.js`) | đầu mọi file |
| `__dirname` trong ES Modules, `path.join` | `config/index.js` |
| `fs/promises`: `writeFile`, `readFile`, `copyFile` | `utils/fileStorage.js` (lưu file người dùng tải lên) |
| `Buffer` | `utils/fileType.js` (đọc vài byte đầu để biết file thật sự là loại gì) |

### Buổi 3 – HTTP request và response

| Kiến thức | Xem tại |
|---|---|
| Mã trạng thái 200, 201, 4xx, 5xx | `controllers/taskController.js`, `utils/errors.js` |
| Header, `Content-Type` | `sendDriveFile` trong `controllers/driveController.js` (gửi file về trình duyệt) |
| Đọc header của request | `req.headers['x-csrf-token']` trong `middlewares/csrf.js` |

### Buổi 4 – Express, middleware, Router

| Kiến thức | Xem tại |
|---|---|
| Thứ tự middleware, `app.use` | `app.js` |
| Tự viết middleware ghi log | `middlewares/requestLogger.js` – gần giống Lab 04 |
| Middleware chặn request | `requireAuth` trong `middlewares/auth.js` – cùng ý tưởng với bài tập `apiKeyAuth` |
| Gắn dữ liệu vào `req` | `loadUser` trong `middlewares/auth.js` tạo ra `req.user` |
| `express.Router()` | mọi file trong `routes/` |
| Middleware bắt lỗi 4 tham số | `middlewares/errorHandler.js` |
| `express.static` | `app.js`, phần Frontend |

### Buổi 5 – params, query, body, SSR/EJS

| Kiến thức | Xem tại |
|---|---|
| `req.params` | `getTaskById` |
| `req.query` | `getTasks` |
| `req.body` | `createTask` |
| Route tĩnh đặt trước `/:id` | `routes/taskRoutes.js`: `/stats` nằm trên `/:id`, nếu không chữ "stats" sẽ bị hiểu là id |
| SSR, EJS, partials | **Không có trong UniVerse**, xem [mục 1](#1-vì-sao-universe-không-dùng-ejs) |

### Buổi 6 – MVC và CRUD

| Kiến thức | Xem tại |
|---|---|
| Model | `models/` |
| View | `public/` |
| Controller | `controllers/` |
| Router | `routes/` |
| CRUD đầy đủ | [mục 3](#3-ví-dụ-đầy-đủ-crud-công-việc) |

### Những thứ chưa học nhưng có trong dự án

Bạn chưa cần hiểu sâu, chỉ cần biết chúng để làm gì:

| Thư viện / khái niệm | Dùng để | Nằm ở |
|---|---|---|
| Prisma | Đọc/ghi MySQL bằng JavaScript | `config/database.js`, `prisma/schema.prisma` |
| zod | Kiểm tra dữ liệu gửi lên | `middlewares/validators/` |
| express-session | Nhớ ai đang đăng nhập | `middlewares/session.js` |
| bcrypt | Mã hóa mật khẩu trước khi lưu | `models/authModel.js` |
| multer | Nhận file tải lên | `middlewares/upload.js` |
| helmet, CSRF, giới hạn tần suất | Bảo mật | `middlewares/` |

Các file sau khó hơn mức 6 buổi học, **nên để sau cùng**: `utils/importers/` (đọc file thời khóa biểu Excel), `models/retrievalModel.js` (tìm đoạn tài liệu cho AI), `models/driveModel.js`, `models/quizModel.js`.

---

## 5. Từ mới

| Từ | Nghĩa |
|---|---|
| **API** | Các đường dẫn để chương trình khác gọi, trả về dữ liệu thay vì trang web |
| **REST API** | Cách đặt API theo quy ước: đường dẫn là danh từ (`/tasks`), hành động là phương thức HTTP (GET, POST, PATCH, DELETE) |
| **JSON** | Định dạng văn bản để trao đổi dữ liệu, trông giống object của JavaScript |
| **SPA** | Ứng dụng web chỉ có một trang HTML, JavaScript tự đổi nội dung |
| **CSR / SSR** | HTML được tạo ở trình duyệt / ở server |
| **ORM** | Công cụ đổi qua lại giữa object JavaScript và bảng trong database. Prisma là một ORM |
| **Schema** | Bản mô tả dữ liệu phải trông như thế nào |
| **Migration** | File ghi lại một lần thay đổi cấu trúc database |
| **Validate** | Kiểm tra dữ liệu có hợp lệ không |
| **Session** | Dữ liệu server nhớ về một người đang đăng nhập. Trình duyệt chỉ giữ mã số của session trong cookie |
| **CSRF** | Kiểu tấn công lợi dụng cookie của bạn để gửi request giả. Mã `X-CSRF-Token` dùng để chống |
| **Transaction** | Nhóm nhiều lệnh database: hoặc tất cả thành công, hoặc không lệnh nào được lưu |
| **Xóa mềm** | Đánh dấu là đã xóa thay vì xóa thật |
| **`?.`** | `a?.b`: nếu `a` là `null` hoặc `undefined` thì cho kết quả `undefined`, không báo lỗi |
| **`??`** | `a ?? b`: lấy `b` khi `a` là `null` hoặc `undefined` |

---

## 6. Tự thực hành

**Xem request thật bằng trình duyệt**

1. Chạy `npm run dev`, mở http://localhost:3000, đăng nhập bằng tài khoản demo (xem README).
2. Nhấn `F12`, chọn tab **Network**, bấm bộ lọc **Fetch/XHR**.
3. Vào UniTask và tạo một công việc.
4. Bấm vào dòng `tasks` có phương thức POST. Xem **Payload** (chính là `req.body`) và **Response** (chính là `res.json`).

**Theo dấu bằng `console.log`**

Thêm tạm các dòng này, tạo một công việc rồi xem thứ tự in ra ở terminal. Nhớ xóa sau khi xem xong.

```js
// middlewares/auth.js, trong requireAuth
console.log('1. requireAuth, người dùng:', req.user?.id);
// controllers/taskController.js, trong createTask
console.log('2. controller, body:', req.body);
// models/taskModel.js, trong create
console.log('3. model, dữ liệu:', data);
```

**Câu hỏi tự kiểm tra**

1. Nếu xóa dòng `router.use(requireAuth)` trong `taskRoutes.js`, controller sẽ lỗi ở đâu? Vì sao?
2. Vì sao `/stats` phải đứng trước `/:id`?
3. Muốn giới hạn tiêu đề tối đa 100 ký tự thì sửa file nào? Có cần sửa controller không?
4. Muốn thêm cách sắp xếp theo tên A–Z (`?sort=title`) thì phải sửa hai chỗ nào?

<details>
<summary>Đáp án</summary>

1. Với khách chưa đăng nhập, `req.user` là `undefined`, nên `req.user.id` trong controller gây lỗi và server trả về 500 thay vì 401.
2. Express so khớp từ trên xuống. Nếu `/:id` đứng trước, `GET /tasks/stats` sẽ khớp với `/:id` và `id` mang giá trị `"stats"`.
3. Sửa `max(255)` thành `max(100)` trong `middlewares/validators/taskValidator.js`. Không cần sửa controller.
4. Thêm `'title'` vào danh sách của `sort` trong `taskValidator.js`, và thêm `title: [{ title: 'asc' }]` vào `SORT_OPTIONS` trong `taskModel.js`.

</details>

**Đọc tiếp theo thứ tự:** `middlewares/auth.js` → `middlewares/errorHandler.js` → bộ ba `note` (routes, controllers, models) → [ARCHITECTURE.md](ARCHITECTURE.md).
