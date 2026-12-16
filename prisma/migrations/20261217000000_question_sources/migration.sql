-- UniQuiz: nguồn của từng câu hỏi trong tài liệu (đoạn, trang, đoạn trích).
-- Chỉ THÊM cột cho phép NULL => câu hỏi cũ giữ nguyên (chưa có nguồn), không cần chuyển dữ liệu.

-- AlterTable
ALTER TABLE `Question` ADD COLUMN `sourceChunkIndex` INTEGER NULL,
    ADD COLUMN `sourceExcerpt` VARCHAR(600) NULL,
    ADD COLUMN `sourcePage` INTEGER NULL;
