-- Hành trình ôn tập: liên kết task ôn với bộ câu hỏi + chủ đề, và giờ bắt đầu phiên đã xếp lịch.
-- Chỉ THÊM cột/index/khóa ngoại (đều cho phép NULL) – dữ liệu cũ giữ nguyên.

-- AlterTable
ALTER TABLE `Task` ADD COLUMN `quizSetId` INTEGER NULL,
    ADD COLUMN `reviewTopic` VARCHAR(120) NULL,
    ADD COLUMN `startAt` DATETIME(3) NULL;

-- CreateIndex
CREATE INDEX `Task_userId_quizSetId_idx` ON `Task`(`userId`, `quizSetId`);

-- CreateIndex
CREATE INDEX `Task_userId_startAt_idx` ON `Task`(`userId`, `startAt`);

-- AddForeignKey
ALTER TABLE `Task` ADD CONSTRAINT `Task_quizSetId_fkey` FOREIGN KEY (`quizSetId`) REFERENCES `QuizSet`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
