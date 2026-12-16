-- UniShare: chia sẻ bộ câu hỏi UniQuiz.
-- Chỉ THÊM loại bài QUIZ và cột quizSetId (cho phép NULL) => bài viết cũ giữ nguyên, không cần chuyển dữ liệu.
-- Xóa bộ câu hỏi gốc thì bài viết chỉ mất liên kết (SET NULL), không xóa bài.

-- AlterTable
ALTER TABLE `Post` ADD COLUMN `quizSetId` INTEGER NULL,
    MODIFY `type` ENUM('ARTICLE', 'DOCUMENT', 'NOTE', 'OUTLINE', 'RESOURCE', 'QUIZ') NOT NULL;

-- CreateIndex
CREATE INDEX `Post_quizSetId_idx` ON `Post`(`quizSetId`);

-- AddForeignKey
ALTER TABLE `Post` ADD CONSTRAINT `Post_quizSetId_fkey` FOREIGN KEY (`quizSetId`) REFERENCES `QuizSet`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
