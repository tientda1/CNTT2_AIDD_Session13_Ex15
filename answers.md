# Trả lời — Session 13 / Ex15

## 1. Cổng kiểm và cách chạy

- Tài liệu cổng (lý do, cách chạy, thế nào là đạt cho từng phép kiểm): [docs/release-gate.md](./docs/release-gate.md).
- Mã cổng: `scripts/release-gate.mjs`; chạy bằng **một lệnh** `npm run gate` (thêm `npm install` lần đầu).
- Mã thoát `0` = đủ điều kiện cho lên mạng; mã thoát `1` = chưa cho lên. Cổng dùng `PORT` trống + `DB_PATH` thư mục tạm cho từng kịch bản, không đụng `server/data.db`.

| Mã | Phép kiểm (bắt buộc) | Lý do ngắn | Cách chạy (trong cổng) | Đạt khi | Ban đầu | Sửa |
|---|---|---|---|---|---|---|
| G1 | Máy chủ không tắt vì dữ liệu hỏng | Một request hỏng không được làm sập dịch vụ chung | 15 ca JSON hỏng/sai kiểu qua `POST /api/bookings`, `cancel`, `reschedule`; gọi `/api/health` sau mỗi ca | Mọi ca trả 4xx, `/api/health` vẫn 200, tiến trình không thoát | **TRƯỢT** | `f4bc333` |
| G2 | Dữ liệu quá lớn bị từ chối | Chặn payload phình, tốn RAM/CSDL | Body ~20 KiB, title 100.000 ký tự, title 201, owner 101, body lớn gửi cancel/reschedule; thử biên title 200 và lệnh hợp lệ | Body > 16 KiB → 413; title > 200 / owner > 100 → 400; biên 200 → 201; server sống | **TRƯỢT** | `8a2f063` |
| G3 | Kết quả không phụ thuộc múi giờ máy chủ | Cùng dữ liệu phải cùng quyết định dù deploy ở múi giờ nào | Chạy `src/date.js` ở 4 TZ; chạy 2 server TZ America/Los_Angeles và Pacific/Kiritimati rồi hủy/đổi giờ lịch hôm nay | Cả 4 TZ cho cùng giờ Việt Nam; 2 server cùng kết quả và khớp giờ VN (+7) | ĐẠT | — |
| G4 | Dữ liệu người dùng không bị mất khi hủy hoặc sửa | Hủy là đổi trạng thái, không xoá; sửa giờ không mất thông tin khác | Tạo → đổi giờ → đổi giờ lỗi → hủy đơn → hủy chuỗi 3 tuần → khởi động lại cùng tệp CSDL | Số bản ghi không giảm; mọi trường ngoài `status`/giờ giữ nguyên; sau restart dữ liệu giống hệt | ĐẠT | — |
| G5 | Cổng không đụng dữ liệu thật và dọn sạch tài nguyên (bổ sung) | Chứng minh "không đụng dữ liệu thật" và không để rác | Băm sha256 `server/data.db` trước/sau; kiểm thư mục tạm còn sót | Fingerprint không đổi (hoặc vẫn không tồn tại); 0 thư mục tạm sót | ĐẠT | — |

## 2. Cổng chạy lần đầu — cái nào trượt

| Lần chạy | Kết quả | Trượt | Mã thoát | Bằng chứng |
|---|---|---|---|---|
| Baseline `npm test` trên bản gốc | 27/27 pass | — | 0 | `evidence/01-baseline-tests.txt` |
| `npm run gate` trước khi sửa | 3/5 | **G1, G2** | 1 | `evidence/02-gate-before-fixes.txt` |
| Sau khi sửa G1 | 4/5 | **G2** | 1 | `evidence/03-gate-after-fix-g1.txt` |
| Sau khi sửa G2 | **5/5** | — | 0 | `evidence/04-gate-after-fix-g2.txt` |

## 3. Sửa từng phép kiểm trượt (mỗi cái một commit)

| Phép kiểm trượt | Nguyên nhân | Bản sửa | Commit (chỉ sửa `server/index.js`) | Kết quả |
|---|---|---|---|---|
| G1 | `Number([1])` bằng `1` nên `roomId: [1]` qua bước kiểm tra phòng rồi bị truyền thẳng vào `node:sqlite` → ném `Error: Unknown named parameter '0'`; handler async không có `catch` → Node thoát mã 1. `roomId: true` cũng bị nhận thành phòng 1 (201). | Thêm `parseRoomId` (chỉ nhận số nguyên dương hoặc chuỗi chữ số), dùng `normalizedRoomId` cho mọi truy vấn/ghi; bọc `handleRequest` bằng `.catch` trả 500 thay vì chết tiến trình. | `f4bc333` | G1 ĐẠT; `npm test` 27/27 (`evidence/03b-npm-test-after-fix-g1.txt`) |
| G2 | Không giới hạn kích thước body (đọc cộng dồn vô hạn) và không giới hạn độ dài `title`/`owner`: body 20 KiB, title 100.000 ký tự, title 201, owner 101 đều được chấp nhận. | `readRequestBody` đếm byte, vượt 16 KiB → 413 `"Dữ liệu quá lớn"` cho cả 3 route có body; `isFilled(value, maxLength)` kiểm `title` ≤ 200, `owner` ≤ 100 (sau trim) → 400. | `8a2f063` | G2 ĐẠT; `npm test` 27/27 (`evidence/04b-npm-test-after-fix-g2.txt`) |

Ghi chú: G3, G4 đã đạt ngay từ đầu nên không có commit sửa; G5 là phép kiểm bổ sung của nhóm để chứng minh yêu cầu "không đụng dữ liệu thật".

## 4. Chứng minh cổng bắt được lỗi cố tình (nhánh nháp)

| Mục | Nội dung |
|---|---|
| Nhánh nháp | `demo/break-soft-cancel`, tách từ `master` (sau khi cổng đã 5/5) |
| Cố tình làm hỏng gì | Commit `1c0cafa`: trong nhánh hủy đơn, đổi `UPDATE bookings SET status = 'cancelled'` thành `DELETE FROM bookings WHERE id = ?` (hủy làm xoá mất bản ghi) |
| Kết quả chạy cổng | **4/5 — trượt G4**, lỗi `hủy làm thay đổi số bản ghi 4 !== 5`, mã thoát `1` |
| Bằng chứng | `evidence/05-scratch-break-gate.txt`, diff `evidence/06-scratch-break-diff.txt` |
| Xử lý | Quay lại `master`, **không merge** nhánh nháp; master vẫn đạt 5/5 (`evidence/07-final-gate-master.txt`) |

## 5. Rủi ro còn lại và quyết định

| Rủi ro còn lại | Quyết định và lý do |
|---|---|
| **Không có đăng nhập/xác thực**; `owner` do client gửi; `Lịch của tôi` cố định `Nam`; ai mở được web cũng xem/đặt/hủy lịch | Chấp nhận cho **pilot nội bộ trong mạng công ty, không mở public Internet**; đăng nhập + phân quyền là việc ưu tiên 1 vòng sau. Cổng không xác nhận danh tính — chị Linh cần biết khi duyệt. |
| SQLite một tệp, không backup/mã hoá | Chấp nhận pilot; đặt lịch sao lưu tệp hằng ngày (việc vận hành) trước khi dùng thật. |
| Không rate limit | Chấp nhận nội bộ có kiểm soát; bổ sung khi mở rộng. |
| Múi giờ cố định Việt Nam (+7) | Chấp nhận vì hiện chỉ dùng giờ Việt Nam; ghi rõ trong tài liệu; mở rộng múi giờ phải thiết kế lại. |
| Lỗi logic nhỏ chưa sửa: hủy lần 2 trả 200; hủy `following` từ buổi đã hủy vẫn hủy tiếp; đổi giờ về khung đã qua trong ngày; `GET /api/rooms?date=` không validate; `?owner=` rỗng trả lịch mọi người | Không chặn lên mạng nội bộ (không làm sập/mất dữ liệu); ghi backlog xử lý sau pilot. |
| HTTP thường, không TLS | Đặt sau reverse proxy HTTPS của công ty khi triển khai (việc vận hành). |
| Cổng không kiểm giao diện (click) và tải đồng thời | Chấp nhận cho quy mô nội bộ nhỏ; bổ sung kiểm UI/tải khi số người dùng tăng. |
| Không có log kiểm toán ai hủy/đổi lịch | Chấp nhận pilot; đi cùng tính năng đăng nhập. |

## 6. Chạy lại

```bash
npm install
npm run gate
npm test
```

Chi tiết lý do/cách chạy/điều kiện đạt của từng phép kiểm nằm trong `docs/release-gate.md`.

## 7. Danh mục evidence

| Tệp | Nội dung |
|---|---|
| `evidence/01-baseline-tests.txt` | `npm test` baseline trước khi làm: 27/27 pass |
| `evidence/02-gate-before-fixes.txt` | Cổng chạy trước khi sửa: 3/5, trượt G1, G2, mã thoát 1 |
| `evidence/03-gate-after-fix-g1.txt` | Cổng sau sửa G1: 4/5, còn trượt G2, mã thoát 1 |
| `evidence/03b-npm-test-after-fix-g1.txt` | `npm test` sau sửa G1: 27/27 pass |
| `evidence/04-gate-after-fix-g2.txt` | Cổng sau sửa G2: 5/5, mã thoát 0 |
| `evidence/04b-npm-test-after-fix-g2.txt` | `npm test` sau sửa G2: 27/27 pass |
| `evidence/05-scratch-break-gate.txt` | Cổng trên nhánh nháp: 4/5, trượt G4, mã thoát 1 |
| `evidence/06-scratch-break-diff.txt` | `git show` commit cố tình làm hỏng `1c0cafa` |
| `evidence/07-final-gate-master.txt` | Cổng chạy cuối trên master: 5/5, mã thoát 0 |
| `evidence/08-final-npm-test.txt` | `npm test` cuối trên master: 27/27 pass |
| `evidence/09-git-history.txt` | Lịch sử commit + nhánh nháp (`git log --graph --all`) |
