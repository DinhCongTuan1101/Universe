/** Dashboard – tầng Route: chỉ ánh xạ đường dẫn -> middleware -> hàm Controller. */
import { Router } from 'express';
import { getDashboard } from '../controllers/dashboardController.js';
import { requireAuth } from '../middlewares/auth.js';
import { validateDashboard } from '../middlewares/validators/dashboardValidator.js';

const router = Router();

router.use(requireAuth); // mọi route bên dưới đều yêu cầu đăng nhập

router.get('/', validateDashboard, getDashboard);

export default router;
