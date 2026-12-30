# Nhật ký giao việc

## 1. Lời giao đã dùng

| Lần | Lời giao (chép nguyên văn) | Agent trả về gì | Bạn kiểm thế nào |
|---|---|---|---|
| 1 | Đề bài "Cổng kiểm trước khi đưa web lên mạng" (Session 13 — Ex15, toàn văn ở dưới) | Viết `scripts/release-gate.mjs` (5 phép kiểm G1–G5, `npm run gate`, 1 lệnh, CSDL tạm), thêm `docs/release-gate.md`; chạy cổng ghi nhận G1, G2 trượt; sửa từng lỗi một commit (`f4bc333` cho G1, `8a2f063` cho G2); tạo nhánh nháp `demo/break-soft-cancel` (`1c0cafa`) cố tình xoá lịch khi hủy để chứng minh cổng bắt được; viết `answers.md`, `ai-log.md`, `evidence/`. | Chạy lại `npm run gate` ở từng mốc (trước sửa 3/5 exit 1 → sau G1 4/5 exit 1 → sau G2 5/5 exit 0), chạy `npm test` (27/27), chạy cổng trên nhánh nháp thấy G4 trượt exit 1, kiểm `git log` từng commit một việc và quay lại master không merge nhánh nháp. |

**Lời giao lần 1 (chép nguyên văn):**

> Đề bài / Yêu cầu
> [Sáng tạo] Cổng kiểm trước khi đưa web lên mạng
> 1. Mục tiêu
> Tự thiết kế các phép kiểm quyết định được "cho lên" hay "chưa cho lên" và làm web qua cổng đó.
>
> 2. Bối cảnh & Vấn đề
> Chị Linh muốn đưa web (dự án của bạn hoặc starter-booking-app) cho cả công ty dùng, và hỏi: "Dựa vào đâu mà bảo là ổn?"
>
> 3. Quy tắc nghiệp vụ
> Cổng có ít nhất bốn phép kiểm: máy chủ không tắt vì dữ liệu hỏng; dữ liệu quá lớn bị từ chối; kết quả không phụ thuộc múi giờ máy chủ; dữ liệu người dùng không bị mất khi hủy hoặc sửa.
> Chạy được bằng một lệnh, không đụng dữ liệu thật.
> 4. Yêu cầu bài toán
> Cùng AI viết docs/release-gate.md: mỗi phép kiểm có lý do, cách chạy, thế nào là đạt.
> Giao agent viết phép kiểm thành test hoặc script, chạy và ghi cái nào trượt.
> Giao sửa từng cái trượt, mỗi cái một commit.
> Cố tình làm hỏng một chỗ trên nhánh nháp để chứng minh cổng bắt được.
> Ghi rủi ro còn lại (ví dụ không có đăng nhập) và quyết định của bạn.
> 5. Yêu cầu nộp bài
> Gói tài nguyên: https://drive.google.com/file/d/1n1dZVwHQfVrc-sA0XVwBa0r09eqb7fK1/view?usp=sharing
> Bạn nộp: link một repo GitHub, không nộp tệp nén .zip. Repo đó là thư mục dự án bạn làm bài (chép từ starter-booking-app) sau khi làm xong, có đủ:
>
> Mã, tài liệu và các bảng mà mục 4 yêu cầu. Bảng chưa có tệp riêng thì ghi vào answers.md.
> ai-log.md: chép từ templates/ai-log.md trong gói rồi điền.
> Thư mục evidence/: ảnh hoặc đoạn chép kết quả chạy lệnh.
> Các bước nộp:
>
> Đặt đủ các tệp trên vào thư mục dự án bạn làm bài (chép từ starter-booking-app), mở terminal ở đó và chạy (đã có git từ trước thì các lệnh này vẫn chạy được):
> git init
> git add .
> git commit -m "Submit homework"
> Vào github.com, bấm New repository. Đặt tên CNTT1_AIDD_Session13_Ex15 (đổi CNTT1 thành lớp của bạn), chọn Public, không tích ô thêm README, bấm Create repository.
> Quay lại terminal ở bước 1, chạy các lệnh sau (đổi ten-tai-khoan thành tài khoản GitHub của bạn). Nếu hiện cửa sổ đăng nhập GitHub thì bạn tự đăng nhập.
> git remote add github https://github.com/ten-tai-khoan/CNTT1_AIDD_Session13_Ex15.git
> git push -u github --all
> Mở repo trên GitHub, kiểm có đủ ba mục ở danh sách trên.
> Chép link repo, dạng https://github.com/ten-tai-khoan/CNTT1_AIDD_Session13_Ex15, dán vào ô nộp bài trên LMS.
> Lưu ý: không đưa mật khẩu, khóa API, tệp .env hay thư mục node_modules lên GitHub. Nếu để repo Private thì phải mời tài khoản GitHub của giảng viên (Settings > Collaborators), không thì bài không mở được để chấm. Tài liệu trong gói tải về ghi cách nộp khác thì làm theo mục này.

## 2. Một chỗ agent làm lệch hoặc làm thiếu

- Lệch gì: Khi kiểm tra nhanh xem Node trên Windows có đổi được múi giờ theo biến `TZ` không (để thiết kế phép kiểm G3), agent chạy `set TZ=America/Los_Angeles && node -e ...` trong `cmd` và thấy cả 3 múi giờ đều cho `GMT+0000`. Nếu tin kết quả đó thì phép kiểm G3 sẽ vô nghĩa (mọi tiến trình cùng một múi giờ) hoặc agent sẽ kết luận sai là Node bỏ qua `TZ`. Ngoài ra `npm install` lần đầu trong môi trường có `NODE_ENV=production` bỏ qua devDependencies (agent đã chủ động dùng `--include=dev` nên không ảnh hưởng cổng).
- Phát hiện bằng cách nào: Thấy `new Date('2031-01-01T00:00:00Z').toString()` giống hệt nhau dù đổi `TZ`; kiểm tra lại thì lỗi do cú pháp `set VAR=value && ...` của `cmd` giữ khoảng trắng sau giá trị nên `TZ` thành `"America/Los_Angeles "` không hợp lệ. Thử lại bằng PowerShell `$env:TZ='America/Los_Angeles'; node -e ...` thì ra đúng `GMT-0800`, còn `Asia/Ho_Chi_Minh` ra `GMT+0700`.
- Đã xử lý và kiểm lại ra sao: Trong `scripts/release-gate.mjs`, `TZ` được truyền thẳng qua `env` của `spawn` (không qua `cmd`); phép kiểm G3 chạy thật 4 tiến trình `src/date.js` ở 4 `TZ` khác nhau và 2 server (`America/Los_Angeles`, `Pacific/Kiritimati`) rồi so sánh kết quả; cổng in ra kết quả cụ thể (hủy 23:58 → 200, hủy 00:00 → 409, đổi 23:57 → 200) — `evidence/02-gate-before-fixes.txt` đến `07-final-gate-master.txt`.
