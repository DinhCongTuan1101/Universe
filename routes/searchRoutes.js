/** UniSearch – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import { searchAll } from '../controllers/searchController.js';
import { requireAuth } from '../middlewares/auth.js';
import { validateSearch } from '../middlewares/validators/searchValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/', validateSearch, searchAll);

export default router;
