-- Quên mật khẩu bằng mã OTP qua email: chỉ THÊM cột (cho phép trống / có mặc định), không đổi hay xóa dữ liệu cũ.
ALTER TABLE `PasswordReset`
    ADD COLUMN `otpHash` CHAR(64) NULL,
    ADD COLUMN `otpSalt` CHAR(32) NULL,
    ADD COLUMN `otpAttempts` INTEGER NOT NULL DEFAULT 0;
