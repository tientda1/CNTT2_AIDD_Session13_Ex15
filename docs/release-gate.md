# Cổng kiểm trước khi đưa web lên mạng

## 1. Mục đích và cách dùng

Cổng trả lời câu hỏi của chị Linh — "Dựa vào đâu mà bảo là ổn?" — bằng một lệnh duy nhất; chỉ **cho lên mạng khi tất cả phép kiểm đạt**.

```bash
npm install   # lần đầu
npm run gate  # chạy cổng (một lệnh)
```

- Mã thoát `0` và dòng `ĐỦ ĐIỀU KIỆN CHO LÊN MẠNG`: cho lên.
- Mã thoát `1` và dòng `CHƯA CHO LÊN MẠNG — còn trượt: ...`: chưa cho lên.
- **Không đụng dữ liệu thật:** mỗi kịch bản tự bật một server riêng với cổng trống và `DB_PATH` trỏ vào thư mục tạm (`os.tmpdir()`). `server/data.db` chỉ được băm sha256 để đối chiếu trước/sau, không mở để ghi. Cuối mỗi kịch bản server bị tắt và thư mục tạm bị xoá; phép kiểm G5 xác nhận điều này.
- Chạy trên Node >= 22.13, mất khoảng 2–3 giây, không cần cài thêm công cụ ngoài.
- Mã nguồn cổng: `scripts/release-gate.mjs`; lệnh `gate` trong `package.json`.

## 2. Hợp đồng của cổng (ngưỡng đã chọn)

| Tham số | Ngưỡng | Lý do chọn |
|---|---|---|
| Kích thước thân yêu cầu | 16 KiB (16 384 byte) | Một yêu cầu đặt phòng thật chỉ vài trăm byte; 16 KiB đủ rộng cho tiếng Việt có dấu và vẫn chặn payload phình. Vượt → HTTP `413`. |
| `title` | 200 ký tự (tính sau khi bỏ khoảng trắng hai đầu) | Tiêu đề cuộc họp ngắn; vượt → HTTP `400`. |
| `owner` | 100 ký tự (tính sau khi bỏ khoảng trắng hai đầu) | Tên người đặt; vượt → HTTP `400`. |

Hợp đồng này khai báo độc lập trong `scripts/release-gate.mjs` (không import hằng số của server) để cổng thực sự kiểm tra sản phẩm; muốn đổi ngưỡng phải sửa cả hai nơi và ghi lại lý do.

## 3. Các phép kiểm

### G1 — Máy chủ không tắt vì dữ liệu hỏng

- **Lý do:** một request sai định dạng không được làm sập dịch vụ dùng chung (mọi người mất khả năng đặt phòng).
- **Cách chạy:** chạy `npm run gate` (hàm `checkMalformedInput`). Cổng gửi 15 trường hợp tới server thật: JSON hỏng, body rỗng, JSON `null`, body mảng; sai kiểu `roomId` (mảng `[1]`, boolean `true`, object, thập phân `1.5`), `title`/`date`/`startTime`/`weeks` sai kiểu; JSON hỏng và giờ sai kiểu cho `cancel`/`reschedule`. Sau **mỗi** request, cổng gọi `GET /api/health`.
- **Thế nào là đạt:** mọi trường hợp trả HTTP 4xx (không 5xx, không mất kết nối), `GET /api/health` vẫn trả 200 sau từng request và tiến trình server không thoát.
- **Kết quả ban đầu:** **TRƯỢT** — `roomId: [1]` làm `node:sqlite` ném `Error: Unknown named parameter '0'` trong handler async không có `catch`; tiến trình thoát mã 1, `fetch failed` (`evidence/02-gate-before-fixes.txt`). `roomId: true` còn bị nhận nhầm thành phòng 1 và trả 201.
- **Đã sửa:** commit `f4bc333` — thêm `parseRoomId` chỉ nhận số nguyên dương hoặc chuỗi chữ số, dùng id đã chuẩn hoá cho mọi truy vấn/ghi; bọc `handleRequest` bằng `.catch` trả 500 thay vì làm chết tiến trình. Sau sửa: ĐẠT (`evidence/03-gate-after-fix-g1.txt`).

### G2 — Dữ liệu quá lớn bị từ chối

- **Lý do:** chặn payload phình (vài trăm KB–vài MB) làm tốn RAM, kéo dài request và làm bẩn CSDL; người dùng chỉ gửi vài trăm byte.
- **Cách chạy:** chạy `npm run gate` (hàm `checkOversizedData`). Cổng gửi: body JSON ~20 KiB (vượt 16 KiB), `title` 100 000 ký tự, `title` 201 ký tự, `owner` 101 ký tự, body vượt giới hạn tới `cancel` và `reschedule`; sau đó thử biên `title` đúng 200 ký tự và một lệnh đặt phòng hợp lệ.
- **Thế nào là đạt:** body > 16 KiB → HTTP `413`; `title` > 200 hoặc `owner` > 100 ký tự → HTTP `400`; biên đúng 200 ký tự vẫn đặt được (`201`); đặt phòng hợp lệ sau các request quá lớn vẫn `201`; server còn sống.
- **Kết quả ban đầu:** **TRƯỢT** — mọi trường hợp đều được chấp nhận (`201`/`200`, riêng ca reschedule trả 409 vì ca cancel quá lớn trước đó đã hủy luôn lịch #1) (`evidence/02-gate-before-fixes.txt`).
- **Đã sửa:** commit `8a2f063` — `readRequestBody` cộng dồn theo byte, vượt 16 KiB trả `413 "Dữ liệu quá lớn"` (áp dụng cho cả `POST /api/bookings`, `cancel`, `reschedule`); kiểm tra độ dài `title` ≤ 200, `owner` ≤ 100 (sau khi trim) trả `400`. Sau sửa: ĐẠT (`evidence/04-gate-after-fix-g2.txt`).

### G3 — Kết quả không phụ thuộc múi giờ máy chủ

- **Lý do:** hủy/đổi giờ so với "bây giờ". Nếu server lấy giờ theo múi giờ của máy chủ, cùng một dữ liệu và yêu cầu sẽ cho kết quả khác nhau khi deploy ở máy/chỗ khác (ví dụ cho hủy lịch đã bắt đầu, hoặc chặn hủy lịch còn hạn).
- **Cách chạy:** chạy `npm run gate` (hàm `checkTimezoneIndependence`):
  1. Chạy `src/date.js` trong 4 tiến trình có `TZ` khác nhau (`UTC`, `America/New_York`, `Asia/Ho_Chi_Minh`, `Pacific/Kiritimati`) với các mốc cố định: `2030-12-31T18:30:00Z`, `2030-12-31T16:59:00Z`, chuỗi tuần vắt qua ngày đổi giờ mùa của Mỹ và mốc biên `isBookingNotStarted`.
  2. Bật hai server thật ở `TZ=America/Los_Angeles` và `TZ=Pacific/Kiritimati`, cùng tạo lịch trong ngày hôm nay (giờ Việt Nam) lúc `23:58–23:59`, `00:00–00:01`, `23:57–23:59`, rồi hủy/đổi giờ và so sánh kết quả với quy tắc giờ Việt Nam (+7) tính độc lập bằng `isBookingNotStarted`.
- **Thế nào là đạt:** cả 4 múi giờ cho cùng kết quả giờ Việt Nam (`2031-01-01 01:30`, `2030-12-31 23:59`, các ngày tuần `2030-03-09/16/23`, biên là `false`); hai server ở múi giờ khác nhau cho kết quả giống nhau và khớp giờ Việt Nam (hủy lịch `23:58` → `200` nếu chưa đến giờ, ngược lại `409`; hủy lịch `00:00` → `409`; đổi lịch `23:57` → `200` nếu chưa đến giờ, ngược lại `409`).
- **Kết quả ban đầu:** **ĐẠT** — mã đã dùng giờ Việt Nam cố định (+7) trong `getCurrentLocalDateTime` và tính ngày bằng `Date.UTC`. Không cần sửa.

### G4 — Dữ liệu người dùng không bị mất khi hủy hoặc sửa

- **Lý do:** hủy lịch chỉ được đổi trạng thái (không xoá dòng — yêu cầu AGENTS.md mục 7); đổi giờ không được làm mất các thông tin khác; dữ liệu phải sống qua khởi động lại server.
- **Cách chạy:** chạy `npm run gate` (hàm `checkNoDataLoss`), dùng một tệp CSDL tạm xuyên suốt kịch bản: tạo lịch → đổi giờ hợp lệ → đổi giờ thất bại do trùng lịch → hủy lịch đơn → tạo chuỗi lặp 3 tuần và hủy `following` từ buổi thứ hai → tắt server, bật lại server với đúng tệp CSDL cũ. So sánh toàn bộ bản ghi trước/sau từng bước.
- **Thế nào là đạt:** số bản ghi không giảm sau mỗi thao tác; bản ghi giữ nguyên `id`, `roomId`, `roomName`, `owner`, `title`, `date`, `seriesId`; hủy chỉ đổi `status` sang `cancelled`; đổi giờ chỉ đổi `startTime`/`endTime`; đổi giờ thất bại giữ nguyên giờ cũ; hủy chuỗi giữ đủ 3 bản ghi với trạng thái `booked, cancelled, cancelled`; sau khởi động lại, danh sách bản ghi giống hệt.
- **Kết quả ban đầu:** **ĐẠT** — server chỉ `UPDATE` trạng thái/giờ, không có lệnh `DELETE` nào trong mã. Không cần sửa.

### G5 — Cổng không đụng dữ liệu thật và dọn sạch tài nguyên

- **Lý do:** yêu cầu "không đụng dữ liệu thật" phải được chứng minh, không chỉ ghi trong tài liệu; cổng chạy nhiều lần không được làm bẩn ổ đĩa hay cở sở dữ liệu thật.
- **Cách chạy:** chạy `npm run gate` (hàm `checkIsolation`, chạy sau G1–G4). Cổng băm sha256 `server/data.db` (hoặc ghi nhận là không tồn tại) ngay trước khi bắt đầu mọi phép kiểm, rồi so sánh lại sau G1–G4; kiểm tra mọi thư mục CSDL tạm đã được xoá.
- **Thế nào là đạt:** sha256 của `server/data.db` không đổi (hoặc file vẫn không tồn tại như trước); không còn thư mục tạm nào sót lại.
- **Kết quả ban đầu:** **ĐẠT** — 5 thư mục tạm được tạo và đều đã xoá xong; `server/data.db` không bị tạo (lúc chạy cổng chưa có tệp này).

## 4. Kết quả chạy cổng qua các mốc

| Mốc | Kết quả | Mã thoát | Bằng chứng |
|---|---|---|---|
| Trước khi sửa | 3/5 — trượt **G1, G2** | 1 | `evidence/02-gate-before-fixes.txt` |
| Sau khi sửa G1 (`f4bc333`) | 4/5 — trượt **G2** | 1 | `evidence/03-gate-after-fix-g1.txt` |
| Sau khi sửa G2 (`8a2f063`) | **5/5 — đủ điều kiện cho lên mạng** | 0 | `evidence/04-gate-after-fix-g2.txt`, `evidence/07-final-gate-master.txt` |

## 5. Chứng minh cổng bắt được lỗi cố tình (nhánh nháp)

- Nhánh: `demo/break-soft-cancel`, tách từ master sau khi cổng đã đạt 5/5; commit `1c0cafa` đổi `UPDATE bookings SET status = 'cancelled'` thành `DELETE FROM bookings WHERE id = ?` (cố tình làm hủy lịch xoá mất dữ liệu).
- Chạy `npm run gate` trên nhánh nháp: **4/5 — trượt G4**, dòng lỗi `hủy làm thay đổi số bản ghi 4 !== 5`, mã thoát `1` (`evidence/05-scratch-break-gate.txt`; diff đầy đủ ở `evidence/06-scratch-break-diff.txt`).
- Sau đó quay lại `master`; nhánh nháp **không được merge**. Bản master vẫn đạt 5/5.

## 6. Rủi ro còn lại và quyết định

| Rủi ro còn lại | Ảnh hưởng | Quyết định và lý do |
|---|---|---|
| Không có đăng nhập/xác thực; `owner` do client gửi, `Lịch của tôi` luôn là `Nam`; ai mở được web cũng xem/đặt/hủy được lịch | Người lạ trong mạng hoặc bên ngoài có thể phá/giả mạo lịch | **Chấp nhận cho pilot nội bộ trong mạng công ty, không mở ra Internet công khai.** Đây là rủi ro lớn nhất; "đăng nhập + phân quyền" là việc ưu tiên 1 của vòng phát triển sau. Cổng không xác nhận danh tính người dùng — chị Linh cần biết khi phê duyệt. |
| CSDL SQLite một tệp, không có backup tự động, không mã hoá | Ổ hỏng/tệp hỏng thì mất toàn bộ lịch | Chấp nhận cho pilot; đặt lịch sao lưu tệp hằng ngày (việc vận hành) trước khi dùng thật. |
| Không có giới hạn tần suất (rate limit) | Bị spam đặt chỗ hoặc dò phá | Chấp nhận trong mạng nội bộ có kiểm soát; bổ sung rate limit khi mở rộng. |
| Múi giờ cố định Việt Nam (+7); "đã bắt đầu" luôn xét theo giờ Việt Nam | Nếu có chi nhánh ở múi giờ khác thì quy tắc thời gian sẽ không khớp giờ địa phương của họ | Chấp nhận vì hiện chỉ dùng giờ Việt Nam; đã ghi rõ trong cổng G3. Nếu mở rộng phải thiết kế lại múi giờ theo phòng. |
| Một số lỗi logic nhỏ chưa sửa: hủy lần 2 trả 200; hủy `following` từ buổi đã hủy vẫn hủy tiếp; đổi giờ về khung đã qua trong ngày; `GET /api/rooms?date=` không kiểm tra ngày; `?owner=` rỗng trả lịch mọi người | Sai lệch nhỏ về nghiệp vụ, không làm sập hay mất dữ liệu | **Không chặn lên mạng nội bộ**; ghi vào backlog và xử lý sau pilot. |
| Chỉ chạy HTTP thường, không TLS | Lộ/lộn dữ liệu nếu đi qua mạng ngoài | Đặt sau reverse proxy HTTPS của công ty khi triển khai (việc vận hành, ngoài phạm vi mã). |
| Cổng không kiểm tra giao diện (click) và tải đồng thời | Lỗi giao diện hoặc quá tải khi đông người có thể lọt | Chấp nhận cho quy mô nội bộ nhỏ; bổ sung kiểm UI/tải khi số người dùng tăng. |
| Không có log kiểm toán ai đã hủy/đổi lịch | Khó truy vết khi có sự cố | Chấp nhận pilot; sẽ đi cùng tính năng đăng nhập. |

## 7. Giới hạn của cổng

Cổng chỉ khẳng định 4 nhóm yêu cầu bắt buộc (G1–G4) và tính cô lập (G5) tại thời điểm chạy; cổng **không** thay thế đăng nhập, backup, HTTPS, kiểm thử giao diện hay kiểm thử tải. Bốn phép kiểm bắt buộc phải luôn đạt trước mỗi lần triển khai; nếu thêm tính năng mới ảnh hưởng dữ liệu/thời gian/kích thước thì bổ sung phép kiểm tương ứng vào `scripts/release-gate.mjs`.
